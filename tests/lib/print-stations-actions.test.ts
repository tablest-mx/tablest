import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  require: vi.fn(),
  service: {
    claimJobs: vi.fn(),
    heartbeat: vi.fn(),
    listStations: vi.fn(),
    markDone: vi.fn(),
    markFailed: vi.fn(),
    orderPrintStatus: vi.fn(),
    reprintRound: vi.fn(),
    retryJob: vi.fn(),
  },
}));
vi.mock("@/lib/print/stations-context", () => ({ requirePrintCtx: h.require }));
vi.mock("@/lib/print/stations-service", () => h.service);

import {
  claimJobsAction,
  heartbeatAction,
  listStationsAction,
  markDoneAction,
  markFailedAction,
  orderPrintStatusAction,
  reprintRoundAction,
  retryJobAction,
} from "@/app/estacion/actions";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ctx = { db: {}, orgId: u(1), branchId: u(2) };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.require.mockResolvedValue({ ok: true, data: ctx });
  for (const fn of Object.values(h.service)) fn.mockResolvedValue({ ok: true, data: null });
});
afterEach(() => {
  vi.restoreAllMocks();
  h.require.mockReset();
  for (const fn of Object.values(h.service)) fn.mockReset();
});

describe("validación de forma antes del contexto", () => {
  it("argumentos malos son invalid y no piden contexto", async () => {
    const bad = [
      await heartbeatAction("x"),
      await claimJobsAction(u(3), 0),
      await claimJobsAction(u(3), "5"),
      await markDoneAction(null),
      await markFailedAction(u(4), 5),
      await retryJobAction({}),
      await reprintRoundAction(u(5), 0, u(6)),
      await reprintRoundAction(u(5), 1, "x"),
      await orderPrintStatusAction(7),
    ];
    for (const r of bad) expect(r).toEqual({ ok: false, error: "invalid" });
    expect(h.require).not.toHaveBeenCalled();
  });
});

describe("delegación", () => {
  it("pasa el contexto y los datos normalizados al servicio", async () => {
    await heartbeatAction(u(3).toUpperCase());
    expect(h.service.heartbeat).toHaveBeenCalledWith(ctx, u(3));
    await claimJobsAction(u(3));
    expect(h.service.claimJobs).toHaveBeenCalledWith(ctx, u(3), undefined);
    await markFailedAction(u(4), "sin papel");
    expect(h.service.markFailed).toHaveBeenCalledWith(ctx, u(4), "sin papel");
    await reprintRoundAction(u(5), 2, u(6));
    expect(h.service.reprintRound).toHaveBeenCalledWith(ctx, u(5), 2, u(6));
    await listStationsAction();
    expect(h.service.listStations).toHaveBeenCalledWith(ctx);
  });
  it("el error del contexto se devuelve tal cual", async () => {
    h.require.mockResolvedValue({ ok: false, error: "forbidden" });
    expect(await markDoneAction(u(4))).toEqual({ ok: false, error: "forbidden" });
    expect(h.service.markDone).not.toHaveBeenCalled();
  });
  it("una excepción es failed", async () => {
    h.service.retryJob.mockRejectedValue(new Error("secreto"));
    expect(await retryJobAction(u(4))).toEqual({ ok: false, error: "failed" });
  });
});
