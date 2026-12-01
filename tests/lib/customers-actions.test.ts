import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  require: vi.fn(),
  service: {
    lookupCustomer: vi.fn(),
    registerCustomer: vi.fn(),
    linkCustomer: vi.fn(),
    getOrderLoyalty: vi.fn(),
    adjustStamps: vi.fn(),
    redeemReward: vi.fn(),
    removeReward: vi.fn(),
  },
}));
vi.mock("@/lib/orders/context", () => ({ requireOrderCtx: h.require }));
vi.mock("@/lib/customers/service", () => h.service);

import {
  adjustStampsAction,
  linkCustomerAction,
  lookupCustomerAction,
  orderLoyaltyAction,
  redeemRewardAction,
  registerCustomerAction,
  removeRewardAction,
} from "@/app/caja/customer-actions";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ctx = { db: {}, orgId: u(1), branchId: u(2) };
const INVALID = { ok: false, error: "invalid" };
const okRes = (data: unknown) => ({ ok: true, data });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.require.mockResolvedValue({ ok: true, data: ctx });
  for (const fn of Object.values(h.service)) fn.mockResolvedValue(okRes(null));
});
afterEach(() => {
  vi.restoreAllMocks();
  h.require.mockReset();
  for (const fn of Object.values(h.service)) fn.mockReset();
});

describe("acciones de clientes: validan la forma antes del contexto", () => {
  it("entradas malas no llegan al contexto ni al servicio", async () => {
    expect(await lookupCustomerAction("123")).toEqual(INVALID);
    expect(await lookupCustomerAction(null)).toEqual(INVALID);
    expect(await registerCustomerAction({ phone: "9981234567", displayName: "Ana" })).toEqual(INVALID);
    expect(await registerCustomerAction({ phone: "9981234567", displayName: "Ana", consent: "si" })).toEqual(INVALID);
    expect(await registerCustomerAction({ phone: "123", displayName: "Ana", consent: true })).toEqual(INVALID);
    expect(await registerCustomerAction({ phone: "9981234567", displayName: "a".repeat(61), consent: true })).toEqual(INVALID);
    expect(await linkCustomerAction({ orderId: u(5), version: 0, customerId: u(6) })).toEqual(INVALID);
    expect(await linkCustomerAction({ orderId: "x", version: 1, customerId: null })).toEqual(INVALID);
    expect(await linkCustomerAction({ orderId: u(5), version: 1, customerId: "x" })).toEqual(INVALID);
    expect(await orderLoyaltyAction("x")).toEqual(INVALID);
    const adj = { customerId: u(6), delta: -3, reason: "canje", requestId: u(7), authorizationId: null };
    expect(await adjustStampsAction({ ...adj, delta: 0 })).toEqual(INVALID);
    expect(await adjustStampsAction({ ...adj, reason: "" })).toEqual(INVALID);
    expect(await adjustStampsAction({ ...adj, requestId: "x" })).toEqual(INVALID);
    expect(await adjustStampsAction({ ...adj, authorizationId: "x" })).toEqual(INVALID);
    expect(h.require).not.toHaveBeenCalled();
    for (const fn of Object.values(h.service)) expect(fn).not.toHaveBeenCalled();
  });
});

describe("acciones de clientes: camino feliz", () => {
  it("lookup normaliza el teléfono y pide order.manage", async () => {
    await lookupCustomerAction("998 123 4567");
    expect(h.require).toHaveBeenCalledWith("order.manage", null);
    expect(h.service.lookupCustomer).toHaveBeenCalledWith(ctx, "+529981234567");
  });
  it("registro manda teléfono normalizado y nombre recortado", async () => {
    await registerCustomerAction({ phone: "044 998 123 4567", displayName: " Ana ", consent: true });
    expect(h.service.registerCustomer).toHaveBeenCalledWith(ctx, { phoneE164: "+529981234567", displayName: "Ana" });
  });
  it("vínculo y estado", async () => {
    await linkCustomerAction({ orderId: u(5), version: 3, customerId: null });
    expect(h.service.linkCustomer).toHaveBeenCalledWith(ctx, u(5), 3, null);
    await orderLoyaltyAction(u(5));
    expect(h.service.getOrderLoyalty).toHaveBeenCalledWith(ctx, u(5));
  });
  it("ajuste", async () => {
    await adjustStampsAction({ customerId: u(6), delta: -3, reason: " canje ", requestId: u(7), authorizationId: u(8) });
    expect(h.service.adjustStamps).toHaveBeenCalledWith(ctx, {
      customerId: u(6),
      delta: -3,
      reason: "canje",
      requestId: u(7),
      authorizationId: u(8),
    });
  });
  it("sin contexto devuelve el error del contexto", async () => {
    h.require.mockResolvedValue({ ok: false, error: "forbidden" });
    expect(await lookupCustomerAction("9981234567")).toEqual({ ok: false, error: "forbidden" });
  });
});

describe("acciones de canje", () => {
  const base = { orderId: u(5), version: 3, itemId: u(6), reason: null, authorizationId: null };
  it("forma mala no llega al contexto", async () => {
    expect(await redeemRewardAction({ ...base, orderId: "x" })).toEqual(INVALID);
    expect(await redeemRewardAction({ ...base, itemId: "x" })).toEqual(INVALID);
    expect(await redeemRewardAction({ ...base, version: 0 })).toEqual(INVALID);
    expect(await redeemRewardAction({ ...base, version: 1.5 })).toEqual(INVALID);
    expect(await redeemRewardAction({ ...base, reason: "a	b" })).toEqual(INVALID);
    expect(await redeemRewardAction({ ...base, authorizationId: u(8) })).toEqual(INVALID);
    expect(await redeemRewardAction({ ...base, authorizationId: "x", reason: "ok" })).toEqual(INVALID);
    expect(await redeemRewardAction({ ...base, requestId: "x" })).toEqual(INVALID);
    expect(await removeRewardAction({ orderId: u(5), version: 0, rewardId: u(7) })).toEqual(INVALID);
    expect(await removeRewardAction({ orderId: u(5), version: 2, rewardId: "x" })).toEqual(INVALID);
    expect(await removeRewardAction(null)).toEqual(INVALID);
    expect(h.require).not.toHaveBeenCalled();
    expect(h.service.redeemReward).not.toHaveBeenCalled();
    expect(h.service.removeReward).not.toHaveBeenCalled();
  });
  it("sin motivo manda null", async () => {
    await redeemRewardAction(base);
    expect(h.require).toHaveBeenCalledWith("order.manage", null);
    expect(h.service.redeemReward).toHaveBeenCalledWith(ctx, {
      orderId: u(5), expectedVersion: 3, itemId: u(6), reason: null, authorizationId: null,
    });
  });
  it("motivo en blanco cuenta como sin motivo; con comprobante y requestId", async () => {
    await redeemRewardAction({ ...base, reason: "  " });
    expect(h.service.redeemReward).toHaveBeenLastCalledWith(ctx, expect.objectContaining({ reason: null }));
    await redeemRewardAction({ ...base, reason: " cortesía ", authorizationId: u(8), requestId: u(9) });
    expect(h.service.redeemReward).toHaveBeenLastCalledWith(ctx, {
      orderId: u(5), expectedVersion: 3, itemId: u(6), reason: "cortesía", authorizationId: u(8), requestId: u(9),
    });
  });
  it("quitar", async () => {
    await removeRewardAction({ orderId: u(5), version: 4, rewardId: u(7) });
    expect(h.service.removeReward).toHaveBeenCalledWith(ctx, { orderId: u(5), expectedVersion: 4, rewardId: u(7) });
  });
});
