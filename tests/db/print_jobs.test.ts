import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import {
  addOk as addOkRaw,
  freshOrder as freshOrderRaw,
  one,
  seedKitchenCatalog,
  type FreshOrder,
  type KitchenCatalog,
} from "./helpers/orders";

/**
 * Impresión por estaciones, Etapa 1 (0057): estación por omisión "Cocina" por sucursal, cola
 * `print_jobs` que llena un disparador al enviar (send_to_kitchen o el envío implícito de
 * pay_order) y que NUNCA hace fallar el envío ni el cobro, reclamo atómico con plazo y
 * reintentos, reimpresión idempotente, estado por ronda y administración de estaciones.
 */

const env = loadLocalEnv();
const db = () => adminClient();

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember;
let waiter: OrgMember;
let cook: OrgMember;
let manager: OrgMember;
let cat: KitchenCatalog;
const orgIds: string[] = [];
const userIds: string[] = [];

interface Job {
  id: string;
  org_id: string;
  branch_id: string;
  station_id: string;
  kind: string;
  order_id: string;
  round: number;
  reprint: boolean;
  request_id: string | null;
  status: string;
  attempts: number;
  claimed_by: string | null;
  claimed_until: string | null;
  last_error: string | null;
  created_by: string | null;
  printed_at: string | null;
}

interface Claimed {
  job_id: string;
  kind: string;
  order_id: string;
  round: number;
  reprint: boolean;
}

const fresh = () => freshOrderRaw(a);
const add = (o: FreshOrder, qty = 1) => addOkRaw(a.orgId, a.client, o, cat.bebida, qty, []);

async function send(o: FreshOrder, client: SupabaseClient = a.client) {
  const res = await client.rpc("send_to_kitchen", { p_org: a.orgId, p_order: o.orderId, p_expected_version: o.version });
  if (res.error) throw new Error(`send_to_kitchen: ${res.error.message}`);
  const data = res.data as { round: number; version: number };
  o.version = data.version;
  return data;
}

async function pay(o: FreshOrder) {
  const total = (
    await one(db().from("orders").select("total_cents").eq("id", o.orderId).single<{ total_cents: number }>(), "total")
  ).total_cents;
  const res = await a.client.rpc("pay_order", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_payments: [{ method: "cash", amount_cents: total, tip_cents: 0, received_cents: total, reference: null }],
    p_request_id: randomUUID(),
  });
  if (res.error) throw new Error(`pay_order: ${res.error.message}`);
  const data = res.data as { version: number; sent_round: number | null };
  o.version = data.version;
  return data;
}

const jobs = async (orderId: string): Promise<Job[]> =>
  (await pg.query<Job>("select * from public.print_jobs where order_id = $1 order by round, created_at, id", [orderId])).rows;

const stationOf = async (branch: string): Promise<string> =>
  (
    await pg.query<{ id: string }>(
      "select id from public.print_stations where branch_id = $1 and is_default",
      [branch],
    )
  ).rows[0].id;

const failures = async (orderId: string) =>
  (await pg.query<{ round: number; message: string }>("select round, message from public.print_failures where order_id = $1", [orderId]))
    .rows;

const setMode = async (mode: "printer" | "screen") => {
  const r = await a.client.rpc("set_kitchen_mode", { p_org: a.orgId, p_mode: mode });
  if (r.error) throw new Error(`set_kitchen_mode: ${r.error.message}`);
};

const claim = (client: SupabaseClient, branch: string, station: string, limit = 5, org = a.orgId) =>
  client.rpc("print_claim", { p_org: org, p_branch: branch, p_station: station, p_limit: limit, p_lease_seconds: 30 });

async function claimOk(client: SupabaseClient, branch: string, station: string, limit = 5): Promise<Claimed[]> {
  const r = await claim(client, branch, station, limit);
  if (r.error) throw new Error(`print_claim: ${r.error.message}`);
  return r.data as Claimed[];
}

/** Cuenta con `rounds` rondas enviadas (una línea cada una), en una sucursal nueva. */
async function sentOrder(rounds = 1): Promise<FreshOrder & { station: string }> {
  const o = await fresh();
  for (let i = 0; i < rounds; i++) {
    await add(o);
    await send(o);
  }
  return { ...o, station: await stationOf(o.branch) };
}

