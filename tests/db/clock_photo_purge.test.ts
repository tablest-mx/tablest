import { randomUUID } from "node:crypto";
import { Client } from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, cleanup, createOrgWithOwner, type OrgWithOwner } from "./helpers";
import { photoPathFor, punch, seedStaff, setEntryOccurredAt } from "./helpers/clock";
import { loadLocalEnv } from "./helpers/local-env";
import { CLOCK_BUCKET } from "@/lib/clock/photos";
import { purgeClockPhotos } from "@/lib/clock/purge";

/**
 * Borrado automático de fotos del checador contra Supabase local: vencidas según la zona de su
 * sucursal (mes en curso + 10 días), idempotente, tolerante a fallos parciales, huérfanos, y
 * nunca fuera del alcance pedido. Todo con `orgIds` acotado: otras pruebas suben fotos a la vez.
 */

const env = loadLocalEnv();
const admin = adminClient();
const st = () => admin.storage.from(CLOCK_BUCKET);
// 11 de diciembre de 2026, 00:00 en Cancún: noviembre ya venció; diciembre no.
const NOW = new Date("2026-12-11T05:00:00Z");

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let utcBranch: string;
let pinSeq = 1000;
const userIds: string[] = [];

type Made = { entryId: string; path: string };

/** Checada con foto en `branchId` (subida al bucket) y `occurred_at` fijado. */
async function photoEntry(org: OrgWithOwner, branchId: string, occurredAt: string): Promise<Made> {
  const pin = String(pinSeq++);
  const where = { orgId: org.orgId, branchId };
  await seedStaff(org, { name: `Foto ${pin}`, pin, branchId });
  const requestId = randomUUID();
  const path = photoPathFor(where, requestId);
  const r = await punch(where, pin, requestId, { status: "taken", path });
  if (r.error) throw new Error(r.error.message);
  const entryId = (r.data as { entry_id: string }).entry_id;
  const up = await st().upload(path, Buffer.from("webp"), { contentType: "image/webp" });
  if (up.error) throw new Error(up.error.message);
  await setEntryOccurredAt(pg, entryId, occurredAt);
  return { entryId, path };
}

async function row(entryId: string) {
  const r = await pg.query<{ photo_path: string | null; photo_status: string }>(
    "select photo_path, photo_status from public.time_entries where id = $1",
    [entryId],
  );
  return r.rows[0];
}

async function exists(path: string): Promise<boolean> {
  const slash = path.lastIndexOf("/");
  const { data } = await st().list(path.slice(0, slash), { search: path.slice(slash + 1) });
  return (data ?? []).some((f) => f.name === path.slice(slash + 1));
}

/** Cliente de servicio cuyo `storage.remove` siempre falla (simula una caída de Storage). */
function failingRemove(real: SupabaseClient): SupabaseClient {
  const bind = (o: object, k: string | symbol) => {
    const v = Reflect.get(o, k);
    return typeof v === "function" ? v.bind(o) : v;
  };
  return new Proxy(real, {
    get(target, key) {
      if (key !== "storage") return bind(target, key);
      return {
        from(bucket: string) {
          const api = target.storage.from(bucket);
          return new Proxy(api, {
            get(t, k) {
              if (k === "remove") return async () => ({ data: null, error: { message: "caída simulada" } });
              return bind(t, k);
            },
          });
        },
      };
    },
  });
}

let a1: Made; // 30 nov 23:30 Cancún → vence
let a2: Made; // 1 dic 00:30 Cancún → se conserva
let a3: Made; // octubre → vence
let au: Made; // sucursal UTC, 1 dic 04:30Z (diciembre en UTC) → se conserva
let b1: Made; // otro negocio, noviembre → vence solo si el negocio está en el alcance
let b2: Made; // otro negocio, diciembre → se conserva

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  a = await createOrgWithOwner(`Purga fotos ${randomUUID().slice(0, 6)}`);
  b = await createOrgWithOwner(`Purga fotos otro ${randomUUID().slice(0, 6)}`);
  userIds.push(a.userId, b.userId);
  const ins = await admin
    .from("branches")
    .insert({ org_id: a.orgId, name: "Sucursal UTC", timezone: "UTC" })
    .select("id")
    .single<{ id: string }>();
  if (ins.error || !ins.data) throw new Error(ins.error?.message ?? "sin sucursal");
  utcBranch = ins.data.id;

  a1 = await photoEntry(a, a.branchId, "2026-12-01T04:30:00Z");
  a2 = await photoEntry(a, a.branchId, "2026-12-01T05:30:00Z");
  a3 = await photoEntry(a, a.branchId, "2026-10-15T17:00:00Z");
  au = await photoEntry(a, utcBranch, "2026-12-01T04:30:00Z");
  b1 = await photoEntry(b, b.branchId, "2026-11-15T17:00:00Z");
  b2 = await photoEntry(b, b.branchId, "2026-12-05T17:00:00Z");
}, 120_000);

