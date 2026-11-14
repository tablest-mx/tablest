import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { hashClockPin } from "@/lib/auth/pin";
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
import {
  CORRECTION_KIND_CODE,
  correctionReceipt,
  photoPathFor,
  punch,
  seedStaff,
  unixMinute,
} from "./helpers/clock";

/**
 * Bloque 4, Tarea 2: correcciones de checadas con comprobante de gerente (`clock_correct`),
 * borrado de foto (`clock_photo_forget`, `_clock_photo_failed`) y presentes del corte por
 * checada (`shift_clocked_members`).
 */

const env = loadLocalEnv();

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let mgr: OrgMember;
let cashier: OrgMember;
let waiter: OrgMember;
/** Membresías de a para enlazar personas (una membresía se enlaza una sola vez por negocio). */
const linkable: OrgMember[] = [];
let pinSeq = 100000;
/** PIN de checada de 6 dígitos único en esta corrida (el PIN es único por negocio). */
const nextPin = () => String(pinSeq++);

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Corrección A ${run}`);
  b = await createOrgWithOwner(`Corrección B ${run}`);
  mgr = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  for (let i = 0; i < 13; i++) linkable.push(await createOrgMember(a.orgId, "waiter"));
}, 120_000);

afterAll(async () => {
  try {
    const users = [a, b, mgr, cashier, waiter, ...linkable].filter(Boolean).map((u) => u.userId);
    await cleanup([a, b].filter(Boolean).map((o) => o.orgId), users);
  } finally {
    await pg?.end();
  }
}, 60_000);

type Br = { orgId: string; branchId: string };
type Corrected = {
  entry_id: string;
  staff_id: string;
  kind: "in" | "out" | "void";
  occurred_at: string;
  corrects_entry_id: string | null;
  authorized_by: string;
};

async function freshBranch(org: OrgWithOwner = a): Promise<Br> {
  const { rows } = await pg.query<{ id: string }>(
    "insert into public.branches (org_id, name) values ($1, $2) returning id",
    [org.orgId, `Sucursal ${randomUUID().slice(0, 6)}`],
  );
  return { orgId: org.orgId, branchId: rows[0].id };
}

/** Hora exacta al minuto, `min` minutos antes del minuto actual. */
const minuteAgo = (min: number) => new Date((Math.floor(Date.now() / 60_000) - min) * 60_000).toISOString();

/** Checada `kind` de `staff` a la hora `iso` (inserción directa como la haría `clock_punch`). */
async function entryAt(br: Br, staffId: string, kind: "in" | "out", iso: string): Promise<string> {
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.time_entries (org_id, branch_id, staff_id, kind, occurred_at, photo_status, source, request_id)
     values ($1, $2, $3, $4, $5, 'none', 'pin', $6) returning id`,
    [br.orgId, br.branchId, staffId, kind, iso, randomUUID()],
  );
  return rows[0].id;
}

interface CorrectArgs {
  br: Br;
  staff: string;
  entry?: string | null;
  kind: string;
  at: string | null;
  reason: string;
  requestId?: string;
  authorization: string | null;
}

const correct = (client: SupabaseClient, x: CorrectArgs) =>
  client.rpc("clock_correct", {
    p_org: x.br.orgId,
    p_branch: x.br.branchId,
    p_staff: x.staff,
    p_entry: x.entry ?? null,
    p_kind: x.kind,
    p_at: x.at,
    p_reason: x.reason,
    p_request_id: x.requestId === undefined ? randomUUID() : x.requestId,
    p_authorization: x.authorization,
  });

function okOf(res: { data: unknown; error: { message: string } | null }): Corrected {
  expect(res.error, res.error?.message).toBeNull();
  return res.data as Corrected;
}

const usedAt = async (receiptId: string) =>
  (await pg.query<{ used_at: Date | null }>("select used_at from public.pin_authorizations where id = $1", [receiptId]))
    .rows[0].used_at;

const entriesOf = async (staffId: string) =>
  (
    await pg.query<{
      id: string;
      kind: string;
      occurred_at: Date;
      source: string;
      corrects_entry_id: string | null;
      reason: string | null;
      corrected_by: string | null;
      authorized_by: string | null;
      photo_status: string;
    }>(
      `select id, kind, occurred_at, source, corrects_entry_id, reason, corrected_by, authorized_by, photo_status
         from public.time_entries where staff_id = $1 order by recorded_at, id`,
      [staffId],
    )
  ).rows;

