import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPages } from "@/lib/catalog/paging";
import { fail, mapRpcError, ok, type OrderResult } from "./errors";

// Configuración de propinas (Bloque 3B, Tarea 9). Sin imports de servidor: la usan la pantalla
// (partes puras), las acciones y las pruebas. Las escrituras llaman SOLO a `set_tip_config` y
// `set_member_tip_area`; las lecturas dependen del RLS.

export type TipCtx = { db: SupabaseClient; orgId: string };

export type TipMode = "business" | "staff";
export type TipArea = {
  id: string;
  name: string;
  share_bps: number;
  sort_order: number;
  active: boolean;
};
/** Lo que se manda al guardar: `id` nulo = área nueva; `shareBps` en puntos base (6000 = 60 %). */
export type TipAreaInput = {
  id: string | null;
  name: string;
  shareBps: number;
  active: boolean;
};
export type TipMember = {
  membership_id: string;
  name: string;
  role: string;
  tip_area_id: string | null;
};
export type TipConfig = { mode: TipMode; areas: TipArea[] };

/** Tope de áreas por negocio (lo impone la base). */
export const MAX_TIP_AREAS = 20;
export const MAX_TIP_AREA_NAME = 60;

// ------------------------------------------------------------------ partes puras

/** Suma de los puntos base de las áreas activas. */
export function activeShareTotal(
  areas: { shareBps: number; active: boolean }[],
): number {
  return areas.reduce((sum, a) => (a.active ? sum + a.shareBps : sum), 0);
}

/**
 * Por qué una configuración no se puede guardar (la base lo vuelve a exigir). `name`: vacío o de
 * más de 60; `duplicate`: nombre repetido sin distinguir mayúsculas (también entre inactivas);
 * `no_active` y `sum` solo en modo `staff`: al menos un área activa y las activas suman 10000.
 */
export function tipConfigError(
  mode: TipMode,
  areas: TipAreaInput[],
): "sum" | "no_active" | "name" | "duplicate" | null {
  const seen = new Set<string>();
  for (const a of areas) {
    const name = a.name.trim();
    if (name.length < 1 || name.length > MAX_TIP_AREA_NAME) return "name";
    const key = name.toLowerCase();
    if (seen.has(key)) return "duplicate";
    seen.add(key);
  }
  if (mode === "staff") {
    if (!areas.some((a) => a.active)) return "no_active";
    if (activeShareTotal(areas) !== 10000) return "sum";
  }
  return null;
}

const PERCENT = /^(\d{1,3})(?:[.,](\d{1,2}))?$/;

/** "60" -> 6000, "33.33" -> 3333 (también con coma). Texto inválido o fuera de 0..100 -> null. */
export function percentToBps(text: string): number | null {
  const m = PERCENT.exec(text.trim());
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
  return bps <= 10000 ? bps : null;
}

/** Inverso de `percentToBps` sin ceros sobrantes: 6000 -> "60", 3333 -> "33.33", 7 -> "0.07". */
export function bpsToPercent(bps: number): string {
  const whole = Math.floor(bps / 100);
  const frac = String(bps % 100)
    .padStart(2, "0")
    .replace(/0+$/, "");
  return frac === "" ? String(whole) : `${whole}.${frac}`;
}

/** Fila del borrador de la pantalla: el porcentaje es el texto que escribe quien configura. */
export type TipDraftRow = {
  id: string | null;
  name: string;
  percent: string;
  active: boolean;
};

/** Borrador a entradas del servicio; null si algún porcentaje no se entiende. */
export function draftToInputs(rows: TipDraftRow[]): TipAreaInput[] | null {
  const out: TipAreaInput[] = [];
  for (const r of rows) {
    const shareBps = percentToBps(r.percent);
    if (shareBps === null) return null;
    out.push({ id: r.id, name: r.name.trim(), shareBps, active: r.active });
  }
  return out;
}

/** Copia de la lista con el elemento `index` movido `delta` lugares; en los bordes no hace nada. */
export function moveItem<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const to = index + delta;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length)
    return [...list];
  const copy = [...list];
  [copy[index], copy[to]] = [copy[to], copy[index]];
  return copy;
}

// ------------------------------------------------------------------ base de datos

