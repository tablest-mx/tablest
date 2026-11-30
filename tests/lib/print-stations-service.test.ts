import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { memDb, type MemDbOptions } from "./inventory-mem-db";
import {
  claimJobs,
  heartbeat,
  listStations,
  markDone,
  markFailed,
  orderPrintStatus,
  reprintRound,
  retryJob,
} from "@/lib/print/stations-service";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ORG = u(1);
const BRANCH = u(2);
const STATION = u(3);
const JOB = u(4);
const ORDER = u(5);
const REQ = u(6);

const mk = (opts: MemDbOptions = {}) => {
  const db = memDb(opts);
  return { db, ctx: { db: db as unknown as SupabaseClient, orgId: ORG, branchId: BRANCH } };
};
const rpcErr = (message: string, code = "P0001") => ({ error: { code, message } });

describe("heartbeat / claim", () => {
  it("manda las firmas del plan", async () => {
    const { db, ctx } = mk({ rpc: { print_station_heartbeat: () => ({ data: {} }), print_claim: () => ({ data: [] }) } });
    expect(await heartbeat(ctx, STATION)).toEqual({ ok: true, data: null });
    await claimJobs(ctx, STATION, 3);
    expect(db.rpcCalls[0]).toEqual({ name: "print_station_heartbeat", args: { p_org: ORG, p_branch: BRANCH, p_station: STATION } });
    expect(db.rpcCalls[1]).toEqual({ name: "print_claim", args: { p_org: ORG, p_branch: BRANCH, p_station: STATION, p_limit: 3 } });
  });
  it("traduce los trabajos reclamados y descarta filas mal formadas", async () => {
    const { ctx } = mk({
      rpc: {
        print_claim: () => ({
          data: [
            { job_id: JOB, kind: "comanda", order_id: ORDER, round: 2, reprint: true },
            { job_id: "mal", kind: "comanda", order_id: ORDER, round: 1, reprint: false },
            { job_id: JOB, kind: "otro", order_id: ORDER, round: 1, reprint: false },
          ],
        }),
      },
    });
    expect(await claimJobs(ctx, STATION)).toEqual({
      ok: true,
      data: [{ jobId: JOB, kind: "comanda", orderId: ORDER, round: 2, reprint: true }],
    });
  });
  it("límite por omisión 5 y entradas malas son invalid", async () => {
    const { db, ctx } = mk({ rpc: { print_claim: () => ({ data: null }) } });
    expect(await claimJobs(ctx, STATION)).toEqual({ ok: true, data: [] });
    expect(db.rpcCalls[0].args.p_limit).toBe(5);
    expect(await claimJobs({ ...ctx, branchId: "x" }, STATION)).toEqual({ ok: false, error: "invalid" });
    expect(await claimJobs(ctx, "no-uuid")).toEqual({ ok: false, error: "invalid" });
    expect(await claimJobs(ctx, STATION, 0)).toEqual({ ok: false, error: "invalid" });
    expect(await claimJobs(ctx, STATION, 51)).toEqual({ ok: false, error: "invalid" });
  });
  it("recorta a 20 el límite que la RPC no acepta", async () => {
    const { db, ctx } = mk({ rpc: { print_claim: () => ({ data: [] }) } });
    await claimJobs(ctx, STATION, 50);
    expect(db.rpcCalls[0].args.p_limit).toBe(20);
  });
});