describe("clock_correct: correcciones con comprobante", () => {
  it("el gerente agrega la salida olvidada de Ana con motivo y comprobante: queda fila correction con corrected_by y authorized_by y la original intacta", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const inAt = minuteAgo(9 * 60);
    const orig = await entryAt(br, ana, "in", inAt);
    const outAt = minuteAgo(60);
    const reason = "Olvidó checar su salida";
    const r = await correctionReceipt(a, ana, "out", outAt, reason, mgr.membershipId);
    const res = okOf(await correct(mgr.client, { br, staff: ana, kind: "out", at: outAt, reason, authorization: r }));
    expect(res).toMatchObject({ staff_id: ana, kind: "out", corrects_entry_id: null, authorized_by: a.membershipId });
    expect(Date.parse(res.occurred_at)).toBe(Date.parse(outAt));
    const rows = await entriesOf(ana);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: orig, kind: "in", source: "pin", corrects_entry_id: null });
    expect(rows[0].occurred_at.toISOString()).toBe(inAt);
    expect(rows[1]).toMatchObject({
      id: res.entry_id, kind: "out", source: "correction", reason, corrected_by: mgr.membershipId,
      authorized_by: a.membershipId, photo_status: "none", corrects_entry_id: null,
    });
    expect(await usedAt(r)).not.toBeNull();
  });

  it("reemplazar la entrada de las 9:12 por 9:05 deja la original y la corrección apunta a ella", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const at912 = minuteAgo(5 * 60);
    const orig = await entryAt(br, ana, "in", at912);
    const at905 = new Date(Date.parse(at912) - 7 * 60_000).toISOString();
    const reason = "Llegó 9:05, el checador falló";
    const r = await correctionReceipt(a, orig, "in", at905, reason);
    const res = okOf(await correct(a.client, { br, staff: ana, entry: orig, kind: "in", at: at905, reason, authorization: r }));
    expect(res).toMatchObject({ kind: "in", corrects_entry_id: orig, authorized_by: a.membershipId });
    expect(Date.parse(res.occurred_at)).toBe(Date.parse(at905));
    const rows = await entriesOf(ana);
    expect(rows.map((e) => [e.id, e.kind, e.occurred_at.toISOString(), e.corrects_entry_id])).toEqual([
      [orig, "in", at912, null],
      [res.entry_id, "in", at905, orig],
    ]);
  });

  it("void anula una checada duplicada", async () => {
    const br = await freshBranch();
    const pin = nextPin();
    const ana = await seedStaff(br, { name: "Ana", pin });
    await entryAt(br, ana, "in", minuteAgo(180));
    const dup = await entryAt(br, ana, "in", minuteAgo(179));
    const reason = "Checada repetida";
    const r = await correctionReceipt(a, dup, "void", null, reason);
    const res = okOf(await correct(a.client, { br, staff: ana, entry: dup, kind: "void", at: null, reason, authorization: r }));
    expect(res).toMatchObject({ kind: "void", corrects_entry_id: dup });
    expect(Date.parse(res.occurred_at)).toBe(Date.parse(minuteAgo(179)));
    // La siguiente checada de Ana es salida: la entrada efectiva es la de hace 3 h.
    const out = await punch(br, pin);
    expect((out.data as { kind: string }).kind).toBe("out");
  });

  it("comprobante con otra hora, otro tipo, otra persona u otro motivo: forbidden y el comprobante sigue sin usar", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const beto = await seedStaff(br, { name: "Beto", pin: nextPin() });
    await entryAt(br, ana, "in", minuteAgo(6 * 60));
    await entryAt(br, beto, "in", minuteAgo(6 * 60));
    const outAt = minuteAgo(30);
    const reason = "Salida olvidada";
    const r = await correctionReceipt(a, ana, "out", outAt, reason);
    const tries: Partial<CorrectArgs>[] = [
      { at: minuteAgo(31) },
      { kind: "in", at: minuteAgo(31 + 60) },
      { staff: beto },
      { reason: "Otro motivo" },
    ];
    for (const t of tries) {
      const res = await correct(a.client, { br, staff: ana, kind: "out", at: outAt, reason, authorization: r, ...t });
      expect(res.error?.code, JSON.stringify(t)).toBe("42501");
      expect(res.error?.message).toBe("forbidden");
    }
    // Sin comprobante: forbidden.
    const none = await correct(a.client, { br, staff: ana, kind: "out", at: outAt, reason, authorization: null });
    expect(none.error?.message).toBe("forbidden");
    // Comprobante que pidió otro (el dueño) usado por el gerente: forbidden.
    const notMine = await correct(mgr.client, { br, staff: ana, kind: "out", at: outAt, reason, authorization: r });
    expect(notMine.error?.message).toBe("forbidden");
    expect(await usedAt(r)).toBeNull();
    expect(await entriesOf(ana)).toHaveLength(1);
    expect(await entriesOf(beto)).toHaveLength(1);
    // Con todo atado igual, sí.
    okOf(await correct(a.client, { br, staff: ana, kind: "out", at: outAt, reason, authorization: r }));
    expect(await usedAt(r)).not.toBeNull();
  });

  it("comprobante de un cajero que pidió y firmó un mesero (sin clock.correct): forbidden", async () => {
    // El cajero puede ver checadas en este negocio (para que el canje sea lo que se prueba).
    await pg.query(
      "insert into public.role_permissions (org_id, role, permission_key) values ($1, 'cashier', 'clock.view') on conflict do nothing",
      [a.orgId],
    );
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    await entryAt(br, ana, "in", minuteAgo(5 * 60));
    const outAt = minuteAgo(20);
    const reason = "Salida olvidada";
    const { rows } = await pg.query<{ id: string }>(
      `insert into public.pin_authorizations (org_id, authorized_by, requested_by, permission_key, subject_id,
                                              subject_version, subject_reason, subject_amount_cents, expires_at)
       values ($1, $2, $3, 'clock.correct', $4, $5, $6, $7, now() + interval '2 minutes') returning id`,
      [a.orgId, waiter.membershipId, cashier.membershipId, ana, CORRECTION_KIND_CODE.out, reason, unixMinute(outAt)],
    );
    const res = await correct(cashier.client, { br, staff: ana, kind: "out", at: outAt, reason, authorization: rows[0].id });
    expect(res.error?.code).toBe("42501");
    expect(res.error?.message).toBe("forbidden");
    expect(await usedAt(rows[0].id)).toBeNull();
    // El mismo cajero con un comprobante del dueño sí puede.
    const r = await correctionReceipt(a, ana, "out", outAt, reason, cashier.membershipId);
    const done = okOf(await correct(cashier.client, { br, staff: ana, kind: "out", at: outAt, reason, authorization: r }));
    expect(done.authorized_by).toBe(a.membershipId);
  });

  it("mismo request_id: misma fila sin gastar un segundo comprobante", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    await entryAt(br, ana, "in", minuteAgo(5 * 60));
    const outAt = minuteAgo(45);
    const reason = "Salida olvidada";
    const requestId = randomUUID();
    const r1 = await correctionReceipt(a, ana, "out", outAt, reason, mgr.membershipId);
    const args = { br, staff: ana, kind: "out", at: outAt, reason, requestId };
    const first = okOf(await correct(mgr.client, { ...args, authorization: r1 }));
    // Reintento con el mismo comprobante: lo guardado.
    expect(okOf(await correct(mgr.client, { ...args, authorization: r1 }))).toEqual(first);
    // Reintento con un segundo comprobante del mismo alcance: lo guardado y el segundo sin gastar.
    const r2 = await correctionReceipt(a, ana, "out", outAt, reason, mgr.membershipId);
    expect(okOf(await correct(mgr.client, { ...args, authorization: r2 }))).toEqual(first);
    expect(await usedAt(r2)).toBeNull();
    expect(await entriesOf(ana)).toHaveLength(2);
    // El reintento también exige un comprobante de ese alcance pedido por quien llama.
    const noAuth = await correct(mgr.client, { ...args, authorization: null });
    expect(noAuth.error?.message).toBe("forbidden");
    const otherScope = await correctionReceipt(a, ana, "out", minuteAgo(46), reason, mgr.membershipId);
    expect((await correct(mgr.client, { ...args, authorization: otherScope })).error?.message).toBe("forbidden");
    const ownerRequested = await correctionReceipt(a, ana, "out", outAt, reason);
    expect((await correct(mgr.client, { ...args, authorization: ownerRequested })).error?.message).toBe("forbidden");
    // Con otro cuerpo (hora, tipo, motivo o persona): conflict sin canjear.
    const beto = await seedStaff(br, { name: "Beto", pin: nextPin() });
    for (const t of [
      { at: minuteAgo(46) },
      { kind: "in" },
      { reason: "Otra cosa" },
      { staff: beto },
    ] as Partial<CorrectArgs>[]) {
      const res = await correct(mgr.client, { ...args, authorization: r2, ...t });
      expect(res.error?.message, JSON.stringify(t)).toBe("conflict");
    }
    // Otra persona que llama con ese request_id: conflict.
    const byOwner = await correct(a.client, { ...args, authorization: ownerRequested });
    expect(byOwner.error?.message).toBe("conflict");
    expect(await usedAt(r2)).toBeNull();
    expect(await usedAt(ownerRequested)).toBeNull();
    expect(await entriesOf(ana)).toHaveLength(2);
  });

  it("corregir una fila ya corregida: conflict; dos correcciones simultáneas de la misma fila: una gana y la otra conflict", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const at = minuteAgo(4 * 60);
    const orig = await entryAt(br, ana, "in", at);
    const fix = (min: number) => new Date(Date.parse(at) - min * 60_000).toISOString();
    const reason = "Hora real";
    const r1 = await correctionReceipt(a, orig, "in", fix(5), reason);
    const first = okOf(await correct(a.client, { br, staff: ana, entry: orig, kind: "in", at: fix(5), reason, authorization: r1 }));
    // Comprobante de la corrección (`first`): sobre la original ya corregida da conflict antes del canje.
    const r2 = await correctionReceipt(a, first.entry_id, "in", fix(6), reason);
    const again = await correct(a.client, { br, staff: ana, entry: orig, kind: "in", at: fix(6), reason, authorization: r2 });
    expect(again.error?.message).toBe("conflict");
    expect(await usedAt(r2)).toBeNull();
    // La corrección sí se puede corregir (una vez).
    okOf(await correct(a.client, { br, staff: ana, entry: first.entry_id, kind: "in", at: fix(6), reason, authorization: r2 }));

    // Simultáneas sobre otra fila.
    const bea = await seedStaff(br, { name: "Bea", pin: nextPin() });
    const beaIn = await entryAt(br, bea, "in", at);
    const rx = await correctionReceipt(a, beaIn, "in", fix(3), reason);
    const ry = await correctionReceipt(a, beaIn, "in", fix(4), reason);
    const results = await Promise.all([
      correct(a.client, { br, staff: bea, entry: beaIn, kind: "in", at: fix(3), reason, authorization: rx }),
      correct(a.client, { br, staff: bea, entry: beaIn, kind: "in", at: fix(4), reason, authorization: ry }),
    ]);
    expect(results.filter((r) => r.error === null)).toHaveLength(1);
    expect(results.filter((r) => r.error?.message === "conflict")).toHaveLength(1);
    const used = [await usedAt(rx), await usedAt(ry)].filter((u) => u !== null);
    expect(used).toHaveLength(1);
    expect((await entriesOf(bea)).filter((e) => e.corrects_entry_id === beaIn)).toHaveLength(1);
  });

  it("una corrección que dejaría dos entradas efectivas seguidas: conflict sin gastar el comprobante", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    await entryAt(br, ana, "in", minuteAgo(5 * 60));
    // Agregar otra entrada sin salida en medio.
    const reason = "Entrada";
    const r = await correctionReceipt(a, ana, "in", minuteAgo(60), reason);
    const res = await correct(a.client, { br, staff: ana, kind: "in", at: minuteAgo(60), reason, authorization: r });
    expect(res.error?.message).toBe("conflict");
    expect(await usedAt(r)).toBeNull();
    // Agregar una entrada ANTES de la existente (también quedarían seguidas).
    const r0 = await correctionReceipt(a, ana, "in", minuteAgo(6 * 60), reason);
    expect((await correct(a.client, { br, staff: ana, kind: "in", at: minuteAgo(6 * 60), reason, authorization: r0 })).error?.message)
      .toBe("conflict");
    // Anular la salida que separa dos entradas.
    const bea = await seedStaff(br, { name: "Bea", pin: nextPin() });
    await entryAt(br, bea, "in", minuteAgo(5 * 60));
    const beaOut = await entryAt(br, bea, "out", minuteAgo(4 * 60));
    await entryAt(br, bea, "in", minuteAgo(3 * 60));
    const rv = await correctionReceipt(a, beaOut, "void", null, "Salida falsa");
    const v = await correct(a.client, { br, staff: bea, entry: beaOut, kind: "void", at: null, reason: "Salida falsa", authorization: rv });
    expect(v.error?.message).toBe("conflict");
    expect(await usedAt(rv)).toBeNull();
    // Una entrada vieja (más allá de stale_open_hours) sin salida no cuenta: sí se puede.
    const caro = await seedStaff(br, { name: "Caro", pin: nextPin() });
    await entryAt(br, caro, "in", minuteAgo(20 * 60));
    const rc = await correctionReceipt(a, caro, "in", minuteAgo(60), reason);
    okOf(await correct(a.client, { br, staff: caro, kind: "in", at: minuteAgo(60), reason, authorization: rc }));
  });

  it("hora futura, con segundos o a más de 24 h del original: invalid", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const at = minuteAgo(2 * 60);
    const orig = await entryAt(br, ana, "in", at);
    const reason = "Corrección";
    const future = new Date((Math.floor(Date.now() / 60_000) + 2) * 60_000).toISOString();
    const withSeconds = new Date(Date.parse(minuteAgo(30)) + 30_000).toISOString();
    const withMs = new Date(Date.parse(minuteAgo(30)) + 1).toISOString();
    const far = new Date(Date.parse(at) - (24 * 60 + 1) * 60_000).toISOString();
    const cases: Partial<CorrectArgs>[] = [
      { kind: "out", at: future },
      { kind: "out", at: withSeconds },
      { kind: "out", at: withMs },
      { entry: orig, kind: "in", at: far },
      { kind: "out", at: null },
      { entry: orig, kind: "void", at: minuteAgo(30) },
      { kind: "void", at: null },
      { kind: "otro", at: minuteAgo(30) },
      { kind: "out", at: minuteAgo(30), staff: null as unknown as string },
      { kind: "out", at: minuteAgo(30), requestId: null as unknown as string },
    ];
    for (const c of cases) {
      const r = await correctionReceipt(a, ana, "out", minuteAgo(30), reason);
      const res = await correct(a.client, { br, staff: ana, kind: "out", at: minuteAgo(30), reason, authorization: r, ...c });
      expect(res.error?.message, JSON.stringify(c)).toBe("invalid");
      expect(await usedAt(r)).toBeNull();
    }
    // Justo 24 h: sí.
    const edge = new Date(Date.parse(at) - 24 * 60 * 60_000).toISOString();
    const r = await correctionReceipt(a, orig, "in", edge, reason);
    okOf(await correct(a.client, { br, staff: ana, entry: orig, kind: "in", at: edge, reason, authorization: r }));
  });

  it("motivo vacío, de 201 caracteres o con salto de línea: invalid", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    await entryAt(br, ana, "in", minuteAgo(3 * 60));
    const at = minuteAgo(10);
    for (const reason of ["", "   ", "x".repeat(201), "Olvidó\nsalir", "Olvidó\tsalir", "Olvidó\n"]) {
      const r = await correctionReceipt(a, ana, "out", at, "x");
      const res = await correct(a.client, { br, staff: ana, kind: "out", at, reason, authorization: r });
      expect(res.error?.message, JSON.stringify(reason)).toBe("invalid");
    }
    // 200 caracteres con espacios en las orillas: se recorta y vale.
    const long = "y".repeat(200);
    const r = await correctionReceipt(a, ana, "out", at, long);
    okOf(await correct(a.client, { br, staff: ana, kind: "out", at, reason: `  ${long}  `, authorization: r }));
    expect((await entriesOf(ana))[1].reason).toBe(long);
  });

  it("quien llama sin clock.view: forbidden", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    await entryAt(br, ana, "in", minuteAgo(3 * 60));
    const at = minuteAgo(10);
    const r = await correctionReceipt(a, ana, "out", at, "Salida", waiter.membershipId);
    const res = await correct(waiter.client, { br, staff: ana, kind: "out", at, reason: "Salida", authorization: r });
    expect(res.error?.code).toBe("42501");
    expect(res.error?.message).toBe("forbidden");
    expect(await usedAt(r)).toBeNull();
  });

  it("persona o entrada de otra sucursal: not_found; otro negocio: forbidden", async () => {
    const home = await freshBranch();
    const away = await freshBranch();
    const ana = await seedStaff(home, { name: "Ana", pin: nextPin() });
    const bea = await seedStaff(away, { name: "Bea", pin: nextPin() });
    const anaIn = await entryAt(home, ana, "in", minuteAgo(3 * 60));
    const beaIn = await entryAt(away, bea, "in", minuteAgo(3 * 60));
    const at = minuteAgo(2 * 60);
    const reason = "Corrección";
    // Persona de la otra sucursal.
    const r1 = await correctionReceipt(a, bea, "out", at, reason);
    expect((await correct(a.client, { br: home, staff: bea, kind: "out", at, reason, authorization: r1 })).error?.message)
      .toBe("not_found");
    // Entrada de otra persona (de otra sucursal) con la persona de aquí.
    const r2 = await correctionReceipt(a, ana, "in", at, reason);
    expect(
      (await correct(a.client, { br: home, staff: ana, entry: beaIn, kind: "in", at, reason, authorization: r2 })).error?.message,
    ).toBe("not_found");
    // Entrada inexistente.
    expect(
      (await correct(a.client, { br: home, staff: ana, entry: randomUUID(), kind: "in", at, reason, authorization: r2 })).error
        ?.message,
    ).toBe("not_found");
    // Otra persona de la misma sucursal.
    const caro = await seedStaff(home, { name: "Caro", pin: nextPin() });
    const r3 = await correctionReceipt(a, caro, "in", at, reason);
    expect(
      (await correct(a.client, { br: home, staff: caro, entry: anaIn, kind: "in", at, reason, authorization: r3 })).error?.message,
    ).toBe("not_found");
    // Negocio ajeno (a llama sobre b) y sucursal de otro negocio.
    const resOrg = await correct(a.client, { br: { orgId: b.orgId, branchId: b.branchId }, staff: ana, kind: "out", at, reason, authorization: r2 });
    expect(resOrg.error?.code).toBe("42501");
    const resBranch = await correct(a.client, { br: { orgId: a.orgId, branchId: b.branchId }, staff: ana, kind: "out", at, reason, authorization: r2 });
    expect(resBranch.error?.code).toBe("42501");
    expect(resBranch.error?.message).toBe("forbidden");
    for (const r of [r1, r2, r3]) expect(await usedAt(r)).toBeNull();
  });

  it("el comprobante queda atado a la checada: uno de agregar no sirve para reemplazar ni uno de anular una checada para otra", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const in1 = await entryAt(br, ana, "in", minuteAgo(10 * 60));
    await entryAt(br, ana, "out", minuteAgo(9 * 60));
    const in2 = await entryAt(br, ana, "in", minuteAgo(3 * 60));
    const outAt = minuteAgo(60);
    const reason = "Salida olvidada";
    // Comprobante de "agregar salida" (sujeto = persona) usado para reemplazar la entrada abierta.
    const add = await correctionReceipt(a, ana, "out", outAt, reason);
    const asReplace = await correct(a.client, { br, staff: ana, entry: in2, kind: "out", at: outAt, reason, authorization: add });
    expect(asReplace.error?.code).toBe("42501");
    expect(asReplace.error?.message).toBe("forbidden");
    // Comprobante de reemplazar una checada usado para agregar.
    const repl = await correctionReceipt(a, in2, "out", outAt, reason);
    expect((await correct(a.client, { br, staff: ana, kind: "out", at: outAt, reason, authorization: repl })).error?.message)
      .toBe("forbidden");
    // Comprobante de anular in2 usado sobre in1, y uno de anular atado solo a la persona.
    const voidIn2 = await correctionReceipt(a, in2, "void", null, "Repetida");
    const voidAna = await correctionReceipt(a, ana, "void", null, "Repetida");
    for (const r of [voidIn2, voidAna]) {
      const res = await correct(a.client, { br, staff: ana, entry: in1, kind: "void", at: null, reason: "Repetida", authorization: r });
      expect(res.error?.message).toBe("forbidden");
    }
    expect((await correct(a.client, { br, staff: ana, entry: in2, kind: "void", at: null, reason: "Repetida", authorization: voidAna })).error?.message)
      .toBe("forbidden");
    for (const r of [add, repl, voidIn2, voidAna]) expect(await usedAt(r)).toBeNull();
    expect(await entriesOf(ana)).toHaveLength(3);
    // Cada uno sí sirve para lo suyo.
    okOf(await correct(a.client, { br, staff: ana, entry: in2, kind: "out", at: outAt, reason, authorization: repl }));
    expect(await usedAt(repl)).not.toBeNull();
    expect(await usedAt(add)).toBeNull();
  });

  it("una anulación no se corrige: invalid sin gastar el comprobante", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    await entryAt(br, ana, "in", minuteAgo(180));
    const dup = await entryAt(br, ana, "in", minuteAgo(179));
    const v = okOf(
      await correct(a.client, {
        br, staff: ana, entry: dup, kind: "void", at: null, reason: "Repetida",
        authorization: await correctionReceipt(a, dup, "void", null, "Repetida"),
      }),
    );
    const reIn = await correctionReceipt(a, v.entry_id, "in", minuteAgo(170), "Deshacer");
    const reVoid = await correctionReceipt(a, v.entry_id, "void", null, "Deshacer");
    expect((await correct(a.client, { br, staff: ana, entry: v.entry_id, kind: "in", at: minuteAgo(170), reason: "Deshacer", authorization: reIn })).error?.message)
      .toBe("invalid");
    expect((await correct(a.client, { br, staff: ana, entry: v.entry_id, kind: "void", at: null, reason: "Deshacer", authorization: reVoid })).error?.message)
      .toBe("invalid");
    expect(await usedAt(reIn)).toBeNull();
    expect(await usedAt(reVoid)).toBeNull();
    expect(await entriesOf(ana)).toHaveLength(3);
  });

  it("request_id de una checada normal: conflict sin gastar el comprobante", async () => {
    const br = await freshBranch();
    const pin = nextPin();
    const ana = await seedStaff(br, { name: "Ana", pin });
    const requestId = randomUUID();
    expect((await punch(br, pin, requestId)).error).toBeNull();
    const at = minuteAgo(1);
    const r = await correctionReceipt(a, ana, "out", at, "Salida");
    const res = await correct(a.client, { br, staff: ana, kind: "out", at, reason: "Salida", requestId, authorization: r });
    expect(res.error?.message).toBe("conflict");
    expect(await usedAt(r)).toBeNull();
    expect(await entriesOf(ana)).toHaveLength(1);
  });

  it("reintento de una anulación: la misma fila sin gastar otro comprobante; con el de otra checada, forbidden", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const first = await entryAt(br, ana, "in", minuteAgo(180));
    const dup = await entryAt(br, ana, "in", minuteAgo(179));
    const reason = "Repetida";
    const requestId = randomUUID();
    const args = { br, staff: ana, entry: dup, kind: "void", at: null, reason, requestId };
    const r1 = await correctionReceipt(a, dup, "void", null, reason);
    const done = okOf(await correct(a.client, { ...args, authorization: r1 }));
    expect(okOf(await correct(a.client, { ...args, authorization: r1 }))).toEqual(done);
    const r2 = await correctionReceipt(a, dup, "void", null, reason);
    expect(okOf(await correct(a.client, { ...args, authorization: r2 }))).toEqual(done);
    expect(await usedAt(r2)).toBeNull();
    const otherEntry = await correctionReceipt(a, first, "void", null, reason);
    expect((await correct(a.client, { ...args, authorization: otherEntry })).error?.message).toBe("forbidden");
    expect(await usedAt(otherEntry)).toBeNull();
    expect(await entriesOf(ana)).toHaveLength(3);
  });

  it("clock_correct toma la persona: una checada simultánea espera y ve la corrección", async () => {
    // Determinista: la corrección queda sin confirmar en c1; la checada (c2) debe esperar y
    // después ver la entrada corregida (sale `out`, no una segunda entrada seguida).
    const br = await freshBranch();
    const pin = nextPin();
    const ana = await seedStaff(br, { name: "Ana", pin });
    await entryAt(br, ana, "out", minuteAgo(3 * 60));
    const inAt = minuteAgo(30);
    const reason = "Entró sin checar";
    const r = await correctionReceipt(a, ana, "in", inAt, reason);
    const c1 = new Client({ connectionString: env.dbUrl });
    const c2 = new Client({ connectionString: env.dbUrl });
    await c1.connect();
    await c2.connect();
    try {
      await c1.query("begin");
      await c1.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: a.userId, role: "authenticated" }),
      ]);
      await c1.query("set local role authenticated");
      const done = await c1.query(
        "select public.clock_correct($1, $2, $3, null, 'in', $4, $5, $6, $7) as r",
        [br.orgId, br.branchId, ana, inAt, reason, randomUUID(), r],
      );
      expect(done.rows[0].r.kind).toBe("in");
      let settled = false;
      const hash = await hashClockPin(br.orgId, pin);
      const second = c2
        .query("select public.clock_punch($1, $2, $3, $4, 'none', null) as r", [br.orgId, br.branchId, hash, randomUUID()])
        .then((res) => {
          settled = true;
          return res.rows[0].r;
        });
      await new Promise((res) => setTimeout(res, 500));
      expect(settled, "la checada debe esperar a la corrección").toBe(false);
      await c1.query("commit");
      expect(await second).toMatchObject({ status: "ok", kind: "out" });
    } finally {
      await c1.end();
      await c2.end();
    }
  });

  it("dos correcciones simultáneas que agregan entradas a la misma persona: la segunda espera y responde conflict", async () => {
    // Sin el `for update` de la persona, ninguna vería la entrada de la otra y quedarían dos
    // entradas efectivas seguidas.
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    await entryAt(br, ana, "out", minuteAgo(3 * 60));
    const reason = "Entró sin checar";
    const at1 = minuteAgo(90);
    const at2 = minuteAgo(60);
    const r1 = await correctionReceipt(a, ana, "in", at1, reason);
    const r2 = await correctionReceipt(a, ana, "in", at2, reason);
    const call = "select public.clock_correct($1, $2, $3, null, 'in', $4, $5, $6, $7) as r";
    const asOwner = async (c: Client) => {
      await c.query("begin");
      await c.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: a.userId, role: "authenticated" }),
      ]);
      await c.query("set local role authenticated");
    };
    const c1 = new Client({ connectionString: env.dbUrl });
    const c2 = new Client({ connectionString: env.dbUrl });
    await c1.connect();
    await c2.connect();
    try {
      await asOwner(c1);
      await c1.query(call, [br.orgId, br.branchId, ana, at1, reason, randomUUID(), r1]);
      await asOwner(c2);
      let settled = false;
      const second = c2.query(call, [br.orgId, br.branchId, ana, at2, reason, randomUUID(), r2]).then(
        () => { settled = true; return null; },
        (e: Error) => { settled = true; return e.message; },
      );
      await new Promise((res) => setTimeout(res, 500));
      expect(settled, "la segunda corrección debe esperar a la primera").toBe(false);
      await c1.query("commit");
      expect(await second).toBe("conflict");
      await c2.query("rollback");
    } finally {
      await c1.end();
      await c2.end();
    }
    expect((await entriesOf(ana)).map((e) => e.kind)).toEqual(["out", "in"]);
    expect(await usedAt(r2)).toBeNull();
  });
});

