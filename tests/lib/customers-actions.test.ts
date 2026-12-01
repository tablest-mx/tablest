import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  require: vi.fn(),
  service: {
    lookupCustomer: vi.fn(),
    registerCustomer: vi.fn(),
    linkCustomer: vi.fn(),
    getOrderLoyalty: vi.fn(),
    adjustStamps: vi.fn(),
  },
}));
vi.mock("@/lib/orders/context", () => ({ requireOrderCtx: h.require }));
vi.mock("@/lib/customers/service", () => h.service);

import {
  adjustStampsAction,
  linkCustomerAction,
  lookupCustomerAction,
  orderLoyaltyAction,
  registerCustomerAction,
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