afterAll(async () => {
  for (const org of [a, b]) {
    if (!org) continue;
    const { data: branches } = await st().list(org.orgId);
    for (const br of branches ?? []) {
      const { data: files } = await st().list(`${org.orgId}/${br.name}`);
      const paths = (files ?? []).map((f) => `${org.orgId}/${br.name}/${f.name}`);
      if (paths.length) await st().remove(paths);
    }
  }
  await pg?.end();
  await cleanup([a?.orgId, b?.orgId].filter(Boolean) as string[], userIds);
});

describe("purgeClockPhotos", () => {
  it("con el negocio A en el alcance, borra solo sus fotos vencidas según la zona de cada sucursal", async () => {
    const r = await purgeClockPhotos(admin, { now: NOW, orgIds: [a.orgId] });
    expect(r.failures).toEqual([]);
    expect(r.expired).toBe(2);

    for (const m of [a1, a3]) {
      expect(await row(m.entryId)).toEqual({ photo_path: null, photo_status: "taken" });
      expect(await exists(m.path)).toBe(false);
    }
    // Diciembre en Cancún y el mismo instante que a1 en la sucursal UTC: se conservan.
    for (const m of [a2, au]) {
      expect((await row(m.entryId)).photo_path).toBe(m.path);
      expect(await exists(m.path)).toBe(true);
    }
    // Otro negocio fuera del alcance: intacto aunque su foto esté vencida.
    expect((await row(b1.entryId)).photo_path).toBe(b1.path);
    expect(await exists(b1.path)).toBe(true);
  });

  it("es idempotente: una segunda corrida no borra nada más", async () => {
    const r = await purgeClockPhotos(admin, { now: NOW, orgIds: [a.orgId] });
    expect(r).toMatchObject({ expired: 0, failures: [] });
    expect((await row(a2.entryId)).photo_path).toBe(a2.path);
  });

  it("si Storage falla, la fila conserva su ruta y la siguiente corrida termina el trabajo", async () => {
    const r = await purgeClockPhotos(failingRemove(admin), { now: NOW, orgIds: [b.orgId] });
    expect(r.expired).toBe(0);
    expect(r.failures.length).toBeGreaterThan(0);
    expect((await row(b1.entryId)).photo_path).toBe(b1.path);
    expect(await exists(b1.path)).toBe(true);

    const again = await purgeClockPhotos(admin, { now: NOW, orgIds: [b.orgId] });
    expect(again).toMatchObject({ expired: 1, failures: [] });
    expect(await row(b1.entryId)).toEqual({ photo_path: null, photo_status: "taken" });
    expect(await exists(b1.path)).toBe(false);
    expect((await row(b2.entryId)).photo_path).toBe(b2.path);
    expect(await exists(b2.path)).toBe(true);
  });

  it("si el archivo ya no estaba (corrida anterior a medias), igual pone la ruta en nulo", async () => {
    const m = await photoEntry(a, a.branchId, "2026-11-02T17:00:00Z");
    await st().remove([m.path]);
    const r = await purgeClockPhotos(admin, { now: NOW, orgIds: [a.orgId] });
    expect(r).toMatchObject({ expired: 1, failures: [] });
    expect((await row(m.entryId)).photo_path).toBeNull();
  });

  it("antes del día 11 no vence nada de noviembre", async () => {
    const m = await photoEntry(a, a.branchId, "2026-11-20T17:00:00Z");
    const r = await purgeClockPhotos(admin, { now: new Date("2026-12-11T04:59:59Z"), orgIds: [a.orgId] });
    expect(r).toMatchObject({ expired: 0, failures: [] });
    expect((await row(m.entryId)).photo_path).toBe(m.path);
    expect(await exists(m.path)).toBe(true);
  });

  it("huérfanos: borra archivos sin fila después de la antigüedad mínima, nunca los que una fila usa", async () => {
    const orphan = `${a.orgId}/${a.branchId}/${randomUUID()}.webp`;
    const orphanB = `${b.orgId}/${b.branchId}/${randomUUID()}.webp`;
    for (const p of [orphan, orphanB]) {
      const up = await st().upload(p, Buffer.from("webp"), { contentType: "image/webp" });
      expect(up.error).toBeNull();
    }

    const recent = await purgeClockPhotos(admin, { now: NOW, orgIds: [a.orgId], orphanMinAgeMinutes: 60 });
    expect(recent.orphans).toBe(0);
    expect(recent.skippedRecentOrphans).toBeGreaterThanOrEqual(1);
    expect(await exists(orphan)).toBe(true);

    const done = await purgeClockPhotos(admin, { now: NOW, orgIds: [a.orgId], orphanMinAgeMinutes: 0 });
    expect(done.failures).toEqual([]);
    expect(done.orphans).toBe(1);
    expect(await exists(orphan)).toBe(false);
    // Fotos vigentes con fila y el huérfano de otro negocio fuera del alcance: intactos.
    for (const m of [a2, au]) expect(await exists(m.path)).toBe(true);
    expect(await exists(orphanB)).toBe(true);
    await st().remove([orphanB]);
  });

  it("alcance inválido: lanza sin tocar nada", async () => {
    await expect(purgeClockPhotos(admin, { now: NOW, orgIds: ["no-es-uuid"] })).rejects.toThrow();
    await expect(purgeClockPhotos(admin, { now: new Date("x") })).rejects.toThrow();
  });
});
