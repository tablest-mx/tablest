import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { punch, seedStaff, setEntryOccurredAt, unixMinute } from "./helpers/clock";

/**
 * Bloque 4, Tarea 5: capa de aplicación del reloj checador contra Supabase local con sesiones
 * reales. Lo único simulado es de dónde salen la sesión y la cookie de vinculación.
 */

const sess = vi.hoisted(() => ({
  session: null as unknown,
  device: null as { orgId: string; branchId: string } | null,
}));

vi.mock("@/lib/supabase/server", async () => {
  const { adminClient: admin } = await import("./helpers");
  return { createServerClient: async () => sess.session, createAdminClient: () => admin() };
});
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => sess.device }));
// Las etiquetas del CSV salen de next-intl; fuera de una petición se leen del es.json.
vi.mock("next-intl/server", async () => {
  const es = (await import("@/i18n/messages/es.json")).default as Record<string, unknown>;
  return {
    getTranslations: async (ns: string) => (key: string) =>
      [...ns.split("."), ...key.split(".")].reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], es),
  };
});

import { hashClockPin, hashPin } from "@/lib/auth/pin";
import { requestManagerAuthorization, setOwnAuthorizationPin } from "@/lib/auth/authorize";
import { verifyAccountPassword } from "@/lib/auth/reauth";
import { localDate, localTime } from "@/lib/clock/time";
import { clockCtxFrom, type ClockCtx } from "@/lib/clock/context";
import { punchAtDevice, type PunchDone, type PunchResult } from "@/lib/clock/punch";
import { CLOCK_BUCKET, forgetClockPhoto, signedClockPhotoUrl } from "@/lib/clock/photos";
import { upsertStaff } from "@/lib/clock/service";
import type { OrderResult } from "@/lib/orders/errors";
import { punchAction } from "@/app/checador/actions";
import {
  attendanceAction,
  clockPhotoUrlAction,
  correctEntryAction,
  exportEntriesCsvAction,
  exportSummaryCsvAction,
  listPresentAction,
  upsertStaffAction,
} from "@/app/equipo/actions";

const env = loadLocalEnv();
const admin = adminClient();

let pg: Client;
let a: OrgWithOwner;
let waiter: OrgMember;
const orgIds: string[] = [];
const userIds: string[] = [];

type Branch = { orgId: string; branchId: string; deviceId: string };

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  a = await createOrgWithOwner(`Reloj servicio ${randomUUID().slice(0, 6)}`);
  orgIds.push(a.orgId);
  userIds.push(a.userId);
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(waiter.userId);
}, 60_000);

afterAll(async () => {
  try {
    await cleanup(orgIds, userIds);
  } finally {
    await pg?.end();
  }
}, 60_000);

afterEach(() => {
  sess.session = null;
  sess.device = null;
});

/** Sucursal nueva de `a` (el límite de intentos es por sucursal). */
async function freshBranch(): Promise<Branch> {
  const { rows } = await pg.query<{ id: string }>(
    "insert into public.branches (org_id, name) values ($1, $2) returning id",
    [a.orgId, `Sucursal ${randomUUID().slice(0, 6)}`],
  );
  return { orgId: a.orgId, branchId: rows[0].id, deviceId: randomUUID() };
}

let pinSeq = 3000;
const freshPin = () => String(pinSeq++);

function done(r: PunchResult): PunchDone {
  if (!r.ok) throw new Error(`esperaba ok, llegó ${r.error}`);
  return r.data;
}
function data<T>(r: OrderResult<T>): T {
  if (!r.ok) throw new Error(`esperaba ok, llegó ${r.error}`);
  return r.data;
}

const tap = (branch: Branch, pin: string, extra: Partial<Parameters<typeof punchAtDevice>[2]> = {}) =>
  punchAtDevice(admin, branch, { pin, requestId: randomUUID(), photo: null, photoDeclined: false, ...extra });

const failuresOf = async (branchId: string) =>
  (await pg.query<{ n: number }>("select count(*)::int as n from public.clock_pin_failures where branch_id = $1", [branchId]))
    .rows[0].n;

