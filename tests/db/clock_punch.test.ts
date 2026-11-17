import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { hashClockPin } from "@/lib/auth/pin";
import { loadLocalEnv } from "./helpers/local-env";
import { adminClient, anonClient, cleanup, createOrgWithOwner, type OrgWithOwner } from "./helpers";
import { ageClockFailures, photoPathFor, punch, seedStaff, setEntryOccurredAt } from "./helpers/clock";

/**
 * Bloque 4, Tarea 1: `clock_punch` (solo rol de servicio). Idempotencia por `request_id`,
 * doble toque, salida olvidada, límite de intentos por sucursal e inmutabilidad de
 * `time_entries` (también para `service_role`).
 */

const env = loadLocalEnv();

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Checada A ${run}`);
  b = await createOrgWithOwner(`Checada B ${run}`);
}, 60_000);

afterAll(async () => {
  try {
    await cleanup([a, b].filter(Boolean).map((o) => o.orgId), [a, b].filter(Boolean).map((o) => o.userId));
  } finally {
    await pg?.end();
  }
}, 60_000);

type PunchOk = {
  status: "ok";
  entry_id: string;
  staff_id: string;
  name: string;
  kind: "in" | "out";
  occurred_at: string;
  photo_status: string;
  photo_path: string | null;
  replayed: boolean;
};
type PunchOut = PunchOk | { status: string; [k: string]: unknown };

/** Sucursal nueva del negocio `a` (cada prueba la suya: el límite de intentos es por sucursal). */
async function freshBranch(org: OrgWithOwner = a): Promise<{ orgId: string; branchId: string }> {
  const { rows } = await pg.query<{ id: string }>(
    "insert into public.branches (org_id, name) values ($1, $2) returning id",
    [org.orgId, `Sucursal ${randomUUID().slice(0, 6)}`],
  );
  return { orgId: org.orgId, branchId: rows[0].id };
}

async function ok(res: { data: unknown; error: { message: string } | null }): Promise<PunchOk> {
  expect(res.error, res.error?.message).toBeNull();
  const out = res.data as PunchOut;
  expect(out.status, JSON.stringify(out)).toBe("ok");
  return out as PunchOk;
}

const entriesOf = async (staffId: string) =>
  (
    await pg.query<{ id: string; kind: string; request_id: string }>(
      "select id, kind, request_id from public.time_entries where staff_id = $1 order by occurred_at, id",
      [staffId],
    )
  ).rows;

const failuresOf = async (branchId: string) =>
  (
    await pg.query<{ n: number }>("select count(*)::int as n from public.clock_pin_failures where branch_id = $1", [
      branchId,
    ])
  ).rows[0].n;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

describe("clock_punch: entrada y salida", () => {
  it("primera checada de Ana es in y la segunda (tras 60 s, fijando occurred_at de prueba) es out", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "4821" });
    const first = await ok(await punch(br, "4821"));
    expect(first).toMatchObject({
      staff_id: ana, name: "Ana", kind: "in", photo_status: "none", photo_path: null, replayed: false,
    });
    expect(Math.abs(Date.parse(first.occurred_at) - Date.now())).toBeLessThan(60_000);
    await setEntryOccurredAt(pg, first.entry_id, ago(2 * 60_000));
    const second = await ok(await punch(br, "4821"));
    expect(second.kind).toBe("out");
    // Y la tercera vuelve a ser entrada.
    await setEntryOccurredAt(pg, second.entry_id, ago(60_000 + 5_000));
    expect((await ok(await punch(br, "4821"))).kind).toBe("in");
    expect((await entriesOf(ana)).map((e) => e.kind)).toEqual(["in", "out", "in"]);
    const row = await pg.query(
      "select source, branch_id, corrects_entry_id, reason, corrected_by, authorized_by from public.time_entries where id = $1",
      [first.entry_id],
    );
    expect(row.rows[0]).toEqual({
      source: "pin", branch_id: br.branchId, corrects_entry_id: null, reason: null, corrected_by: null, authorized_by: null,
    });
  });

  it("mismo request_id devuelve la misma entrada con replayed true y una sola fila", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "5821" });
    const requestId = randomUUID();
    const photo = { status: "taken" as const, path: photoPathFor(br, requestId) };
    const first = await ok(await punch(br, "5821", requestId, photo));
    expect(first.photo_status).toBe("taken");
    expect(first.photo_path).toBe(photo.path);
    // Aunque ya pasó más de un minuto: un reintento no es una checada nueva.
    await setEntryOccurredAt(pg, first.entry_id, ago(5 * 60_000));
    const again = await ok(await punch(br, "5821", requestId, photo));
    expect(again).toMatchObject({
      entry_id: first.entry_id, staff_id: ana, kind: "in", photo_status: "taken", photo_path: photo.path, replayed: true,
    });
    expect(await entriesOf(ana)).toHaveLength(1);
  });

  it("mismo request_id con otro PIN: invalid_pin y cuenta como fallo (no revela si el PIN es el de la checada)", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "6821" });
    const beto = await seedStaff(br, { name: "Beto", pin: "6822" });
    const requestId = randomUUID();
    await ok(await punch(br, "6821", requestId));
    // El PIN válido de otra persona con el request_id de Ana: igual que un PIN equivocado.
    const res = await punch(br, "6822", requestId);
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ status: "invalid_pin" });
    expect(await entriesOf(beto)).toEqual([]);
    expect(await failuresOf(br.branchId)).toBe(1);
    // Un PIN inexistente con ese request_id: también fallo.
    const unknown = await punch(br, "0000", requestId);
    expect(unknown.error, unknown.error?.message).toBeNull();
    expect(unknown.data).toEqual({ status: "invalid_pin" });
    expect(await failuresOf(br.branchId)).toBe(2);
    expect(await entriesOf(ana)).toHaveLength(1);
  });

  it("10 reintentos con PIN equivocado y el mismo request_id bloquean la sucursal; bloqueada, ni el reintento legítimo pasa", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "6831" });
    const requestId = randomUUID();
    const first = await ok(await punch(br, "6831", requestId));
    for (let i = 1; i <= 9; i++) {
      expect((await punch(br, String(1000 + i), requestId)).data, `fallo ${i}`).toEqual({ status: "invalid_pin" });
    }
    const tenth = (await punch(br, "1010", requestId)).data as { status: string; retry_at: string };
    expect(tenth.status).toBe("locked");
    expect(await failuresOf(br.branchId)).toBe(10);
    // Bloqueada: el request_id de Ana con su PIN correcto responde locked (no confirma el PIN).
    const replay = (await punch(br, "6831", requestId)).data as { status: string; retry_at: string };
    expect(replay.status).toBe("locked");
    expect(replay.retry_at).toBe(tenth.retry_at);
    // Y uno equivocado tampoco suma.
    expect(((await punch(br, "1011", requestId)).data as { status: string }).status).toBe("locked");
    expect(await failuresOf(br.branchId)).toBe(10);
    // Al vencer el bloqueo, el reintento legítimo vuelve a dar lo guardado.
    await ageClockFailures(pg, br.orgId, br.branchId, 15);
    expect(await ok(await punch(br, "6831", requestId))).toMatchObject({ entry_id: first.entry_id, replayed: true });
    expect(await entriesOf(ana)).toHaveLength(1);
  });

  it("sucursal bloqueada: un request_id ajeno con el PIN correcto responde locked", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "6841" });
    const anaRequest = randomUUID();
    await ok(await punch(br, "6841", anaRequest));
    // Se bloquea con request_id nuevos.
    for (let i = 0; i < 10; i++) await punch(br, "6849");
    expect(await failuresOf(br.branchId)).toBe(10);
    const res = await punch(br, "6841", anaRequest);
    expect(res.error, res.error?.message).toBeNull();
    expect((res.data as { status: string }).status).toBe("locked");
    expect(await entriesOf(ana)).toHaveLength(1);
  });

  it("reintento desde otra sucursal: conflict sin importar el PIN y sin contar fallo", async () => {
    const home = await freshBranch();
    const away = await freshBranch();
    const ana = await seedStaff(home, { name: "Ana", pin: "6851" });
    const requestId = randomUUID();
    await ok(await punch(home, "6851", requestId));
    for (const pin of ["6851", "6859"]) {
      const res = await punch(away, pin, requestId);
      expect(res.error?.message, pin).toBe("conflict");
    }
    expect(await failuresOf(away.branchId)).toBe(0);
    expect(await entriesOf(ana)).toHaveLength(1);
  });

  it("reintento con otra foto (estado o ruta distintos): conflict", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "6861" });
    const withPhoto = randomUUID();
    const taken = { status: "taken" as const, path: photoPathFor(br, withPhoto) };
    const first = await ok(await punch(br, "6861", withPhoto, taken));
    for (const other of [
      { status: "none" as const, path: null },
      { status: "failed" as const, path: null },
    ]) {
      const res = await punch(br, "6861", withPhoto, other);
      expect(res.error?.message, other.status).toBe("conflict");
    }
    // Sin foto la primera vez y con foto en el reintento: la ruta no quedaría registrada.
    await setEntryOccurredAt(pg, first.entry_id, ago(5 * 60_000));
    const noPhoto = randomUUID();
    await ok(await punch(br, "6861", noPhoto));
    for (const other of [
      { status: "taken" as const, path: photoPathFor(br, noPhoto) },
      { status: "declined" as const, path: null },
    ]) {
      const res = await punch(br, "6861", noPhoto, other);
      expect(res.error?.message, other.status).toBe("conflict");
    }
    // El reintento idéntico sí.
    expect((await ok(await punch(br, "6861", withPhoto, taken))).replayed).toBe(true);
    expect(await entriesOf(ana)).toHaveLength(2);
    expect(await failuresOf(br.branchId)).toBe(0);
  });

  it("reintento con la misma foto tras subida fallida u olvidada: devuelve lo guardado sin fila nueva", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "6871" });
    // 1) La subida falló: `_clock_photo_failed` dejó la fila en `failed` y sin ruta.
    const failedReq = randomUUID();
    const failedPhoto = { status: "taken" as const, path: photoPathFor(br, failedReq) };
    const first = await ok(await punch(br, "6871", failedReq, failedPhoto));
    const marked = await adminClient().rpc("_clock_photo_failed", { p_org: br.orgId, p_entry: first.entry_id });
    expect(marked.error, marked.error?.message).toBeNull();
    const again = await ok(await punch(br, "6871", failedReq, failedPhoto));
    expect(again).toMatchObject({
      entry_id: first.entry_id, staff_id: ana, kind: "in", photo_status: "failed", photo_path: null, replayed: true,
    });
    // 2) El gerente olvidó la foto (ruta nula, sigue `taken`) antes del reintento.
    await setEntryOccurredAt(pg, first.entry_id, ago(5 * 60_000));
    const forgotReq = randomUUID();
    const forgotPhoto = { status: "taken" as const, path: photoPathFor(br, forgotReq) };
    const second = await ok(await punch(br, "6871", forgotReq, forgotPhoto));
    await pg.query("update public.time_entries set photo_path = null where id = $1", [second.entry_id]);
    expect(await ok(await punch(br, "6871", forgotReq, forgotPhoto))).toMatchObject({
      entry_id: second.entry_id, kind: "out", photo_status: "taken", photo_path: null, replayed: true,
    });
    // Con otra foto (estado distinto) sigue siendo conflict.
    const res = await punch(br, "6871", failedReq, { status: "declined", path: null });
    expect(res.error?.message).toBe("conflict");
    expect(await entriesOf(ana)).toHaveLength(2);
    expect(await failuresOf(br.branchId)).toBe(0);
  });

  it("otro request_id dentro de 60 s: too_soon sin fila nueva", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "7821" });
    const first = await ok(await punch(br, "7821"));
    const res = await punch(br, "7821");
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ status: "too_soon", last_kind: "in", last_at: first.occurred_at });
    expect(await entriesOf(ana)).toHaveLength(1);
  });

  it("entrada de hace 17 h sin salida: la siguiente checada es in", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "8821" });
    const first = await ok(await punch(br, "8821"));
    await setEntryOccurredAt(pg, first.entry_id, ago(17 * 3_600_000));
    expect((await ok(await punch(br, "8821"))).kind).toBe("in");
    // Con stale_open_hours 18 en la sucursal, la misma entrada vieja sí se cerraría.
    const bea = await seedStaff(br, { name: "Bea", pin: "8822" });
    const old = await ok(await punch(br, "8822"));
    await setEntryOccurredAt(pg, old.entry_id, ago(17 * 3_600_000));
    await pg.query("insert into public.attendance_settings (org_id, branch_id, stale_open_hours) values ($1, $2, 18)", [
      br.orgId, br.branchId,
    ]);
    expect((await ok(await punch(br, "8822"))).kind).toBe("out");
    expect((await entriesOf(ana)).map((e) => e.kind)).toEqual(["in", "in"]);
    expect((await entriesOf(bea)).map((e) => e.kind)).toEqual(["in", "out"]);
  });
});

describe("clock_punch: concurrencia", () => {
  it("dos toques simultáneos de la misma persona con request_id distintos: uno ok y otro too_soon, una sola fila", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "9821" });
    const results = await Promise.all([punch(br, "9821"), punch(br, "9821"), punch(br, "9821")]);
    for (const r of results) expect(r.error, r.error?.message).toBeNull();
    const statuses = results.map((r) => (r.data as { status: string }).status).sort();
    expect(statuses).toEqual(["ok", "too_soon", "too_soon"]);
    const rows = await entriesOf(ana);
    expect(rows.map((e) => e.kind)).toEqual(["in"]);
  });

  it("con la primera checada sin confirmar, la segunda de la misma persona espera y luego da too_soon", async () => {
    // Determinista: dos conexiones; la primera deja su transacción abierta. Sin el candado de
    // sucursal ni el `for update`, la segunda no esperaría e insertaría otra entrada.
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "9851" });
    const hash = await hashClockPin(br.orgId, "9851");
    const call = "select public.clock_punch($1, $2, $3, $4, 'none', null) as r";
    const c1 = new Client({ connectionString: env.dbUrl });
    const c2 = new Client({ connectionString: env.dbUrl });
    await c1.connect();
    await c2.connect();
    try {
      await c1.query("begin");
      const first = (await c1.query(call, [br.orgId, br.branchId, hash, randomUUID()])).rows[0].r;
      expect(first.status).toBe("ok");
      let settled = false;
      const second = c2.query(call, [br.orgId, br.branchId, hash, randomUUID()]).then((res) => {
        settled = true;
        return res.rows[0].r;
      });
      await new Promise((r) => setTimeout(r, 500));
      expect(settled, "la segunda checada debe esperar a la primera").toBe(false);
      await c1.query("commit");
      expect(await second).toMatchObject({ status: "too_soon", last_kind: "in" });
      expect(await entriesOf(ana)).toHaveLength(1);
    } finally {
      await c1.end();
      await c2.end();
    }
  });

  it("dos toques simultáneos con el mismo request_id: uno ok y otro replayed, una sola fila", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "9831" });
    const requestId = randomUUID();
    const [r1, r2] = await Promise.all([punch(br, "9831", requestId), punch(br, "9831", requestId)]);
    const outs = [await ok(r1), await ok(r2)];
    expect(outs.map((o) => o.replayed).sort()).toEqual([false, true]);
    expect(outs[0].entry_id).toBe(outs[1].entry_id);
    expect(await entriesOf(ana)).toHaveLength(1);
  });

  it("el mismo request_id en dos sucursales a la vez: una ok y la otra conflict", async () => {
    const home = await freshBranch();
    const away = await freshBranch();
    const ana = await seedStaff(home, { name: "Ana", pin: "9841" });
    const bea = await seedStaff(away, { name: "Bea", pin: "9842" });
    const requestId = randomUUID();
    const [r1, r2] = await Promise.all([punch(home, "9841", requestId), punch(away, "9842", requestId)]);
    const okCount = [r1, r2].filter((r) => r.error === null && (r.data as { status: string }).status === "ok").length;
    expect(okCount).toBe(1);
    expect([r1, r2].filter((r) => r.error?.message === "conflict")).toHaveLength(1);
    expect((await entriesOf(ana)).length + (await entriesOf(bea)).length).toBe(1);
  });
});

describe("clock_punch: PIN y límite de intentos", () => {
  it("PIN inexistente: invalid_pin y una fila en clock_pin_failures", async () => {
    const br = await freshBranch();
    await seedStaff(br, { name: "Ana", pin: "1821" });
    const res = await punch(br, "1822");
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ status: "invalid_pin" });
    expect(await failuresOf(br.branchId)).toBe(1);
  });

  it("10 fallos bloquean: el 11.º intento, aun con PIN correcto, responde locked; al envejecer los fallos 15 min vuelve a checar", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "2821" });
    const wrong = await hashClockPin(br.orgId, "9999");
    const attempt = (hash: string) =>
      adminClient().rpc("clock_punch", {
        p_org: br.orgId, p_branch: br.branchId, p_pin_hash: hash, p_request_id: randomUUID(),
        p_photo_status: "none", p_photo_path: null,
      });
    for (let i = 1; i <= 9; i++) {
      expect((await attempt(wrong)).data, `fallo ${i}`).toEqual({ status: "invalid_pin" });
    }
    const tenth = (await attempt(wrong)).data as { status: string; retry_at: string };
    expect(tenth.status).toBe("locked");
    const locked = (await punch(br, "2821")).data as { status: string; retry_at: string };
    expect(locked.status).toBe("locked");
    const oldest = (
      await pg.query<{ t: Date }>("select min(created_at) as t from public.clock_pin_failures where branch_id = $1", [
        br.branchId,
      ])
    ).rows[0].t;
    expect(Date.parse(locked.retry_at)).toBe(oldest.getTime() + 15 * 60_000);
    // Bloqueado no cuenta más fallos ni checa.
    expect(await failuresOf(br.branchId)).toBe(10);
    expect(await entriesOf(ana)).toEqual([]);
    // Otra sucursal del mismo negocio no está bloqueada.
    const other = await freshBranch();
    await seedStaff(other, { name: "Otra", pin: "2822" });
    await ok(await punch(other, "2822"));

    await ageClockFailures(pg, br.orgId, br.branchId, 14);
    expect(((await punch(br, "2821")).data as { status: string }).status).toBe("locked");
    await ageClockFailures(pg, br.orgId, br.branchId, 1);
    expect((await ok(await punch(br, "2821"))).kind).toBe("in");
  });

  it("un acierto no reinicia el contador", async () => {
    const br = await freshBranch();
    await seedStaff(br, { name: "Ana", pin: "3821" });
    for (let i = 0; i < 5; i++) expect((await punch(br, "3829")).data).toEqual({ status: "invalid_pin" });
    await ok(await punch(br, "3821"));
    for (let i = 0; i < 4; i++) expect((await punch(br, "3829")).data).toEqual({ status: "invalid_pin" });
    expect(((await punch(br, "3829")).data as { status: string }).status).toBe("locked");
  });

  it("persona de otra sucursal: forbidden", async () => {
    const home = await freshBranch();
    const away = await freshBranch();
    const ana = await seedStaff(home, { name: "Ana", pin: "4831" });
    const res = await punch(away, "4831");
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ status: "forbidden" });
    expect(await entriesOf(ana)).toEqual([]);
    expect(await failuresOf(away.branchId)).toBe(0);
  });

  it("inactiva: inactive", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "4841" });
    await pg.query("update public.staff_members set active = false where id = $1", [ana]);
    expect((await punch(br, "4841")).data).toEqual({ status: "inactive" });
    expect(await entriesOf(ana)).toEqual([]);
  });

  it("sucursal de otro negocio: forbidden (42501)", async () => {
    await seedStaff(a, { name: "Ana", pin: "4851" });
    const res = await punch({ orgId: a.orgId, branchId: b.branchId }, "4851");
    expect(res.error?.code).toBe("42501");
    expect(res.error?.message).toBe("forbidden");
    // Y el PIN de A no sirve en B (ni con la sucursal de B).
    const inB = await adminClient().rpc("clock_punch", {
      p_org: b.orgId, p_branch: b.branchId, p_pin_hash: await hashClockPin(a.orgId, "4851"),
      p_request_id: randomUUID(), p_photo_status: "none", p_photo_path: null,
    });
    expect(inB.data).toEqual({ status: "invalid_pin" });
  });

  it("foto taken con ruta mal formada o ruta sin taken: invalid", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "4861" });
    const requestId = randomUUID();
    const good = photoPathFor(br, requestId);
    const cases: { status: string; path: string | null }[] = [
      { status: "taken", path: null },
      { status: "taken", path: photoPathFor(br, randomUUID()) },
      { status: "taken", path: `${br.orgId}/${a.branchId}/${requestId}.webp` },
      { status: "taken", path: `${good}x` },
      { status: "taken", path: `../${good}` },
      { status: "taken", path: good.toUpperCase() },
      { status: "none", path: good },
      { status: "declined", path: good },
      { status: "failed", path: good },
      { status: "otro", path: null },
    ];
    for (const c of cases) {
      const res = await adminClient().rpc("clock_punch", {
        p_org: br.orgId, p_branch: br.branchId, p_pin_hash: await hashClockPin(br.orgId, "4861"),
        p_request_id: requestId, p_photo_status: c.status, p_photo_path: c.path,
      });
      expect(res.error?.message, JSON.stringify(c)).toBe("invalid");
    }
    for (const nulls of ["p_org", "p_branch", "p_pin_hash", "p_request_id", "p_photo_status"]) {
      const res = await adminClient().rpc("clock_punch", {
        p_org: br.orgId, p_branch: br.branchId, p_pin_hash: await hashClockPin(br.orgId, "4861"),
        p_request_id: randomUUID(), p_photo_status: "none", p_photo_path: null, [nulls]: null,
      });
      expect(res.error?.message, nulls).toBe("invalid");
    }
    expect(await entriesOf(ana)).toEqual([]);
    expect(await failuresOf(br.branchId)).toBe(0);
    for (const status of ["declined", "failed"] as const) {
      const r = await ok(await punch(br, "4861", randomUUID(), { status, path: null }));
      expect(r.photo_status).toBe(status);
      await setEntryOccurredAt(pg, r.entry_id, ago(10 * 60_000));
    }
  });

  it("clock_punch no es ejecutable por anon ni authenticated", async () => {
    await seedStaff(a, { name: "Ana", pin: "4871" });
    const args = {
      p_org: a.orgId, p_branch: a.branchId, p_pin_hash: await hashClockPin(a.orgId, "4871"),
      p_request_id: randomUUID(), p_photo_status: "none", p_photo_path: null,
    };
    for (const client of [anonClient(), a.client]) {
      const res = await client.rpc("clock_punch", args);
      expect(res.data).toBeNull();
      expect(res.error?.code).toBe("42501");
    }
    const { rows } = await pg.query("select count(*)::int as n from public.time_entries where request_id = $1", [
      args.p_request_id,
    ]);
    expect(rows[0].n).toBe(0);
  });
});

describe("time_entries es solo inserción", () => {
  it("update de occurred_at o kind en time_entries falla aun con service_role; poner photo_path a null sí; delete falla", async () => {
    const br = await freshBranch();
    await seedStaff(br, { name: "Ana", pin: "5871" });
    const requestId = randomUUID();
    const entry = await ok(await punch(br, "5871", requestId, { status: "taken", path: photoPathFor(br, requestId) }));
    const db = adminClient();
    const changes: Record<string, unknown>[] = [
      { occurred_at: "2001-01-01T00:00:00Z" },
      { kind: "out" },
      { staff_id: randomUUID() },
      { request_id: randomUUID() },
      { recorded_at: "2001-01-01T00:00:00Z" },
      { source: "correction" },
      { photo_status: "none" },
      { photo_path: `${br.orgId}/${br.branchId}/${randomUUID()}.webp` },
      // Quitar la ruta junto con otro cambio tampoco.
      { photo_path: null, kind: "out" },
      { photo_path: null, photo_status: "none" },
    ];
    for (const change of changes) {
      const res = await db.from("time_entries").update(change).eq("id", entry.entry_id);
      expect(res.error, JSON.stringify(change)).not.toBeNull();
    }
    const del = await db.from("time_entries").delete().eq("id", entry.entry_id);
    expect(del.error).not.toBeNull();

    const forget = await db.from("time_entries").update({ photo_path: null }).eq("id", entry.entry_id).select("photo_path, photo_status");
    expect(forget.error, forget.error?.message).toBeNull();
    expect(forget.data).toEqual([{ photo_path: null, photo_status: "taken" }]);
    // Ya sin ruta no se vuelve a poner ni se cambia el estado.
    const back = await db.from("time_entries").update({ photo_path: photoPathFor(br, requestId) }).eq("id", entry.entry_id);
    expect(back.error).not.toBeNull();
    const toFailed = await db.from("time_entries").update({ photo_status: "failed" }).eq("id", entry.entry_id);
    expect(toFailed.error).not.toBeNull();

    // Subida fallida: taken → failed a la vez que la ruta se quita.
    const r2 = randomUUID();
    await setEntryOccurredAt(pg, entry.entry_id, ago(5 * 60_000));
    const second = await ok(await punch(br, "5871", r2, { status: "taken", path: photoPathFor(br, r2) }));
    const failed = await db
      .from("time_entries")
      .update({ photo_path: null, photo_status: "failed" })
      .eq("id", second.entry_id)
      .select("photo_path, photo_status");
    expect(failed.error, failed.error?.message).toBeNull();
    expect(failed.data).toEqual([{ photo_path: null, photo_status: "failed" }]);
  });

  it("la tabla exige forma: checada pin sin corrección y void con original", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: "5881" });
    const base = {
      org_id: br.orgId, branch_id: br.branchId, staff_id: ana, occurred_at: new Date().toISOString(),
      photo_status: "none", source: "pin",
    };
    const bad: Record<string, unknown>[] = [
      { ...base, kind: "void", request_id: randomUUID() },
      { ...base, kind: "in", reason: "x", request_id: randomUUID() },
      { ...base, kind: "in", source: "correction", reason: "x", request_id: randomUUID() },
      { ...base, kind: "in", photo_status: "none", photo_path: `${br.orgId}/${br.branchId}/x.webp`, request_id: randomUUID() },
    ];
    for (const row of bad) {
      const res = await adminClient().from("time_entries").insert(row);
      expect(res.error, JSON.stringify(row)).not.toBeNull();
    }
  });
});