const expire = (jobId: string) =>
  pg.query("update public.print_jobs set claimed_until = now() - interval '1 second' where id = $1", [jobId]);

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Impresión A ${run}`);
  b = await createOrgWithOwner(`Impresión B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  cook = await createOrgMember(a.orgId, "cook");
  manager = await createOrgMember(a.orgId, "manager");
  userIds.push(a.userId, b.userId, cashier.userId, waiter.userId, cook.userId, manager.userId);
  cat = await seedKitchenCatalog(a.orgId);
}, 60_000);

afterAll(async () => {
  try {
    await cleanup(orgIds, userIds);
  } finally {
    await pg?.end();
  }
}, 60_000);

describe("estación por omisión", () => {
  it("toda sucursal (nueva o ya existente) tiene exactamente una estación por omisión 'Cocina' activa de impresora", async () => {
    const o = await fresh();
    const { rows } = await pg.query(
      "select name, kind, is_default, active, last_seen_at from public.print_stations where branch_id = $1",
      [o.branch],
    );
    expect(rows).toEqual([{ name: "Cocina", kind: "printer", is_default: true, active: true, last_seen_at: null }]);
    const missing = await pg.query<{ n: number }>(
      `select count(*)::int as n from public.branches b
        where (select count(*) from public.print_stations s where s.branch_id = b.id and s.is_default) <> 1`,
    );
    expect(missing.rows[0].n).toBe(0);
  });

  it("no puede haber dos estaciones por omisión en la misma sucursal", async () => {
    await expect(
      pg.query("insert into public.print_stations (org_id, branch_id, name, is_default) values ($1, $2, 'Otra', true)", [
        a.orgId,
        a.branchId,
      ]),
    ).rejects.toThrow();
  });
});

describe("disparador al enviar", () => {
  it("enviar una ronda con varias líneas crea UN trabajo pendiente para la estación por omisión; otra ronda, otro", async () => {
    const o = await fresh();
    await add(o, 1);
    await add(o, 2);
    await add(o, 3);
    const r1 = await send(o, waiter.client);
    expect(r1.round).toBe(1);
    const station = await stationOf(o.branch);
    let js = await jobs(o.orderId);
    expect(js).toHaveLength(1);
    expect(js[0]).toMatchObject({
      org_id: a.orgId,
      branch_id: o.branch,
      station_id: station,
      kind: "comanda",
      round: 1,
      reprint: false,
      request_id: null,
      status: "pending",
      attempts: 0,
      claimed_by: null,
      created_by: null,
    });
    await add(o);
    await send(o);
    js = await jobs(o.orderId);
    expect(js.map((j) => [j.round, j.reprint, j.status])).toEqual([
      [1, false, "pending"],
      [2, false, "pending"],
    ]);
  });

  it("el envío implícito de pay_order también crea el trabajo de su ronda", async () => {
    const o = await fresh();
    await add(o);
    await send(o);
    await add(o);
    const paid = await pay(o);
    expect(paid.sent_round).toBe(2);
    expect((await jobs(o.orderId)).map((j) => j.round)).toEqual([1, 2]);
  });

  it("con la pantalla de cocina activa la ronda va a kitchen_rounds y NO se crea trabajo", async () => {
    await setMode("screen");
    try {
      const o = await fresh();
      await add(o);
      await send(o);
      expect(await jobs(o.orderId)).toEqual([]);
      const kr = await pg.query("select round from public.kitchen_rounds where order_id = $1", [o.orderId]);
      expect(kr.rows).toEqual([{ round: 1 }]);
      expect(await failures(o.orderId)).toEqual([]);
    } finally {
      await setMode("printer");
    }
  });

  it("estación por omisión desactivada: el envío sigue y no se crea trabajo ni falla", async () => {
    const o = await fresh();
    const station = await stationOf(o.branch);
    const off = await a.client.rpc("print_station_save", {
      p_org: a.orgId, p_branch: o.branch, p_station: station, p_name: "Cocina", p_active: false,
    });
    expect(off.error).toBeNull();
    await add(o);
    await send(o);
    expect(await jobs(o.orderId)).toEqual([]);
    expect(await failures(o.orderId)).toEqual([]);
  });

  it("FALLO FORZADO (sucursal sin estación): el envío y el cobro salen bien y la falla queda en print_failures", async () => {
    const o = await fresh();
    await pg.query("delete from public.print_stations where branch_id = $1", [o.branch]);
    await add(o);
    const sent = await send(o);
    expect(sent.round).toBe(1);
    const items = await pg.query("select round, sent_at is not null as sent from public.order_items where order_id = $1", [o.orderId]);
    expect(items.rows).toEqual([{ round: 1, sent: true }]);
    await add(o);
    const paid = await pay(o);
    expect(paid.sent_round).toBe(2);
    const order = await pg.query("select status from public.orders where id = $1", [o.orderId]);
    expect(order.rows[0].status).toBe("closed");
    expect(await jobs(o.orderId)).toEqual([]);
    const f = await failures(o.orderId);
    expect(f.map((x) => x.round).sort()).toEqual([1, 2]);
    for (const x of f) expect(x.message.length).toBeGreaterThan(0);
  });
});