async function readAll<T>(
  where: string,
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: unknown[] | null; error: unknown }>,
): Promise<OrderResult<T[]>> {
  const r = await fetchAllPages<T>(page as never);
  if (r.ok) return ok(r.data);
  const key = mapRpcError(
    r.error as { code?: string; message?: string } | null,
  );
  if (key === "failed") console.error("propinas: error de lectura", where);
  return fail(key);
}

async function rpc<T>(
  ctx: TipCtx,
  fn: string,
  args: Record<string, unknown>,
): Promise<OrderResult<T>> {
  const { data, error } = await ctx.db.rpc(fn, args);
  if (error) {
    const key = mapRpcError(error);
    if (key === "failed")
      console.error("propinas: error de base", fn, error.code || "sin codigo");
    return fail(key);
  }
  if (data === null || data === undefined) return fail("failed");
  return ok(data as T);
}

/** Modo y áreas del negocio; sin fila de configuración: `business` y sin áreas. */
export async function getTipConfig(
  ctx: TipCtx,
): Promise<OrderResult<TipConfig>> {
  const { data, error } = await ctx.db
    .from("tip_settings")
    .select("mode")
    .eq("org_id", ctx.orgId)
    .maybeSingle<{ mode: TipMode }>();
  if (error) {
    const key = mapRpcError(error);
    if (key === "failed")
      console.error("propinas: error de lectura", "tip_settings");
    return fail(key);
  }
  const areas = await readAll<TipArea>("tip_areas", (from, to) =>
    ctx.db
      .from("tip_areas")
      .select("id, name, share_bps, sort_order, active")
      .eq("org_id", ctx.orgId)
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (!areas.ok) return areas;
  return ok({
    mode: data?.mode === "staff" ? "staff" : "business",
    areas: areas.data,
  });
}

/** Membresías activas del negocio con su área de propinas. */
export async function listTipMembers(
  ctx: TipCtx,
): Promise<OrderResult<TipMember[]>> {
  const rows = await readAll<{
    id: string;
    display_name: string;
    role: string;
    tip_area_id: string | null;
  }>("memberships", (from, to) =>
    ctx.db
      .from("memberships")
      .select("id, display_name, role, tip_area_id")
      .eq("org_id", ctx.orgId)
      .eq("active", true)
      .order("display_name", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (!rows.ok) return rows;
  return ok(
    rows.data.map((r) => ({
      membership_id: r.id,
      name: r.display_name,
      role: r.role,
      tip_area_id: r.tip_area_id,
    })),
  );
}

/** Asigna (o quita, con `areaId` nulo) el área de propinas de un empleado. */
export const setMemberTipArea = (
  ctx: TipCtx,
  membershipId: string,
  areaId: string | null,
) =>
  rpc<{ membership_id: string; tip_area_id: string | null }>(
    ctx,
    "set_member_tip_area",
    {
      p_org: ctx.orgId,
      p_membership: membershipId,
      p_area: areaId,
    },
  );

/**
 * Guarda el modo y la lista COMPLETA de áreas (las áreas nunca se borran: las desactivadas
 * también viajan). Al terminar, los empleados que apuntaban a un área ahora inactiva quedan sin
 * área (revisión T1, M1); es idempotente, así que reintentar el guardado termina de limpiar.
 */
export async function setTipConfig(
  ctx: TipCtx,
  mode: TipMode,
  areas: TipAreaInput[],
): Promise<OrderResult<TipConfig>> {
  const saved = await rpc<TipConfig>(ctx, "set_tip_config", {
    p_org: ctx.orgId,
    p_mode: mode,
    p_areas: areas.map((a) => ({
      id: a.id,
      name: a.name.trim(),
      share_bps: a.shareBps,
      active: a.active,
    })),
  });
  if (!saved.ok) return saved;
  const inactive = new Set(
    saved.data.areas.filter((a) => !a.active).map((a) => a.id),
  );
  if (inactive.size > 0) {
    const members = await listTipMembers(ctx);
    if (!members.ok) return members;
    for (const m of members.data) {
      if (m.tip_area_id !== null && inactive.has(m.tip_area_id)) {
        const cleared = await setMemberTipArea(ctx, m.membership_id, null);
        if (!cleared.ok) return cleared;
      }
    }
  }
  return saved;
}