describe("fotos de checada", () => {
  it("clock_photo_forget deja photo_status taken y ruta nula; sin foto: conflict", async () => {
    const br = await freshBranch();
    const pin = nextPin();
    await seedStaff(br, { name: "Ana", pin });
    const requestId = randomUUID();
    const path = photoPathFor(br, requestId);
    const p = await punch(br, pin, requestId, { status: "taken", path });
    const entry = (p.data as { entry_id: string }).entry_id;
    // Mesero (sin clock.correct): forbidden.
    const denied = await waiter.client.rpc("clock_photo_forget", { p_org: br.orgId, p_branch: br.branchId, p_entry: entry });
    expect(denied.error?.code).toBe("42501");
    // Otra sucursal: not_found.
    const away = await freshBranch();
    const nf = await mgr.client.rpc("clock_photo_forget", { p_org: away.orgId, p_branch: away.branchId, p_entry: entry });
    expect(nf.error?.message).toBe("not_found");
    // Otro negocio: forbidden.
    const other = await a.client.rpc("clock_photo_forget", { p_org: b.orgId, p_branch: b.branchId, p_entry: entry });
    expect(other.error?.code).toBe("42501");
    const res = await mgr.client.rpc("clock_photo_forget", { p_org: br.orgId, p_branch: br.branchId, p_entry: entry });
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ entry_id: entry, old_path: path });
    const row = await pg.query("select photo_path, photo_status from public.time_entries where id = $1", [entry]);
    expect(row.rows[0]).toEqual({ photo_path: null, photo_status: "taken" });
    const again = await mgr.client.rpc("clock_photo_forget", { p_org: br.orgId, p_branch: br.branchId, p_entry: entry });
    expect(again.error?.message).toBe("conflict");
    // Queda en la bitácora quién borró la foto y de qué checada (una sola vez: los rechazos no anotan).
    const log = await pg.query(
      `select membership_id, actor_membership_id, detail from public.access_log
        where org_id = $1 and event = 'clock_photo_forgotten' and detail = $2`,
      [br.orgId, entry],
    );
    expect(log.rows).toEqual([{ membership_id: mgr.membershipId, actor_membership_id: mgr.membershipId, detail: entry }]);
  });

  it("_clock_photo_failed y clock_punch no son ejecutables por authenticated", async () => {
    const br = await freshBranch();
    const pin = nextPin();
    await seedStaff(br, { name: "Ana", pin });
    const requestId = randomUUID();
    const path = photoPathFor(br, requestId);
    const entry = ((await punch(br, pin, requestId, { status: "taken", path })).data as { entry_id: string }).entry_id;
    for (const client of [anonClient(), a.client]) {
      const failed = await client.rpc("_clock_photo_failed", { p_org: br.orgId, p_entry: entry });
      expect(failed.error?.code).toBe("42501");
      const p = await client.rpc("clock_punch", {
        p_org: br.orgId, p_branch: br.branchId, p_pin_hash: await hashClockPin(br.orgId, pin),
        p_request_id: randomUUID(), p_photo_status: "none", p_photo_path: null,
      });
      expect(p.error?.code).toBe("42501");
    }
    // El rol de servicio sí: ruta nula y estado failed; repetirlo no hace nada.
    for (let i = 0; i < 2; i++) {
      const ok = await adminClient().rpc("_clock_photo_failed", { p_org: br.orgId, p_entry: entry });
      expect(ok.error, ok.error?.message).toBeNull();
    }
    const row = await pg.query("select photo_path, photo_status from public.time_entries where id = $1", [entry]);
    expect(row.rows[0]).toEqual({ photo_path: null, photo_status: "failed" });
    // De otro negocio: not_found.
    const wrongOrg = await adminClient().rpc("_clock_photo_failed", { p_org: b.orgId, p_entry: entry });
    expect(wrongOrg.error?.message).toBe("not_found");
  });
});