const entryRow = async (id: string) =>
  (
    await pg.query<{ photo_path: string | null; photo_status: string; request_id: string }>(
      "select photo_path, photo_status, request_id from public.time_entries where id = $1",
      [id],
    )
  ).rows[0];

const ownerCtx = async (branch: Branch): Promise<ClockCtx> =>
  data(await clockCtxFrom(a.client, { orgId: a.orgId, branchId: branch.branchId, deviceId: branch.deviceId }, "clock.correct"));

const asOwner = (branch: Branch) => {
  sess.session = a.client;
  sess.device = { orgId: a.orgId, branchId: branch.branchId };
};

const jpeg = () =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 120, b: 40 } } }).jpeg().toBuffer();

describe("punchAtDevice", () => {
  it("Ana checa 12 min después del inicio de su turno y recibe lateMin 12; la salida no trae lateMin", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    const ana = await seedStaff(branch, { name: "Ana", pin });
    const tz = "America/Cancun";

    // El minuto en curso no debe cambiar entre fijar el turno y checar.
    const secs = new Date().getUTCSeconds();
    if (secs > 52) await new Promise((r) => setTimeout(r, (61 - secs) * 1000));
    const start = Math.floor(Date.now() / 60_000) * 60_000 - 12 * 60_000;
    const startIso = new Date(start).toISOString();
    const set = await a.client.rpc("schedule_set_slot", {
      p_org: a.orgId,
      p_branch: branch.branchId,
      p_staff: ana,
      p_work_date: localDate(startIso, tz),
      p_starts_at: localTime(startIso, tz),
      p_ends_at: localTime(new Date(start + 8 * 3_600_000).toISOString(), tz),
      p_is_rest: false,
    });
    expect(set.error, set.error?.message).toBeNull();

    const entrada = done(await tap(branch, pin));
    expect(entrada).toMatchObject({ name: "Ana", kind: "in", timezone: tz, lateMin: 12, photoStatus: "none", replayed: false });

    await setEntryOccurredAt(pg, entrada.entryId, new Date(Date.now() - 120_000).toISOString());
    const salida = done(await tap(branch, pin));
    expect(salida.kind).toBe("out");
    expect(salida.lateMin).toBeNull();
  }, 30_000);

  it("entrada sin turno: lateMin null", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    await seedStaff(branch, { name: "Sin turno", pin });
    expect(done(await tap(branch, pin)).lateMin).toBeNull();
  });

  it("PIN mal formado: invalid_pin sin fila en clock_pin_failures; PIN bien formado y ajeno sí cuenta", async () => {
    const branch = await freshBranch();
    for (const pin of ["12a4", "123", "1234567", ""]) {
      expect(await tap(branch, pin), pin).toEqual({ ok: false, error: "invalid_pin" });
    }
    expect(await failuresOf(branch.branchId)).toBe(0);
    expect(await tap(branch, "999999")).toEqual({ ok: false, error: "invalid_pin" });
    expect(await failuresOf(branch.branchId)).toBe(1);
  });

  it("requestId que no es uuid: invalid, sin fila ni fallo", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    await seedStaff(branch, { name: "Req", pin });
    expect(await tap(branch, pin, { requestId: "x" })).toEqual({ ok: false, error: "invalid" });
    expect(await failuresOf(branch.branchId)).toBe(0);
  });

  it("foto válida queda en clock-photos con la ruta de la fila; foto corrupta: photoStatus failed y sin ruta", async () => {
    const branch = await freshBranch();
    const pinA = freshPin();
    const pinB = freshPin();
    await seedStaff(branch, { name: "Con foto", pin: pinA });
    await seedStaff(branch, { name: "Foto rota", pin: pinB });

    const requestId = randomUUID();
    const conFoto = done(await tap(branch, pinA, { requestId, photo: await jpeg() }));
    expect(conFoto.photoStatus).toBe("taken");
    const row = await entryRow(conFoto.entryId);
    expect(row.photo_path).toBe(`${a.orgId}/${branch.branchId}/${requestId}.webp`);
    const file = await admin.storage.from(CLOCK_BUCKET).download(row.photo_path as string);
    expect(file.error).toBeNull();
    expect(file.data?.type).toBe("image/webp");

    const rota = done(await tap(branch, pinB, { photo: Buffer.from("esto no es una imagen") }));
    expect(rota.photoStatus).toBe("failed");
    expect(await entryRow(rota.entryId)).toMatchObject({ photo_path: null, photo_status: "failed" });
  });

  it("sin foto y cámara negada: declined", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    await seedStaff(branch, { name: "Sin cámara", pin });
    const r = done(await tap(branch, pin, { photoDeclined: true }));
    expect(r.photoStatus).toBe("declined");
  });

  it("reintento con el mismo requestId: replayed true y una sola fila", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    const id = await seedStaff(branch, { name: "Doble", pin });
    const requestId = randomUUID();
    const photo = await jpeg();
    const first = done(await tap(branch, pin, { requestId, photo }));
    const again = done(await tap(branch, pin, { requestId, photo }));
    expect(again).toMatchObject({ entryId: first.entryId, replayed: true, kind: "in", photoStatus: "taken" });
    const { rows } = await pg.query("select 1 from public.time_entries where staff_id = $1", [id]);
    expect(rows).toHaveLength(1);
    // Si la primera subida se perdió (objeto ausente), el reintento la vuelve a subir.
    const path = (await entryRow(first.entryId)).photo_path as string;
    expect((await admin.storage.from(CLOCK_BUCKET).remove([path])).error).toBeNull();
    done(await tap(branch, pin, { requestId, photo }));
    expect((await admin.storage.from(CLOCK_BUCKET).download(path)).error).toBeNull();
  });

  it("subida de foto fallida: llama a _clock_photo_failed, la fila queda failed sin ruta y el reintento devuelve lo guardado", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    const id = await seedStaff(branch, { name: "Sin red", pin });
    const rpcCalls: string[] = [];
    // El mismo cliente de servicio, pero con la subida a Storage rota y las RPC anotadas.
    const broken = new Proxy(admin, {
      get(target, prop) {
        if (prop === "storage") {
          return {
            from: () => ({
              upload: async () => ({ data: null, error: Object.assign(new Error("subida simulada"), { statusCode: "500" }) }),
            }),
          };
        }
        if (prop === "rpc") {
          return (fn: string, args?: Record<string, unknown>) => {
            rpcCalls.push(fn);
            return target.rpc(fn, args);
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as typeof admin;

    const requestId = randomUUID();
    const photo = await jpeg();
    const first = done(await punchAtDevice(broken, branch, { pin, requestId, photo, photoDeclined: false }));
    expect(first.photoStatus).toBe("failed");
    expect(rpcCalls).toContain("_clock_photo_failed");
    expect(await entryRow(first.entryId)).toMatchObject({ photo_path: null, photo_status: "failed" });

    // La respuesta se perdió: el cliente reintenta con el mismo id y la misma foto.
    const again = done(await tap(branch, pin, { requestId, photo }));
    expect(again).toMatchObject({ entryId: first.entryId, replayed: true, kind: "in", photoStatus: "failed" });
    expect(await entryRow(first.entryId)).toMatchObject({ photo_path: null, photo_status: "failed" });
    const { rows } = await pg.query("select 1 from public.time_entries where staff_id = $1", [id]);
    expect(rows).toHaveLength(1);
    // Ni la fila apunta a un objeto ni se subió uno huérfano.
    const file = await admin.storage.from(CLOCK_BUCKET).download(`${a.orgId}/${branch.branchId}/${requestId}.webp`);
    expect(file.data).toBeNull();
  });

  it("el reintento no sobrescribe la foto ya subida aunque traiga otra imagen", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    await seedStaff(branch, { name: "Evidencia", pin });
    const requestId = randomUUID();
    const first = done(await tap(branch, pin, { requestId, photo: await jpeg() }));
    const path = (await entryRow(first.entryId)).photo_path as string;
    const before = Buffer.from(await (await admin.storage.from(CLOCK_BUCKET).download(path)).data!.arrayBuffer());
    const other = await sharp({ create: { width: 80, height: 60, channels: 3, background: { r: 10, g: 200, b: 90 } } })
      .jpeg()
      .toBuffer();
    const again = done(await tap(branch, pin, { requestId, photo: other }));
    expect(again).toMatchObject({ entryId: first.entryId, replayed: true, photoStatus: "taken" });
    const after = Buffer.from(await (await admin.storage.from(CLOCK_BUCKET).download(path)).data!.arrayBuffer());
    expect(after.equals(before)).toBe(true);
  });

  it("otro requestId dentro de 60 s: too_soon con la última checada; persona inactiva: inactive", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    const id = await seedStaff(branch, { name: "Rápida", pin });
    const first = done(await tap(branch, pin));
    const soon = await tap(branch, pin);
    expect(soon.ok).toBe(false);
    if (!soon.ok) {
      expect(soon.error).toBe("too_soon");
      expect(soon.last?.kind).toBe("in");
      expect(Date.parse(soon.last?.at ?? "")).toBe(Date.parse(first.occurredAt));
    }
    await pg.query("update public.staff_members set active = false where id = $1", [id]);
    expect(await tap(branch, pin)).toEqual({ ok: false, error: "inactive" });
  });

  it("persona de otra sucursal: forbidden; sucursal de otro negocio: forbidden", async () => {
    const home = await freshBranch();
    const other = await freshBranch();
    const pin = freshPin();
    await seedStaff(home, { name: "Viajera", pin });
    expect(await tap(other, pin)).toEqual({ ok: false, error: "forbidden" });
    const foreign = { orgId: randomUUID(), branchId: home.branchId, deviceId: home.deviceId };
    expect(await tap(foreign, pin)).toEqual({ ok: false, error: "forbidden" });
  });
});

