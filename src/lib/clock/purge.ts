import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CLOCK_BUCKET } from "./photos";
import { photoRetentionCutoff } from "./retention";

/**
 * Borrado automático de las fotos del checador (tarea programada; ver `docs/PILOTO.md` 3.7).
 * Corre con el cliente de servicio (el bucket es privado y sin políticas).
 *
 * 1. Vencidas: por cada sucursal, el corte sale de SU zona horaria (`photoRetentionCutoff`: mes
 *    en curso + 10 días). Por lotes: primero se borra el archivo y DESPUÉS se pone `photo_path`
 *    en nulo, con el filtro exacto `org_id + id + photo_path`. Si Storage falla, la fila conserva
 *    su ruta y la próxima corrida lo reintenta; si falla la base después de borrar el archivo,
 *    la próxima corrida "borra" un archivo que ya no está (Storage no da error) y pone el nulo.
 *    Así nunca queda una fila apuntando a nada sin que se repare sola. `photo_status` queda
 *    `taken` (la foto sí se tomó), como con "Borrar foto".
 * 2. Huérfanos: archivos del bucket a los que no apunta ninguna checada (falló el borrado en
 *    Storage de "Borrar foto", o la subida se marcó fallida pero el archivo quedó). Solo los más
 *    viejos que `orphanMinAgeMinutes` (60 por omisión): la checada se inserta ANTES de subir la
 *    foto, pero se deja margen igual. Un archivo que una fila usa NUNCA es huérfano.
 *
 * Nunca borra una foto del mes en curso de su sucursal: el corte siempre es anterior al día 1
 * local del mes actual. Una ruta que no tenga la forma `org/branch/<uuid>.webp` de SU fila no
 * se toca (se cuenta en `skipped`). Devuelve solo conteos y fallos sin datos personales.
 */

export type PurgeOptions = {
  /** Instante de referencia (por omisión, ahora). */
  now?: Date;
  /** Solo estos negocios (pruebas, corrida manual). Por omisión, todos. */
  orgIds?: string[];
  /** Antigüedad mínima de un huérfano para borrarlo. */
  orphanMinAgeMinutes?: number;
  /** Tope de fotos vencidas por corrida (la siguiente sigue donde quedó). */
  maxPhotos?: number;
};

export type PurgeFailure = { step: "list_branches" | "select" | "storage_remove" | "db_update" | "orphan_list" | "orphan_check" | "orphan_remove"; branchId?: string };

export type PurgeSummary = {
  branches: number;
  expired: number;
  skipped: number;
  orphans: number;
  skippedRecentOrphans: number;
  failures: PurgeFailure[];
};

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_RE = new RegExp(`^${UUID}$`);
const BATCH = 100;
const PAGE = 1000;

type Branch = { id: string; org_id: string; timezone: string };
type Expired = { id: string; photo_path: string };

export async function purgeClockPhotos(admin: SupabaseClient, opts: PurgeOptions = {}): Promise<PurgeSummary> {
  const now = opts.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new Error("fecha inválida");
  const orgIds = opts.orgIds?.map((o) => o.toLowerCase());
  if (orgIds && (orgIds.length === 0 || !orgIds.every((o) => UUID_RE.test(o)))) throw new Error("negocio inválido");
  const minAgeMs = Math.max(0, opts.orphanMinAgeMinutes ?? 60) * 60_000;
  const maxPhotos = opts.maxPhotos ?? 2000;

  const summary: PurgeSummary = { branches: 0, expired: 0, skipped: 0, orphans: 0, skippedRecentOrphans: 0, failures: [] };
  const bucket = admin.storage.from(CLOCK_BUCKET);

  // ------------------------------------------------------------ 1. vencidas
  const branches: Branch[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = admin.from("branches").select("id, org_id, timezone").order("id").range(from, from + PAGE - 1);
    if (orgIds) q = q.in("org_id", orgIds);
    const { data, error } = await q;
    if (error) {
      summary.failures.push({ step: "list_branches" });
      return summary;
    }
    branches.push(...((data ?? []) as Branch[]));
    if ((data ?? []).length < PAGE) break;
  }
  summary.branches = branches.length;

  for (const br of branches) {
    let cutoff: Date;
    try {
      cutoff = photoRetentionCutoff(now, br.timezone);
    } catch {
      // Zona inválida: no se adivina un corte; esa sucursal no se toca.
      summary.failures.push({ step: "select", branchId: br.id });
      continue;
    }
    const prefix = `${br.org_id}/${br.id}/`;
    const own = new RegExp(`^${br.org_id}/${br.id}/${UUID}\\.webp$`);
    while (summary.expired < maxPhotos) {
      const { data, error } = await admin
        .from("time_entries")
        .select("id, photo_path")
        .eq("org_id", br.org_id)
        .eq("branch_id", br.id)
        .not("photo_path", "is", null)
        .lt("occurred_at", cutoff.toISOString())
        .order("occurred_at")
        .limit(Math.min(BATCH, maxPhotos - summary.expired));
      if (error) {
        summary.failures.push({ step: "select", branchId: br.id });
        break;
      }
      const rows = (data ?? []) as Expired[];
      const valid = rows.filter((r) => own.test(r.photo_path) && r.photo_path.startsWith(prefix));
      summary.skipped += rows.length - valid.length;
      if (valid.length === 0) break;

      const removed = await bucket.remove(valid.map((r) => r.photo_path));
      if (removed.error) {
        summary.failures.push({ step: "storage_remove", branchId: br.id });
        break;
      }
      let updated = 0;
      let dbFailed = false;
      for (const r of valid) {
        const up = await admin
          .from("time_entries")
          .update({ photo_path: null })
          .eq("org_id", br.org_id)
          .eq("id", r.id)
          .eq("photo_path", r.photo_path)
          .select("id");
        if (up.error) {
          dbFailed = true;
          continue;
        }
        updated += (up.data ?? []).length;
      }
      summary.expired += updated;
      if (dbFailed) {
        summary.failures.push({ step: "db_update", branchId: br.id });
        break;
      }
      // Un lote incompleto (o con rutas que no se tocan) es el último de la sucursal.
      if (rows.length < BATCH || valid.length < rows.length) break;
    }
  }

  // ----------------------------------------------------------- 2. huérfanos
  // La antigüedad de un archivo es la del reloj real, no la del `now` de la retención.
  await sweepOrphans(admin, orgIds, Date.now(), minAgeMs, summary);
  return summary;
}