describe("reclamo atómico", () => {
  it("dos reclamos simultáneos (cajero y mesero) nunca se llevan el mismo trabajo", async () => {
    const o = await sentOrder(6);
    const [x, y] = await Promise.all([
      claimOk(cashier.client, o.branch, o.station, 5),
      claimOk(waiter.client, o.branch, o.station, 5),
    ]);
    const ids = [...x, ...y].map((j) => j.job_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(6);
    for (const j of [...x, ...y]) expect(j).toMatchObject({ kind: "comanda", order_id: o.orderId, reprint: false });
    const js = await jobs(o.orderId);
    expect(js.every((j) => j.status === "printing" && j.attempts === 1 && j.claimed_until !== null)).toBe(true);
    // Nada más que reclamar mientras el plazo no vence.
    expect(await claimOk(cashier.client, o.branch, o.station)).toEqual([]);
  });

  it("un trabajo bloqueado por otro reclamo en curso se SALTA sin esperar (for update skip locked)", async () => {
    const o = await sentOrder(2);
    const holder = new Client({ connectionString: env.dbUrl });
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: cashier.userId, role: "authenticated" }),
      ]);
      await holder.query("set local role authenticated");
      const first = await holder.query<{ r: Claimed[] }>("select public.print_claim($1, $2, $3, 1, 30) as r", [
        a.orgId,
        o.branch,
        o.station,
      ]);
      expect(first.rows[0].r).toHaveLength(1);
      const held = first.rows[0].r[0].job_id;

      const timeout = new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 5000));
      const other = await Promise.race([claimOk(waiter.client, o.branch, o.station, 5), timeout]);
      expect(other).not.toBe("timeout");
      const got = (other as Claimed[]).map((j) => j.job_id);
      expect(got).toHaveLength(1);
      expect(got).not.toContain(held);
      await holder.query("commit");
    } finally {
      await holder.query("rollback").catch(() => undefined);
      await holder.end();
    }
    const js = await jobs(o.orderId);
    expect(js.map((j) => [j.status, j.attempts])).toEqual([
      ["printing", 1],
      ["printing", 1],
    ]);
  });

  it("un reclamo vencido se vuelve a reclamar sumando intentos; vencido el 3.º, pasa a failed", async () => {
    const o = await sentOrder(1);
    const [j1] = await claimOk(cashier.client, o.branch, o.station);
    expect((await jobs(o.orderId))[0].attempts).toBe(1);
    await expire(j1.job_id);
    const again = await claimOk(waiter.client, o.branch, o.station);
    expect(again.map((j) => j.job_id)).toEqual([j1.job_id]);
    expect((await jobs(o.orderId))[0]).toMatchObject({ status: "printing", attempts: 2 });
    await expire(j1.job_id);
    expect((await claimOk(cashier.client, o.branch, o.station)).map((j) => j.job_id)).toEqual([j1.job_id]);
    expect((await jobs(o.orderId))[0]).toMatchObject({ status: "printing", attempts: 3 });
    await expire(j1.job_id);
    expect(await claimOk(cashier.client, o.branch, o.station)).toEqual([]);
    const [j] = await jobs(o.orderId);
    expect(j.status).toBe("failed");
    expect(j.attempts).toBe(3);
    expect(j.last_error).toBe("timeout");
  });

  it("valida límite y plazo (invalid) y solo reclama la estación pedida", async () => {
    const o = await sentOrder(1);
    for (const [limit, lease] of [
      [0, 30],
      [21, 30],
      [5, 4],
      [5, 301],
    ]) {
      const r = await a.client.rpc("print_claim", {
        p_org: a.orgId, p_branch: o.branch, p_station: o.station, p_limit: limit, p_lease_seconds: lease,
      });
      expect(r.error?.message, `${limit}/${lease}`).toBe("invalid");
    }
    const other = await sentOrder(1);
    // Estación de otra sucursal pasada con esta sucursal: not_found.
    const r = await claim(a.client, o.branch, other.station);
    expect(r.error?.message).toBe("not_found");
    expect((await jobs(other.orderId))[0].status).toBe("pending");
  });
});