describe("punchAction", () => {
  const form = (fields: Record<string, string | Blob>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    return f;
  };

  it("sin computadora vinculada: no_device (el negocio sale solo de la cookie)", async () => {
    expect(await punchAction(form({ pin: "1234", requestId: randomUUID() }))).toEqual({ ok: false, error: "no_device" });
  });

  it("con caja vinculada y sin sesión checa, con foto opcional", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    await seedStaff(branch, { name: "Formulario", pin });
    sess.device = branch;
    const photo = new Blob([new Uint8Array(await jpeg())], { type: "image/jpeg" });
    const r = done(await punchAction(form({ pin, requestId: randomUUID(), photo })));
    expect(r).toMatchObject({ name: "Formulario", kind: "in", photoStatus: "taken" });
  });

  it("campos que no son texto o foto de más de 5 MB: invalid", async () => {
    const branch = await freshBranch();
    sess.device = branch;
    const big = new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: "image/jpeg" });
    expect(await punchAction(form({ pin: "1234", requestId: randomUUID(), photo: big }))).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await punchAction(form({ pin: new Blob(["1234"]), requestId: randomUUID() }))).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await punchAction("x" as unknown as FormData)).toEqual({ ok: false, error: "invalid" });
    expect(await failuresOf(branch.branchId)).toBe(0);
  });
});

