import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, cleanup, createOrgMember, createOrgWithOwner, type OrgMember, type OrgWithOwner } from "./helpers";
import { addOk, freshOrder, seedKitchenCatalog, type FreshOrder, type KitchenCatalog } from "./helpers/orders";
import {
  claimJobs,
  heartbeat,
  listStations,
  markDone,
  markFailed,
  orderPrintStatus,
  reprintRound,
  retryJob,
  type PrintCtx,
} from "@/lib/print/stations-service";

/**
 * Impresión por estaciones, Etapa 1: el servicio contra la base real (0057). Lo que la base falsa
 * de `tests/lib/print-stations-service.test.ts` no puede probar: forma real del jsonb, límites de
 * las RPC, permisos por rol (RPC y RLS) y concurrencia del reclamo.
 */

const admin = adminClient();
let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember;
let waiter: OrgMember;
let cook: OrgMember;
let cat: KitchenCatalog;
const users: string[] = [];

const ctxOf = (db: SupabaseClient, org: string, branch: string): PrintCtx => ({ db, orgId: org, branchId: branch });
const req = () => randomUUID();

type Sent = FreshOrder & { station: string };

/** Cuenta nueva con `rounds` rondas enviadas por send_to_kitchen (el disparador crea los trabajos). */
async function sent(rounds = 1): Promise<Sent> {
  const o = await freshOrder(a);
  for (let i = 0; i < rounds; i++) {
    await addOk(a.orgId, a.client, o, cat.bebida, 1, []);
    const r = await a.client.rpc("send_to_kitchen", { p_org: a.orgId, p_order: o.orderId, p_expected_version: o.version });
    if (r.error) throw new Error(`send_to_kitchen: ${r.error.message}`);
    o.version = (r.data as { version: number }).version;
  }
  const s = await admin.from("print_stations").select("id").eq("branch_id", o.branch).eq("is_default", true).single<{ id: string }>();
  if (!s.data) throw new Error("sin estación por omisión");
  return { ...o, station: s.data.id };
}