describe("done, failed y retry", () => {
  it("print_done: printing → printed (idempotente); desde pending, conflict", async () => {
    const o = await sentOrder(2);
    const [j] = await claimOk(cashier.client, o.branch, o.station, 1);
    const d = await cashier.client.rpc("print_done", { p_org: a.orgId, p_job: j.job_id });
    expect(d.error).toBeNull();
    expect(d.data).toEqual({ job_id: j.job_id, status: "printed" });
    const again = await cashier.client.rpc("print_done", { p_org: a.orgId, p_job: j.job_id });
    expect(again.data).toEqual({ job_id: j.job_id, status: "printed" });
    const js = await jobs(o.orderId);
    const done = js.find((x) => x.id === j.job_id)!;
    expect(done.status).toBe("printed");
    expect(done.printed_at).not.toBeNull();
    const pending = js.find((x) => x.id !== j.job_id)!;
    const c = await cashier.client.rpc("print_done", { p_org: a.orgId, p_job: pending.id });
    expect(c.error?.message).toBe("conflict");
    const nf = await cashier.client.rpc("print_done", { p_org: a.orgId, p_job: randomUUID() });
    expect(nf.error?.message).toBe("not_found");
  });

  it("print_failed guarda un error acotado (sin control, ≤ 200) y print_retry lo regresa a pending con 0 intentos", async () => {
    const o = await sentOrder(1);
    const [j] = await claimOk(cashier.client, o.branch, o.station, 1);
    const f = await cashier.client.rpc("print_failed", {
      p_org: a.orgId, p_job: j.job_id, p_error: `sin papel\n\tbandeja\u0007 ${"x".repeat(400)}`,
    });
    expect(f.error).toBeNull();
    expect(f.data).toEqual({ job_id: j.job_id, status: "failed" });
    let [row] = await jobs(o.orderId);
    expect(row.status).toBe("failed");
    expect(row.last_error!.length).toBeLessThanOrEqual(200);
    expect(row.last_error).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(row.last_error!.startsWith("sin papel")).toBe(true);

    const r = await waiter.client.rpc("print_retry", { p_org: a.orgId, p_job: j.job_id });
    expect(r.error).toBeNull();
    expect(r.data).toEqual({ job_id: j.job_id, status: "pending" });
    [row] = await jobs(o.orderId);
    expect(row).toMatchObject({ status: "pending", attempts: 0, last_error: null, claimed_by: null, claimed_until: null });
    // pending → pending también vale.
    expect((await waiter.client.rpc("print_retry", { p_org: a.orgId, p_job: j.job_id })).error).toBeNull();
    // printing y printed: conflict.
    await claimOk(cashier.client, o.branch, o.station, 1);
    expect((await waiter.client.rpc("print_retry", { p_org: a.orgId, p_job: j.job_id })).error?.message).toBe("conflict");
    await cashier.client.rpc("print_done", { p_org: a.orgId, p_job: j.job_id });
    expect((await waiter.client.rpc("print_retry", { p_org: a.orgId, p_job: j.job_id })).error?.message).toBe("conflict");
    // Un error vacío queda como "error".
    const o2 = await sentOrder(1);
    const [j2] = await claimOk(cashier.client, o2.branch, o2.station, 1);
    await cashier.client.rpc("print_failed", { p_org: a.orgId, p_job: j2.job_id, p_error: "  \n " });
    expect((await jobs(o2.orderId))[0].last_error).toBe("error");
  });
});