describe("fotos de checada", () => {
  it("signedClockPhotoUrl da URL para clock.view y forbidden para un mesero", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    await seedStaff(branch, { name: "Retrato", pin });
    const entry = done(await tap(branch, pin, { photo: await jpeg() }));

    const signed = data(await signedClockPhotoUrl(await ownerCtx(branch), entry.entryId));
    const res = await fetch(signed.url);
    expect(res.status).toBe(200);

    asOwner(branch);
    expect((await clockPhotoUrlAction(entry.entryId)).ok).toBe(true);
    sess.session = waiter.client;
    expect(await clockPhotoUrlAction(entry.entryId)).toEqual({ ok: false, error: "forbidden" });
  });

  it("sin foto: not_found; checada de otra sucursal: not_found", async () => {
    const branch = await freshBranch();
    const other = await freshBranch();
    const pin = freshPin();
    await seedStaff(branch, { name: "Sin retrato", pin });
    const entry = done(await tap(branch, pin));
    expect(await signedClockPhotoUrl(await ownerCtx(branch), entry.entryId)).toEqual({ ok: false, error: "not_found" });
    expect(await signedClockPhotoUrl(await ownerCtx(other), entry.entryId)).toEqual({ ok: false, error: "not_found" });
  });

  it("forgetClockPhoto borra el objeto y la ruta", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    await seedStaff(branch, { name: "Olvido", pin });
    const entry = done(await tap(branch, pin, { photo: await jpeg() }));
    const path = (await entryRow(entry.entryId)).photo_path as string;

    expect(data(await forgetClockPhoto(await ownerCtx(branch), entry.entryId))).toEqual({ entryId: entry.entryId });
    expect(await entryRow(entry.entryId)).toMatchObject({ photo_path: null, photo_status: "taken" });
    const gone = await admin.storage.from(CLOCK_BUCKET).download(path);
    expect(gone.data).toBeNull();
    expect(await forgetClockPhoto(await ownerCtx(branch), entry.entryId)).toEqual({ ok: false, error: "conflict" });
  });
});