describe("shift_clocked_members", () => {
  /** Turno abierto en `br` desde `openedIso` (inserción directa). */
  async function openShiftAt(br: Br, openedIso: string): Promise<string> {
    const { rows } = await pg.query<{ id: string }>(
      `insert into public.shifts (org_id, branch_id, opened_by, opened_at, opening_cash_cents)
       values ($1, $2, $3, $4, 0) returning id`,
      [br.orgId, br.branchId, a.membershipId, openedIso],
    );
    return rows[0].id;
  }
  const clocked = (client: SupabaseClient, br: Br, shift: string) =>
    client.rpc("shift_clocked_members", { p_org: br.orgId, p_branch: br.branchId, p_shift: shift });

  it("sin personas enlazadas uses_clock false", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    await entryAt(br, ana, "in", minuteAgo(30));
    const shift = await openShiftAt(br, minuteAgo(60));
    const res = await clocked(a.client, br, shift);
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ uses_clock: false, membership_ids: [] });
  });

  it("Ana enlazada que checó a las 10:00 en un turno abierto a las 9:00 aparece; quien salió antes de abrir el turno no; quien entró ayer hace 3 h sin salir sí", async () => {
    const br = await freshBranch();
    const [mAna, mBeto, mCaro, mDani, mEva, mFer] = linkable;
    const staff = async (name: string, m: OrgMember) =>
      seedStaff(br, { name, pin: nextPin(), membershipId: m.membershipId });
    const opened = Date.parse(minuteAgo(2 * 60));
    const at = (h: number) => new Date(opened + h * 3_600_000).toISOString();
    const shift = await openShiftAt(br, at(0));
    // Ana: entró una hora después de abrir.
    await entryAt(br, await staff("Ana", mAna), "in", at(1));
    // Beto: entró y salió antes de abrir.
    const beto = await staff("Beto", mBeto);
    await entryAt(br, beto, "in", at(-5));
    await entryAt(br, beto, "out", at(-3));
    // Caro: entró 3 h antes de abrir y no ha salido.
    await entryAt(br, await staff("Caro", mCaro), "in", at(-3));
    // Dani: entrada de hace 20 h sin salida (olvidada; más que stale_open_hours).
    await entryAt(br, await staff("Dani", mDani), "in", at(-20));
    // Eva: checó en el turno pero está desactivada.
    const eva = await staff("Eva", mEva);
    await entryAt(br, eva, "in", at(1));
    await pg.query("update public.staff_members set active = false where id = $1", [eva]);
    // Fer: su única checada dentro del turno quedó anulada.
    const fer = await staff("Fer", mFer);
    const ferIn = await entryAt(br, fer, "in", at(1));
    const rv = await correctionReceipt(a, ferIn, "void", null, "Error");
    okOf(await correct(a.client, { br, staff: fer, entry: ferIn, kind: "void", at: null, reason: "Error", authorization: rv }));
    // Sin cuenta: no tiene membresía que proponer.
    await entryAt(br, await seedStaff(br, { name: "Gil", pin: nextPin() }), "in", at(1));

    const res = await clocked(a.client, br, shift);
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({
      uses_clock: true,
      membership_ids: [mAna.membershipId, mCaro.membershipId].sort(),
    });
  });

  it("persona enlazada de otra sucursal del mismo negocio o con la membresía inactiva: no aparece", async () => {
    const br = await freshBranch();
    const other = await freshBranch();
    const [mHana, mIvan, mJuan] = linkable.slice(6, 9);
    const opened = Date.parse(minuteAgo(2 * 60));
    const at = (h: number) => new Date(opened + h * 3_600_000).toISOString();
    const shift = await openShiftAt(br, at(0));
    // Hana: enlazada, checó dentro del horario del turno, pero en la otra sucursal.
    const hana = await seedStaff(other, { name: "Hana", pin: nextPin(), membershipId: mHana.membershipId });
    await entryAt(other, hana, "in", at(1));
    // Ivan: de esta sucursal y checó en el turno, pero su membresía está inactiva.
    const ivan = await seedStaff(br, { name: "Ivan", pin: nextPin(), membershipId: mIvan.membershipId });
    await entryAt(br, ivan, "in", at(1));
    await pg.query("update public.memberships set active = false where id = $1", [mIvan.membershipId]);
    // Juan: sí.
    const juan = await seedStaff(br, { name: "Juan", pin: nextPin(), membershipId: mJuan.membershipId });
    await entryAt(br, juan, "in", at(1));
    const res = await clocked(a.client, br, shift);
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ uses_clock: true, membership_ids: [mJuan.membershipId] });
  });

  it("turno cerrado: cuenta lo que pasó entre apertura y cierre, no lo de después; una corrección mueve a la persona dentro o fuera", async () => {
    const br = await freshBranch();
    const [mKai, mLeo, mMia, mNico] = linkable.slice(9, 13);
    const opened = Date.parse(minuteAgo(6 * 60));
    const at = (h: number) => new Date(opened + h * 3_600_000).toISOString();
    const { rows } = await pg.query<{ id: string }>(
      `insert into public.shifts (org_id, branch_id, opened_by, opened_at, opening_cash_cents, status,
                                  closed_by, closed_at, expected_cash_cents, counted_cash_cents, difference_cents,
                                  expected_card_cents, counted_card_cents, difference_card_cents,
                                  expected_transfer_cents, counted_transfer_cents, difference_transfer_cents, tips_cents)
       values ($1, $2, $3, $4, 0, 'closed', $3, $5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) returning id`,
      [br.orgId, br.branchId, a.membershipId, at(0), at(3)],
    );
    const shift = rows[0].id;
    const staff = (name: string, m: OrgMember) => seedStaff(br, { name, pin: nextPin(), membershipId: m.membershipId });
    // Kai: entró y salió durante el turno.
    const kai = await staff("Kai", mKai);
    await entryAt(br, kai, "in", at(1));
    await entryAt(br, kai, "out", at(2));
    // Leo: entró después del cierre.
    await entryAt(br, await staff("Leo", mLeo), "in", at(4));
    // Mia: entró en el turno, pero se corrigió a después del cierre.
    const mia = await staff("Mia", mMia);
    const miaIn = await entryAt(br, mia, "in", at(1));
    okOf(await correct(a.client, {
      br, staff: mia, entry: miaIn, kind: "in", at: at(4), reason: "Hora real",
      authorization: await correctionReceipt(a, miaIn, "in", at(4), "Hora real"),
    }));
    // Nico: entró después del cierre, pero se corrigió a dentro del turno.
    const nico = await staff("Nico", mNico);
    const nicoIn = await entryAt(br, nico, "in", at(4));
    okOf(await correct(a.client, {
      br, staff: nico, entry: nicoIn, kind: "in", at: at(2), reason: "Hora real",
      authorization: await correctionReceipt(a, nicoIn, "in", at(2), "Hora real"),
    }));
    const res = await clocked(a.client, br, shift);
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ uses_clock: true, membership_ids: [mKai.membershipId, mNico.membershipId].sort() });
  });

  it("es volatile (usa la hora del reloj)", async () => {
    const { rows } = await pg.query<{ provolatile: string }>(
      "select provolatile from pg_proc where oid = 'public.shift_clocked_members(uuid, uuid, uuid)'::regprocedure",
    );
    expect(rows[0].provolatile).toBe("v");
  });

  it("un cajero con shift.manage lo lee; un mesero recibe forbidden; turno de otra sucursal: not_found", async () => {
    const br = await freshBranch();
    const shift = await openShiftAt(br, minuteAgo(60));
    const ok = await clocked(cashier.client, br, shift);
    expect(ok.error, ok.error?.message).toBeNull();
    expect(ok.data).toEqual({ uses_clock: false, membership_ids: [] });
    const denied = await clocked(waiter.client, br, shift);
    expect(denied.error?.code).toBe("42501");
    const away = await freshBranch();
    expect((await clocked(cashier.client, away, shift)).error?.message).toBe("not_found");
    expect((await clocked(cashier.client, br, randomUUID())).error?.message).toBe("not_found");
    expect((await clocked(a.client, { orgId: b.orgId, branchId: b.branchId }, shift)).error?.code).toBe("42501");
  });
});