describe("reimpresión", () => {
  it("print_reprint_round es idempotente por request_id y no choca con el trabajo original", async () => {
    const o = await sentOrder(1);
    const rid = randomUUID();
    const r1 = await waiter.client.rpc("print_reprint_round", { p_org: a.orgId, p_order: o.orderId, p_round: 1, p_request_id: rid });
    expect(r1.error).toBeNull();
    const out = r1.data as { job_id: string; order_id: string; round: number; reprint: boolean; status: string };
    expect(out).toMatchObject({ order_id: o.orderId, round: 1, reprint: true, status: "pending" });
    const r2 = await waiter.client.rpc("print_reprint_round", { p_org: a.orgId, p_order: o.orderId, p_round: 1, p_request_id: rid });
    expect(r2.data).toEqual(r1.data);
    const r3 = await cashier.client.rpc("print_reprint_round", {
      p_org: a.orgId, p_order: o.orderId, p_round: 1, p_request_id: randomUUID(),
    });
    expect(r3.error).toBeNull();
    const js = await jobs(o.orderId);
    expect(js.map((j) => j.reprint)).toEqual([false, true, true]);
    const rep = js.find((j) => j.id === out.job_id)!;
    expect(rep.request_id).toBe(rid);
    expect(rep.created_by).toBe(waiter.membershipId);
    // Mismo request_id con otra ronda: conflict. Ronda no enviada: not_found. Sin id: invalid.
    await add(o);
    await send(o);
    const c = await waiter.client.rpc("print_reprint_round", { p_org: a.orgId, p_order: o.orderId, p_round: 2, p_request_id: rid });
    expect(c.error?.message).toBe("conflict");
    const nf = await waiter.client.rpc("print_reprint_round", {
      p_org: a.orgId, p_order: o.orderId, p_round: 9, p_request_id: randomUUID(),
    });
    expect(nf.error?.message).toBe("not_found");
    const inv = await waiter.client.rpc("print_reprint_round", { p_org: a.orgId, p_order: o.orderId, p_round: 1, p_request_id: null });
    expect(inv.error?.message).toBe("invalid");
    // Los reimpresos se reclaman como cualquier trabajo, marcados.
    const claimed = await claimOk(cashier.client, o.branch, o.station, 10);
    expect(claimed.filter((j) => j.reprint)).toHaveLength(2);
  });

  it("dos reimpresiones simultáneas con el mismo request_id crean un solo trabajo", async () => {
    const o = await sentOrder(1);
    const rid = randomUUID();
    const args = { p_org: a.orgId, p_order: o.orderId, p_round: 1, p_request_id: rid };
    const [x, y] = await Promise.all([
      waiter.client.rpc("print_reprint_round", args),
      waiter.client.rpc("print_reprint_round", args),
    ]);
    expect(x.error).toBeNull();
    expect(y.error).toBeNull();
    expect((x.data as { job_id: string }).job_id).toBe((y.data as { job_id: string }).job_id);
    expect((await jobs(o.orderId)).filter((j) => j.reprint)).toHaveLength(1);
  });
});

describe("estado por ronda y en línea", () => {
  it("print_order_status: estado del último trabajo de cada ronda, estación y en línea según los últimos 45 s", async () => {
    const o = await sentOrder(2);
    const st = async (client: SupabaseClient = waiter.client) => {
      const r = await client.rpc("print_order_status", { p_org: a.orgId, p_order: o.orderId });
      if (r.error) throw new Error(r.error.message);
      return r.data as { round: number; job_id: string; status: string; reprint: boolean; station_name: string; online: boolean }[];
    };
    let s = await st();
    expect(s.map((x) => [x.round, x.status, x.station_name, x.online, x.reprint])).toEqual([
      [1, "pending", "Cocina", false, false],
      [2, "pending", "Cocina", false, false],
    ]);
    const hb = await cashier.client.rpc("print_station_heartbeat", { p_org: a.orgId, p_branch: o.branch, p_station: o.station });
    expect(hb.error).toBeNull();
    expect(hb.data).toMatchObject({ station_id: o.station, name: "Cocina", kind: "printer", active: true });
    s = await st(cashier.client);
    expect(s.every((x) => x.online)).toBe(true);
    await pg.query("update public.print_stations set last_seen_at = now() - interval '46 seconds' where id = $1", [o.station]);
    expect((await st()).every((x) => !x.online)).toBe(true);
    await pg.query("update public.print_stations set last_seen_at = now() - interval '40 seconds' where id = $1", [o.station]);
    expect((await st()).every((x) => x.online)).toBe(true);
    // Una reimpresión de la ronda 1 pasa a ser lo que se muestra de esa ronda.
    const [c1] = await claimOk(cashier.client, o.branch, o.station, 1);
    await cashier.client.rpc("print_done", { p_org: a.orgId, p_job: c1.job_id });
    expect((await st())[0]).toMatchObject({ round: 1, status: "printed", job_id: c1.job_id });
    const rep = await waiter.client.rpc("print_reprint_round", {
      p_org: a.orgId, p_order: o.orderId, p_round: 1, p_request_id: randomUUID(),
    });
    expect((await st())[0]).toMatchObject({
      round: 1, status: "pending", reprint: true, job_id: (rep.data as { job_id: string }).job_id,
    });
    // Cuenta sin trabajos: arreglo vacío; cuenta inexistente: not_found.
    const empty = await fresh();
    expect((await waiter.client.rpc("print_order_status", { p_org: a.orgId, p_order: empty.orderId })).data).toEqual([]);
    const nf = await waiter.client.rpc("print_order_status", { p_org: a.orgId, p_order: randomUUID() });
    expect(nf.error?.message).toBe("not_found");
  });

  it("heartbeat de una estación de otra sucursal: not_found", async () => {
    const o = await sentOrder(1);
    const other = await fresh();
    const r = await cashier.client.rpc("print_station_heartbeat", { p_org: a.orgId, p_branch: other.branch, p_station: o.station });
    expect(r.error?.message).toBe("not_found");
  });
});