describe("personas y contexto", () => {
  it("upsertStaff guarda el hash de checada (≠ hashPin) y nunca devuelve el hash", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    const ctx = data(await clockCtxFrom(a.client, branch, "staff.manage"));
    const row = data(await upsertStaff(ctx, { id: null, name: "Bea", roleTitle: "Barra", membershipId: null, pin }));
    expect(row).toEqual({ id: row.id, name: "Bea", role_title: "Barra", membership_id: null, active: true });
    const { rows } = await pg.query<{ h: string }>("select clock_pin_hash as h from public.staff_members where id = $1", [
      row.id,
    ]);
    expect(rows[0].h).toBe(await hashClockPin(a.orgId, pin));
    expect(rows[0].h).not.toBe(await hashPin(a.orgId, pin));
  });

  it("upsertStaffAction: PIN repetido conflict; sin staff.manage forbidden; entrada mala invalid sin sesión", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    asOwner(branch);
    expect((await upsertStaffAction({ id: null, name: "Uno", roleTitle: null, membershipId: null, pin })).ok).toBe(true);
    expect(await upsertStaffAction({ id: null, name: "Dos", roleTitle: null, membershipId: null, pin })).toEqual({
      ok: false,
      error: "conflict",
    });
    sess.session = waiter.client;
    expect(await upsertStaffAction({ id: null, name: "Tres", roleTitle: null, membershipId: null, pin: freshPin() })).toEqual({
      ok: false,
      error: "forbidden",
    });
    sess.session = null;
    expect(await upsertStaffAction({ id: null, name: "Cuatro", roleTitle: null, membershipId: null, pin: "12a4" })).toEqual({
      ok: false,
      error: "invalid",
    });
  });

  it("clockCtxFrom sin caja y con una sola sucursal usa esa; con dos sucursales y sin caja: no_device", async () => {
    const c = await createOrgWithOwner(`Reloj contexto ${randomUUID().slice(0, 6)}`);
    orgIds.push(c.orgId);
    userIds.push(c.userId);
    const one = data(await clockCtxFrom(c.client, null, "clock.view"));
    expect(one).toMatchObject({ orgId: c.orgId, branchId: c.branchId, timezone: "America/Cancun" });

    const { rows } = await pg.query<{ id: string }>(
      "insert into public.branches (org_id, name) values ($1, 'Segunda') returning id",
      [c.orgId],
    );
    expect(await clockCtxFrom(c.client, null, "clock.view")).toEqual({ ok: false, error: "no_device" });
    // Con la caja vinculada a la segunda, esa; con la caja de OTRO negocio, como sin caja.
    expect(data(await clockCtxFrom(c.client, { orgId: c.orgId, branchId: rows[0].id, deviceId: randomUUID() }, "clock.view")).branchId).toBe(
      rows[0].id,
    );
    expect(await clockCtxFrom(c.client, { orgId: a.orgId, branchId: a.branchId, deviceId: randomUUID() }, "clock.view")).toEqual({
      ok: false,
      error: "no_device",
    });
  });

  it("sin sesión: unauthenticated; mesero sin clock.view: forbidden", async () => {
    sess.session = anonClient();
    expect(await listPresentAction()).toEqual({ ok: false, error: "unauthenticated" });
    sess.session = waiter.client;
    sess.device = { orgId: a.orgId, branchId: a.branchId };
    expect(await listPresentAction()).toEqual({ ok: false, error: "forbidden" });
  });
});