async function jobRows(orderId: string) {
  const r = await admin
    .from("print_jobs")
    .select("id, round, status, attempts, last_error, reprint, request_id")
    .eq("order_id", orderId)
    .order("round")
    .order("created_at");
  if (r.error) throw new Error(r.error.message);
  return r.data as { id: string; round: number; status: string; attempts: number; last_error: string | null; reprint: boolean; request_id: string | null }[];
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Impresión svc A ${run}`);
  b = await createOrgWithOwner(`Impresión svc B ${run}`);
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  cook = await createOrgMember(a.orgId, "cook");
  users.push(a.userId, b.userId, cashier.userId, waiter.userId, cook.userId);
  cat = await seedKitchenCatalog(a.orgId);
}, 120_000);

afterAll(async () => {
  await cleanup([a.orgId, b.orgId], users);
}, 60_000);

describe("heartbeat", () => {
  it("dueño, cajero y mesero marcan el latido; la estación pasa a en línea; no se actualiza en el reclamo", async () => {
    const o = await sent();
    const before = await admin.from("print_stations").select("last_seen_at").eq("id", o.station).single<{ last_seen_at: string | null }>();
    expect(before.data?.last_seen_at).toBeNull();

    // el reclamo no toca last_seen_at
    expect((await claimJobs(ctxOf(a.client, a.orgId, o.branch), o.station)).ok).toBe(true);
    const mid = await admin.from("print_stations").select("last_seen_at").eq("id", o.station).single<{ last_seen_at: string | null }>();
    expect(mid.data?.last_seen_at).toBeNull();

    for (const c of [a.client, cashier.client, waiter.client]) {
      expect(await heartbeat(ctxOf(c, a.orgId, o.branch), o.station)).toEqual({ ok: true, data: null });
    }
    const after = await admin.from("print_stations").select("last_seen_at").eq("id", o.station).single<{ last_seen_at: string | null }>();
    expect(after.data?.last_seen_at).not.toBeNull();
    const st = await orderPrintStatus(ctxOf(a.client, a.orgId, o.branch), o.orderId);
    expect(st.ok && st.data[0].online).toBe(true);
  });

  it("cocinero: forbidden; otro negocio: forbidden; estación ajena o inexistente: not_found; ids malos: invalid", async () => {
    const o = await sent();
    expect(await heartbeat(ctxOf(cook.client, a.orgId, o.branch), o.station)).toEqual({ ok: false, error: "forbidden" });
    expect(await heartbeat(ctxOf(b.client, a.orgId, o.branch), o.station)).toEqual({ ok: false, error: "forbidden" });
    expect(await heartbeat(ctxOf(a.client, a.orgId, o.branch), randomUUID())).toEqual({ ok: false, error: "not_found" });
    // estación de otra sucursal con la sucursal indicada
    const other = await sent();
    expect(await heartbeat(ctxOf(a.client, a.orgId, o.branch), other.station)).toEqual({ ok: false, error: "not_found" });
    expect(await heartbeat(ctxOf(a.client, a.orgId, "x"), o.station)).toEqual({ ok: false, error: "invalid" });
    expect(await heartbeat(ctxOf(a.client, a.orgId, o.branch), "x")).toEqual({ ok: false, error: "invalid" });
  });
});

describe("claimJobs", () => {
  it("el envío real crea el trabajo y el reclamo lo devuelve traducido (printing, intento 1); el segundo reclamo no lo repite", async () => {
    const o = await sent();
    const ctx = ctxOf(cashier.client, a.orgId, o.branch);
    const r = await claimJobs(ctx, o.station);
    const id = (await jobRows(o.orderId))[0].id;
    expect(r).toEqual({ ok: true, data: [{ jobId: id, kind: "comanda", orderId: o.orderId, round: 1, reprint: false }] });
    expect((await jobRows(o.orderId))[0]).toMatchObject({ status: "printing", attempts: 1 });
    expect(await claimJobs(ctx, o.station)).toEqual({ ok: true, data: [] });
  });

  it("limit 50 se recorta a 20 (no falla); 0, 51 y fraccionarios son invalid; cocinero forbidden", async () => {
    const o = await sent();
    const ctx = ctxOf(a.client, a.orgId, o.branch);
    expect(await claimJobs(ctx, o.station, 50)).toMatchObject({ ok: true });
    expect(await claimJobs(ctx, o.station, 20)).toMatchObject({ ok: true });
    expect(await claimJobs(ctx, o.station, 0)).toEqual({ ok: false, error: "invalid" });
    expect(await claimJobs(ctx, o.station, 51)).toEqual({ ok: false, error: "invalid" });
    expect(await claimJobs(ctx, o.station, 2.5)).toEqual({ ok: false, error: "invalid" });
    expect(await claimJobs(ctxOf(cook.client, a.orgId, o.branch), o.station)).toEqual({ ok: false, error: "forbidden" });
    expect(await claimJobs(ctxOf(a.client, a.orgId, o.branch), randomUUID())).toEqual({ ok: false, error: "not_found" });
  });

  it("limit respeta el tope y el orden por creación", async () => {
    const o = await sent(3);
    const ctx = ctxOf(a.client, a.orgId, o.branch);
    const first = await claimJobs(ctx, o.station, 2);
    expect(first.ok && first.data.map((j) => j.round)).toEqual([1, 2]);
    const rest = await claimJobs(ctx, o.station, 5);
    expect(rest.ok && rest.data.map((j) => j.round)).toEqual([3]);
  });

  it("reclamos concurrentes de la misma estación no duplican trabajos", async () => {
    const o = await sent(6);
    const clients = [a.client, cashier.client, waiter.client, a.client, cashier.client, waiter.client];
    const results = await Promise.all(clients.map((c) => claimJobs(ctxOf(c, a.orgId, o.branch), o.station, 2)));
    const ids: string[] = [];
    for (const r of results) {
      expect(r.ok).toBe(true);
      if (r.ok) ids.push(...r.data.map((j) => j.jobId));
    }
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    expect((await jobRows(o.orderId)).every((j) => j.status === "printing" && j.attempts === 1)).toBe(true);
  });

  it("estación inactiva: lista vacía", async () => {
    const o = await sent();
    const save = await a.client.rpc("print_station_save", { p_org: a.orgId, p_branch: o.branch, p_station: o.station, p_name: "Cocina", p_active: false });
    expect(save.error).toBeNull();
    expect(await claimJobs(ctxOf(a.client, a.orgId, o.branch), o.station)).toEqual({ ok: true, data: [] });
  });
});

describe("markDone / markFailed / retryJob", () => {
  it("done: printing -> printed e idempotente; estado inexistente not_found; pending es conflict", async () => {
    const o = await sent();
    const ctx = ctxOf(waiter.client, a.orgId, o.branch);
    const id = (await jobRows(o.orderId))[0].id;
    expect(await markDone(ctx, id)).toEqual({ ok: false, error: "conflict" }); // aún pending
    await claimJobs(ctx, o.station);
    expect(await markDone(ctx, id)).toEqual({ ok: true, data: null });
    expect(await markDone(ctx, id)).toEqual({ ok: true, data: null });
    expect((await jobRows(o.orderId))[0].status).toBe("printed");
    expect(await markDone(ctx, randomUUID())).toEqual({ ok: false, error: "not_found" });
    expect(await markDone(ctx, "x")).toEqual({ ok: false, error: "invalid" });
    expect(await markDone(ctxOf(cook.client, a.orgId, o.branch), id)).toEqual({ ok: false, error: "forbidden" });
    expect(await markDone(ctxOf(b.client, a.orgId, o.branch), id)).toEqual({ ok: false, error: "forbidden" });
  });

  it("failed: guarda el error recortado a 200 y sin controles; vacío queda 'error'; luego retry lo deja pending sin error", async () => {
    const o = await sent();
    const ctx = ctxOf(a.client, a.orgId, o.branch);
    const id = (await jobRows(o.orderId))[0].id;
    await claimJobs(ctx, o.station);
    const raw = `  papel\u0000 agotado\n${"x".repeat(400)}`;
    expect(await markFailed(ctx, id, raw)).toEqual({ ok: true, data: null });
    let row = (await jobRows(o.orderId))[0];
    expect(row.status).toBe("failed");
    expect(row.last_error).toMatch(/^papel agotado x+$/);
    expect(row.last_error?.length).toBe(200);
    expect(await markFailed(ctx, id, "   ")).toEqual({ ok: true, data: null });
    expect((await jobRows(o.orderId))[0].last_error).toBe("error");

    expect(await retryJob(ctx, id)).toEqual({ ok: true, data: null });
    row = (await jobRows(o.orderId))[0];
    expect(row).toMatchObject({ status: "pending", attempts: 0, last_error: null });
    expect(await retryJob(ctx, id)).toEqual({ ok: true, data: null }); // pending: idempotente
    // y vuelve a poder reclamarse
    const again = await claimJobs(ctx, o.station);
    expect(again.ok && again.data.map((j) => j.jobId)).toEqual([id]);
  });

  it("failed sobre pending/printed es conflict; retry sobre printed es conflict; ids ajenos not_found", async () => {
    const o = await sent();
    const ctx = ctxOf(a.client, a.orgId, o.branch);
    const id = (await jobRows(o.orderId))[0].id;
    expect(await markFailed(ctx, id, "x")).toEqual({ ok: false, error: "conflict" });
    await claimJobs(ctx, o.station);
    await markDone(ctx, id);
    expect(await markFailed(ctx, id, "x")).toEqual({ ok: false, error: "conflict" });
    expect(await retryJob(ctx, id)).toEqual({ ok: false, error: "conflict" });
    expect(await retryJob(ctx, randomUUID())).toEqual({ ok: false, error: "not_found" });
    expect(await markFailed(ctx, randomUUID(), "x")).toEqual({ ok: false, error: "not_found" });
    expect(await retryJob(ctx, "x")).toEqual({ ok: false, error: "invalid" });
    expect(await markFailed(ctx, "x", "x")).toEqual({ ok: false, error: "invalid" });
  });

  it("otro negocio no ve ni toca los trabajos (not_found con su propio negocio)", async () => {
    const o = await sent();
    const id = (await jobRows(o.orderId))[0].id;
    const ctxB = ctxOf(b.client, b.orgId, b.branchId);
    expect(await markDone(ctxB, id)).toEqual({ ok: false, error: "not_found" });
    expect(await retryJob(ctxB, id)).toEqual({ ok: false, error: "not_found" });
    expect(await markFailed(ctxB, id, "x")).toEqual({ ok: false, error: "not_found" });
    expect(await claimJobs(ctxB, o.station)).toEqual({ ok: false, error: "not_found" });
  });
});

describe("reprintRound", () => {
  it("crea un trabajo de reimpresión; el mismo requestId no crea otro; otra ronda con el mismo id es conflict", async () => {
    const o = await sent(2);
    const ctx = ctxOf(a.client, a.orgId, o.branch);
    const rid = req();
    expect(await reprintRound(ctx, o.orderId, 1, rid)).toEqual({ ok: true, data: null });
    expect(await reprintRound(ctx, o.orderId, 1, rid)).toEqual({ ok: true, data: null });
    const rows = await jobRows(o.orderId);
    expect(rows.filter((j) => j.reprint)).toHaveLength(1);
    expect(rows).toHaveLength(3);
    expect(await reprintRound(ctx, o.orderId, 2, rid)).toEqual({ ok: false, error: "conflict" });
    // otro requestId crea otro trabajo
    expect(await reprintRound(ctx, o.orderId, 1, req())).toEqual({ ok: true, data: null });
    expect((await jobRows(o.orderId)).filter((j) => j.reprint)).toHaveLength(2);
  });

  it("ronda inexistente / cuenta ajena: not_found; cocinero forbidden; entradas malas invalid", async () => {
    const o = await sent();
    const ctx = ctxOf(a.client, a.orgId, o.branch);
    expect(await reprintRound(ctx, o.orderId, 9, req())).toEqual({ ok: false, error: "not_found" });
    expect(await reprintRound(ctx, randomUUID(), 1, req())).toEqual({ ok: false, error: "not_found" });
    expect(await reprintRound(ctxOf(b.client, b.orgId, b.branchId), o.orderId, 1, req())).toEqual({ ok: false, error: "not_found" });
    expect(await reprintRound(ctxOf(cook.client, a.orgId, o.branch), o.orderId, 1, req())).toEqual({ ok: false, error: "forbidden" });
    expect(await reprintRound(ctx, "x", 1, req())).toEqual({ ok: false, error: "invalid" });
    expect(await reprintRound(ctx, o.orderId, 0, req())).toEqual({ ok: false, error: "invalid" });
    expect(await reprintRound(ctx, o.orderId, 1, "x")).toEqual({ ok: false, error: "invalid" });
  });
});

describe("orderPrintStatus", () => {
  it("una fila por ronda con job_id, reprint, estación y en línea; la reimpresión es el trabajo más reciente", async () => {
    const o = await sent(2);
    const ctx = ctxOf(waiter.client, a.orgId, o.branch);
    const base = await jobRows(o.orderId);
    let st = await orderPrintStatus(ctx, o.orderId);
    expect(st).toEqual({
      ok: true,
      data: [
        { round: 1, jobId: base[0].id, reprint: false, state: "pending", stationName: "Cocina", online: false },
        { round: 2, jobId: base[1].id, reprint: false, state: "pending", stationName: "Cocina", online: false },
      ],
    });

    await heartbeat(ctx, o.station);
    expect(await reprintRound(ctxOf(a.client, a.orgId, o.branch), o.orderId, 1, req())).toEqual({ ok: true, data: null });
    st = await orderPrintStatus(ctx, o.orderId);
    expect(st.ok).toBe(true);
    if (!st.ok) return;
    expect(st.data).toHaveLength(2);
    expect(st.data[0]).toMatchObject({ round: 1, reprint: true, state: "pending", online: true });
    expect(st.data[0].jobId).not.toBe(base[0].id);
    expect(st.data[1]).toMatchObject({ round: 2, jobId: base[1].id, reprint: false });
  });

  it("cuenta sin envíos: lista vacía; cuenta ajena not_found; cocinero forbidden; id malo invalid", async () => {
    const o = await freshOrder(a);
    expect(await orderPrintStatus(ctxOf(a.client, a.orgId, o.branch), o.orderId)).toEqual({ ok: true, data: [] });
    expect(await orderPrintStatus(ctxOf(b.client, b.orgId, b.branchId), o.orderId)).toEqual({ ok: false, error: "not_found" });
    expect(await orderPrintStatus(ctxOf(cook.client, a.orgId, o.branch), o.orderId)).toEqual({ ok: false, error: "forbidden" });
    expect(await orderPrintStatus(ctxOf(a.client, a.orgId, o.branch), "x")).toEqual({ ok: false, error: "invalid" });
  });
});

describe("listStations (RLS)", () => {
  it("dueño, cajero y mesero ven las estaciones de su sucursal; cocinero y otro negocio, ninguna", async () => {
    const o = await sent();
    const want = [{ id: o.station, name: "Cocina", kind: "printer", active: true, isDefault: true, lastSeenAt: null }];
    for (const c of [a.client, cashier.client, waiter.client]) {
      expect(await listStations(ctxOf(c, a.orgId, o.branch))).toEqual({ ok: true, data: want });
    }
    expect(await listStations(ctxOf(cook.client, a.orgId, o.branch))).toEqual({ ok: true, data: [] });
    expect(await listStations(ctxOf(b.client, a.orgId, o.branch))).toEqual({ ok: true, data: [] });
    expect(await listStations(ctxOf(a.client, a.orgId, "x"))).toEqual({ ok: false, error: "invalid" });
  });

  it("refleja el latido y las estaciones guardadas, ordenadas por nombre", async () => {
    const o = await sent();
    await heartbeat(ctxOf(a.client, a.orgId, o.branch), o.station);
    const save = await a.client.rpc("print_station_save", { p_org: a.orgId, p_branch: o.branch, p_station: null, p_name: "Barra", p_active: true });
    expect(save.error).toBeNull();
    const r = await listStations(ctxOf(a.client, a.orgId, o.branch));
    expect(r.ok && r.data.map((s) => [s.name, s.isDefault, s.lastSeenAt !== null])).toEqual([
      ["Barra", false, false],
      ["Cocina", true, true],
    ]);
  });
});