describe("permisos", () => {
  it("el cocinero no reclama, no reimprime, no ve estado ni late (forbidden)", async () => {
    const o = await sentOrder(1);
    const calls: [string, Record<string, unknown>][] = [
      ["print_claim", { p_org: a.orgId, p_branch: o.branch, p_station: o.station, p_limit: 5, p_lease_seconds: 30 }],
      ["print_station_heartbeat", { p_org: a.orgId, p_branch: o.branch, p_station: o.station }],
      ["print_reprint_round", { p_org: a.orgId, p_order: o.orderId, p_round: 1, p_request_id: randomUUID() }],
      ["print_order_status", { p_org: a.orgId, p_order: o.orderId }],
      ["print_done", { p_org: a.orgId, p_job: randomUUID() }],
      ["print_failed", { p_org: a.orgId, p_job: randomUUID(), p_error: "x" }],
      ["print_retry", { p_org: a.orgId, p_job: randomUUID() }],
    ];
    for (const [fn, args] of calls) {
      const r = await cook.client.rpc(fn, args);
      expect(r.error?.message, fn).toBe("forbidden");
      expect(r.error?.code, fn).toBe("42501");
    }
    expect((await jobs(o.orderId))[0]).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("otro negocio: forbidden con su propio p_org ajeno, y not_found/vacío con el suyo", async () => {
    const o = await sentOrder(1);
    const r = await claim(b.client, o.branch, o.station, 5, a.orgId);
    expect(r.error?.message).toBe("forbidden");
    // Con su negocio y la sucursal ajena: la sucursal no es de su negocio.
    const r2 = await claim(b.client, o.branch, o.station, 5, b.orgId);
    expect(r2.error?.message).toBe("forbidden");
    // Con su sucursal y la estación ajena: not_found.
    const bStation = await stationOf(b.branchId);
    const r3 = await claim(b.client, b.branchId, o.station, 5, b.orgId);
    expect(r3.error?.message).toBe("not_found");
    // Su propia estación no ve los trabajos de A.
    expect((await claim(b.client, b.branchId, bStation, 5, b.orgId)).data).toEqual([]);
    const [j] = await jobs(o.orderId);
    for (const fn of ["print_done", "print_retry"]) {
      const x = await b.client.rpc(fn, { p_org: b.orgId, p_job: j.id });
      expect(x.error?.message, fn).toBe("not_found");
    }
    const rep = await b.client.rpc("print_reprint_round", { p_org: b.orgId, p_order: o.orderId, p_round: 1, p_request_id: randomUUID() });
    expect(rep.error?.message).toBe("not_found");
    const st = await b.client.rpc("print_order_status", { p_org: b.orgId, p_order: o.orderId });
    expect(st.error?.message).toBe("not_found");
    expect((await jobs(o.orderId))[0]).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("print_station_save: solo settings.manage (dueño); valida nombre, crea y renombra", async () => {
    const o = await fresh();
    const station = await stationOf(o.branch);
    const args = { p_org: a.orgId, p_branch: o.branch, p_station: station, p_name: "Cocina caliente", p_active: true };
    for (const m of [manager, cashier, waiter, cook]) {
      const r = await m.client.rpc("print_station_save", args);
      expect(r.error?.message).toBe("forbidden");
    }
    const ok = await a.client.rpc("print_station_save", args);
    expect(ok.error).toBeNull();
    expect(ok.data).toEqual({ station_id: station, name: "Cocina caliente", kind: "printer", active: true, is_default: true });
    const created = await a.client.rpc("print_station_save", { ...args, p_station: null, p_name: "Barra" });
    expect(created.error).toBeNull();
    expect(created.data).toMatchObject({ name: "Barra", kind: "printer", active: true, is_default: false });
    const dup = await a.client.rpc("print_station_save", { ...args, p_station: null, p_name: "barra" });
    expect(dup.error?.message).toBe("conflict");
    for (const name of ["", "   ", "a\tb", "x".repeat(41), null]) {
      const r = await a.client.rpc("print_station_save", { ...args, p_name: name });
      expect(r.error?.message, String(name)).toBe("invalid");
    }
    const other = await fresh();
    const nf = await a.client.rpc("print_station_save", { ...args, p_branch: other.branch });
    expect(nf.error?.message).toBe("not_found");
  });
});

describe("RLS: lectura por permiso, sin escritura directa", () => {
  it("mesero y cajero leen trabajos y estaciones de su negocio; el cocinero y otro negocio no; las fallas solo settings.manage", async () => {
    const o = await sentOrder(1);
    for (const m of [waiter, cashier]) {
      const j = await m.client.from("print_jobs").select("id").eq("order_id", o.orderId);
      expect(j.data, "jobs").toHaveLength(1);
      const s = await m.client.from("print_stations").select("id").eq("id", o.station);
      expect(s.data, "stations").toHaveLength(1);
    }
    for (const c of [cook.client, b.client]) {
      expect((await c.from("print_jobs").select("id").eq("order_id", o.orderId)).data).toEqual([]);
      expect((await c.from("print_stations").select("id").eq("id", o.station)).data).toEqual([]);
    }
    await pg.query("insert into public.print_failures (org_id, order_id, round, message) values ($1, $2, 1, 'prueba')", [
      a.orgId,
      o.orderId,
    ]);
    expect((await a.client.from("print_failures").select("round").eq("order_id", o.orderId)).data).toEqual([{ round: 1 }]);
    for (const c of [waiter.client, cashier.client, manager.client, b.client]) {
      expect((await c.from("print_failures").select("round").eq("order_id", o.orderId)).data).toEqual([]);
    }
  });

  it("ni el dueño escribe directo en las tablas (42501)", async () => {
    const o = await sentOrder(1);
    const [j] = await jobs(o.orderId);
    const ins = await a.client.from("print_jobs").insert({
      org_id: a.orgId, branch_id: o.branch, station_id: o.station, order_id: o.orderId, round: 1, reprint: true, request_id: randomUUID(),
    });
    expect(ins.error?.code).toBe("42501");
    const up = await a.client.from("print_jobs").update({ status: "printed" }).eq("id", j.id);
    expect(up.error?.code).toBe("42501");
    const del = await a.client.from("print_jobs").delete().eq("id", j.id);
    expect(del.error?.code).toBe("42501");
    const st = await a.client.from("print_stations").update({ name: "X" }).eq("id", o.station);
    expect(st.error?.code).toBe("42501");
    const sti = await a.client.from("print_stations").insert({ org_id: a.orgId, branch_id: o.branch, name: "Y" });
    expect(sti.error?.code).toBe("42501");
    const fi = await a.client.from("print_failures").insert({ org_id: a.orgId, order_id: o.orderId, round: 1, message: "x" });
    expect(fi.error?.code).toBe("42501");
    expect((await jobs(o.orderId))[0]).toMatchObject({ status: "pending" });
  });

  it("la guardia impide mover un trabajo a otra sucursal o cuenta (también al servidor)", async () => {
    const o = await sentOrder(1);
    const other = await sentOrder(1);
    const [j] = await jobs(o.orderId);
    await expect(pg.query("update public.print_jobs set order_id = $2 where id = $1", [j.id, other.orderId])).rejects.toThrow(
      /conflict/,
    );
    await expect(
      pg.query(
        `insert into public.print_jobs (org_id, branch_id, station_id, order_id, round, reprint, request_id)
         values ($1, $2, $3, $4, 1, true, $5)`,
        [a.orgId, other.branch, other.station, o.orderId, randomUUID()],
      ),
    ).rejects.toThrow(/invalid/);
  });
});