describe("corrección de punta a punta", () => {
  it("correctEntry con comprobante emitido por requestManagerAuthorization funciona de punta a punta", async () => {
    const branch = await freshBranch();
    const pin = freshPin();
    const staffId = await seedStaff(branch, { name: "Carla", pin });
    const punched = await punch(branch, pin);
    const entryId = (punched.data as { entry_id: string }).entry_id;

    // El dueño se fija su PIN de autorización con su contraseña (como en la pantalla).
    const authPin = "482913";
    const verify = (email: string, password: string) => verifyAccountPassword(env.url, env.anonKey, email, password);
    const fixed = await setOwnAuthorizationPin(a.client, admin, { orgId: a.orgId, pin: authPin, password: a.password }, verify);
    expect(fixed).toEqual({ ok: true });

    asOwner(branch);
    const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 10 * 60_000).toISOString();
    const reason = "Checó tarde por la fila";
    const grant = await requestManagerAuthorization(a.membershipId, authPin, "clock.correct", entryId, 1, reason, unixMinute(at));
    if (!grant.ok) throw new Error(`autorización: ${grant.reason}`);

    const requestId = randomUUID();
    const input = { staffId, entryId, kind: "in", at, reason, requestId, authorizationId: grant.authorizationId };
    const fixedEntry = data(await correctEntryAction(input));
    expect(fixedEntry).toMatchObject({
      staff_id: staffId,
      kind: "in",
      corrects_entry_id: entryId,
      authorized_by: a.membershipId,
    });
    expect(Date.parse(fixedEntry.occurred_at)).toBe(Date.parse(at));
    // Reintento del mismo intento: la misma fila.
    expect(data(await correctEntryAction(input)).entry_id).toBe(fixedEntry.entry_id);

    // Y la lectura del día la muestra con su autorizador.
    const today = localDate(new Date().toISOString(), "America/Cancun");
    const day = data(await attendanceAction({ from: today, to: today }));
    const shown = day.entries.find((e) => e.id === fixedEntry.entry_id);
    expect(shown).toMatchObject({ source: "correction", corrects_entry_id: entryId });
    expect(shown?.authorized_by_name).toBeTruthy();
  }, 30_000);

  it("correctEntryAction con entrada mala responde invalid sin pedir contexto", async () => {
    expect(
      await correctEntryAction({ staffId: "x", entryId: null, kind: "in", at: null, reason: "", requestId: "", authorizationId: "" }),
    ).toEqual({ ok: false, error: "invalid" });
  });
});