describe("estado de trabajos", () => {
  it("done, failed (error limpio), retry", async () => {
    const { db, ctx } = mk({ rpc: { print_done: () => ({ data: {} }), print_failed: () => ({ data: {} }), print_retry: () => ({ data: {} }) } });
    await markDone(ctx, JOB);
    await markFailed(ctx, JOB, `${"e".repeat(300)}\u0000`);
    await retryJob(ctx, JOB);
    expect(db.rpcCalls[0]).toEqual({ name: "print_done", args: { p_org: ORG, p_job: JOB } });
    expect(db.rpcCalls[1].name).toBe("print_failed");
    expect((db.rpcCalls[1].args.p_error as string).length).toBe(200);
    expect(db.rpcCalls[2]).toEqual({ name: "print_retry", args: { p_org: ORG, p_job: JOB } });
  });
  it("job mal formado es invalid sin llamar a la base", async () => {
    const { db, ctx } = mk();
    expect(await markDone(ctx, "x")).toEqual({ ok: false, error: "invalid" });
    expect(await retryJob(ctx, "x")).toEqual({ ok: false, error: "invalid" });
    expect(db.rpcCalls).toHaveLength(0);
  });
});

describe("reprintRound", () => {
  it("reutiliza el requestId y valida la ronda", async () => {
    const { db, ctx } = mk({ rpc: { print_reprint_round: () => ({ data: {} }) } });
    await reprintRound(ctx, ORDER, 2, REQ);
    await reprintRound(ctx, ORDER, 2, REQ);
    expect(db.rpcCalls.map((c) => c.args.p_request_id)).toEqual([REQ, REQ]);
    expect(db.rpcCalls[0].args).toEqual({ p_org: ORG, p_order: ORDER, p_round: 2, p_request_id: REQ });
    expect(await reprintRound(ctx, ORDER, 0, REQ)).toEqual({ ok: false, error: "invalid" });
    expect(await reprintRound(ctx, ORDER, 1.5, REQ)).toEqual({ ok: false, error: "invalid" });
    expect(await reprintRound(ctx, ORDER, 1, "x")).toEqual({ ok: false, error: "invalid" });
  });
});

describe("orderPrintStatus", () => {
  it("traduce filas y descarta estados desconocidos", async () => {
    const { ctx } = mk({
      rpc: {
        print_order_status: () => ({
          data: [
            { round: 1, job_id: JOB, status: "printed", reprint: true, station_name: "Cocina", online: true },
            { round: 2, job_id: JOB, status: "raro", reprint: false, station_name: "X", online: false },
            { round: 3, job_id: "mal", status: "printed", reprint: false, station_name: "X", online: false },
            { round: 4, status: "printed", reprint: false, station_name: "X", online: false },
          ],
        }),
      },
    });
    expect(await orderPrintStatus(ctx, ORDER)).toEqual({
      ok: true,
      data: [{ round: 1, jobId: JOB, reprint: true, state: "printed", stationName: "Cocina", online: true }],
    });
  });
});

describe("listStations", () => {
  it("lee las estaciones de la sucursal", async () => {
    const { ctx } = mk({
      tables: {
        print_stations: [
          { id: u(9), org_id: ORG, branch_id: BRANCH, name: "Cocina", kind: "printer", is_default: true, active: true, last_seen_at: "2026-11-30T10:00:00Z" },
          { id: u(8), org_id: ORG, branch_id: u(77), name: "Otra", kind: "printer", is_default: true, active: true, last_seen_at: null },
        ],
      },
    });
    expect(await listStations(ctx)).toEqual({
      ok: true,
      data: [{ id: u(9), name: "Cocina", kind: "printer", active: true, isDefault: true, lastSeenAt: "2026-11-30T10:00:00Z" }],
    });
  });
});

describe("errores", () => {
  it("llaves cerradas, nunca texto de la base", async () => {
    for (const [err, want] of [
      [rpcErr("forbidden", "42501"), "forbidden"],
      [rpcErr("not_found"), "not_found"],
      [rpcErr("conflict"), "conflict"],
      [rpcErr("invalid"), "invalid"],
      [rpcErr("secreto", "XX000"), "failed"],
      [rpcErr("no existe", "42883"), "failed"],
    ] as const) {
      const { ctx } = mk({ rpc: { print_done: () => ({ error: err.error }) } });
      expect(await markDone(ctx, JOB)).toEqual({ ok: false, error: want });
    }
  });
});