type Listed = { name: string; id: string | null; created_at?: string | null };

async function listAll(admin: SupabaseClient, prefix: string): Promise<Listed[] | null> {
  const out: Listed[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await admin.storage
      .from(CLOCK_BUCKET)
      .list(prefix, { limit: PAGE, offset, sortBy: { column: "name", order: "asc" } });
    if (error) return null;
    out.push(...((data ?? []) as Listed[]));
    if ((data ?? []).length < PAGE) return out;
  }
}

async function sweepOrphans(
  admin: SupabaseClient,
  orgIds: string[] | undefined,
  nowMs: number,
  minAgeMs: number,
  summary: PurgeSummary,
): Promise<void> {
  // Archivos del bucket, con la forma org/branch/archivo (dos niveles de carpetas).
  const files: { path: string; createdAt: string | null | undefined }[] = [];
  let orgFolders: string[];
  if (orgIds) orgFolders = orgIds;
  else {
    const root = await listAll(admin, "");
    if (!root) {
      summary.failures.push({ step: "orphan_list" });
      return;
    }
    orgFolders = root.filter((i) => i.id === null).map((i) => i.name);
    for (const f of root) if (f.id !== null && !f.name.startsWith(".")) files.push({ path: f.name, createdAt: f.created_at });
  }
  for (const org of orgFolders) {
    const level1 = await listAll(admin, org);
    if (!level1) {
      summary.failures.push({ step: "orphan_list" });
      return;
    }
    for (const item of level1) {
      if (item.id !== null) {
        if (!item.name.startsWith(".")) files.push({ path: `${org}/${item.name}`, createdAt: item.created_at });
        continue;
      }
      const level2 = await listAll(admin, `${org}/${item.name}`);
      if (!level2) {
        summary.failures.push({ step: "orphan_list" });
        return;
      }
      for (const f of level2) {
        // Más hondo que org/branch/archivo no lo crea la app; se deja (no se adivina).
        if (f.id !== null && !f.name.startsWith(".")) files.push({ path: `${org}/${item.name}/${f.name}`, createdAt: f.created_at });
      }
    }
  }

  for (let i = 0; i < files.length; i += BATCH) {
    const chunk = files.slice(i, i + BATCH);
    const { data, error } = await admin
      .from("time_entries")
      .select("photo_path")
      .in(
        "photo_path",
        chunk.map((f) => f.path),
      );
    if (error) {
      summary.failures.push({ step: "orphan_check" });
      return;
    }
    const used = new Set(((data ?? []) as { photo_path: string }[]).map((r) => r.photo_path));
    const orphans: string[] = [];
    for (const f of chunk) {
      if (used.has(f.path)) continue;
      const created = Date.parse(f.createdAt ?? "");
      if (minAgeMs > 0 && (!Number.isFinite(created) || nowMs - created < minAgeMs)) {
        summary.skippedRecentOrphans++;
        continue;
      }
      orphans.push(f.path);
    }
    if (orphans.length === 0) continue;
    const removed = await admin.storage.from(CLOCK_BUCKET).remove(orphans);
    if (removed.error) {
      summary.failures.push({ step: "orphan_remove" });
      return;
    }
    summary.orphans += orphans.length;
  }
}