describe("exportación CSV", () => {
  const WEEK = "2026-11-02"; // lunes, ya pasado
  const IN = "2026-11-02T14:12:00Z"; // 09:12 en America/Cancun
  const OUT = "2026-11-02T22:30:00Z"; // 17:30
  const BOM = "﻿";
  const NASTY = '=HYPERLINK("http://x","clic"), Peña';

  /** Sucursal con una persona de nombre peligroso que trabajó 8:18 el lunes WEEK. */
  async function seedWeek() {
    const branch = await freshBranch();
    const pin = freshPin();
    await seedStaff(branch, { name: NASTY, pin });
    const inId = ((await punch(branch, pin)).data as { entry_id: string }).entry_id;
    // Envejecida unos minutos (ni "too_soon" ni entrada olvidada) para que la segunda sea la salida.
    await setEntryOccurredAt(pg, inId, new Date(Date.now() - 5 * 60_000).toISOString());
    const outData = (await punch(branch, pin)).data as { entry_id: string; kind: string };
    expect(outData.kind).toBe("out");
    await setEntryOccurredAt(pg, inId, IN);
    await setEntryOccurredAt(pg, outData.entry_id, OUT);
    return branch;
  }

  const escapedName = `"'=HYPERLINK(""http://x"",""clic""), Peña"`;

  it("sin sesión: unauthenticated; sin clock.view ni clock.export: forbidden", async () => {
    sess.session = anonClient();
    expect(await exportSummaryCsvAction({ weekStart: WEEK })).toEqual({ ok: false, error: "unauthenticated" });
    sess.session = waiter.client;
    sess.device = { orgId: a.orgId, branchId: a.branchId };
    expect(await exportSummaryCsvAction({ weekStart: WEEK })).toEqual({ ok: false, error: "forbidden" });
    expect(await exportEntriesCsvAction({ from: WEEK, to: WEEK })).toEqual({ ok: false, error: "forbidden" });
  });

  it("exportSummaryCsvAction sin clock.export: forbidden aunque tenga clock.view (lo exige el servidor)", async () => {
    const manager = await createOrgMember(a.orgId, "manager");
    userIds.push(manager.userId);
    sess.session = manager.client;
    sess.device = { orgId: a.orgId, branchId: a.branchId };
    // Con el permiso lee y exporta.
    expect((await exportSummaryCsvAction({ weekStart: WEEK })).ok).toBe(true);
    await pg.query(
      "delete from public.role_permissions where org_id = $1 and role = 'manager' and permission_key = 'clock.export'",
      [a.orgId],
    );
    try {
      expect((await listPresentAction()).ok).toBe(true);
      expect(await exportSummaryCsvAction({ weekStart: WEEK })).toEqual({ ok: false, error: "forbidden" });
      expect(await exportEntriesCsvAction({ from: WEEK, to: WEEK })).toEqual({ ok: false, error: "forbidden" });
    } finally {
      await pg.query(
        "insert into public.role_permissions (org_id, role, permission_key) values ($1, 'manager', 'clock.export') on conflict do nothing",
        [a.orgId],
      );
    }
  }, 30_000);

  it("el resumen trae horas en h:mm, nombre escapado, BOM y nombre de archivo seguro", async () => {
    const branch = await seedWeek();
    asOwner(branch);
    const file = data(await exportSummaryCsvAction({ weekStart: WEEK }));
    expect(file.filename).toBe("asistencia-resumen-2026-11-02.csv");
    expect(file.csv.startsWith(BOM)).toBe(true);
    const lines = file.csv.replace(BOM, "").split("\r\n");
    expect(lines[0]).toBe(
      '"Empleado","Puesto","Semana (inicio)","Horas trabajadas (h:mm)","Minutos de retardo","Días con retardo","Horas extra (h:mm)","Faltas","Días incompletos o sin salida"',
    );
    expect(lines[1]).toBe(`${escapedName},"","2026-11-02","8:18",0,0,"0:18",0,0`);
    expect(lines).toHaveLength(2);
  }, 30_000);

  it("las checadas salen en hora local de la sucursal, sin foto ni PIN, con el nombre escapado", async () => {
    const branch = await seedWeek();
    asOwner(branch);
    const file = data(await exportEntriesCsvAction({ from: WEEK, to: "2026-11-08" }));
    expect(file.filename).toBe("asistencia-checadas-2026-11-02_2026-11-08.csv");
    const lines = file.csv.replace(BOM, "").split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[1].startsWith(`"2026-11-02 09:12",${escapedName}`)).toBe(true);
    expect(lines[2].startsWith('"2026-11-02 17:30",')).toBe(true);
    expect(lines[1]).toContain('"Entrada","Checador"');
    expect(file.csv).not.toMatch(/photo|taken|declined|hash|\.webp/i);
    // Otro rango: solo el encabezado.
    const empty = data(await exportEntriesCsvAction({ from: "2026-11-09", to: "2026-11-15" }));
    expect(empty.csv.replace(BOM, "").split("\r\n")).toHaveLength(1);
  }, 30_000);

  it("entradas malas: invalid sin pedir contexto; semana que no empieza donde dicen las reglas: invalid", async () => {
    expect(await exportSummaryCsvAction({ weekStart: "no-fecha" })).toEqual({ ok: false, error: "invalid" });
    expect(await exportSummaryCsvAction(null)).toEqual({ ok: false, error: "invalid" });
    expect(await exportEntriesCsvAction({ from: "2026-01-01", to: "2026-12-31" })).toEqual({ ok: false, error: "invalid" });
    expect(await exportEntriesCsvAction({ from: "2026-11-09", to: "2026-11-02" })).toEqual({ ok: false, error: "invalid" });
    asOwner({ orgId: a.orgId, branchId: a.branchId, deviceId: randomUUID() });
    expect(await exportSummaryCsvAction({ weekStart: "2026-11-03" })).toEqual({ ok: false, error: "invalid" });
  });
});
