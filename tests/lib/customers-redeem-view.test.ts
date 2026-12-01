import { describe, expect, it } from "vitest";
import {
  availableToRedeem,
  createRedeemRequests,
  redeemOptionFor,
  settlesRedeemRequest,
  unlinkBlocked,
} from "@/lib/customers/redeem-view";
import type { OrderLoyaltyState, RedeemState } from "@/lib/customers/types";
import { fail, ok } from "@/lib/orders/errors";

const L1 = "11111111-1111-4111-8111-111111111111";
const L2 = "22222222-2222-4222-8222-222222222222";

const redeem = (over: Partial<RedeemState> = {}): RedeemState => ({
  available: 10,
  reserved: 0,
  rewardsInOrder: 0,
  maxRewardsPerOrder: 1,
  canRedeem: true,
  options: [{ itemId: L1, amountCents: 7000 }],
  ...over,
});
const state = (r: RedeemState | null): OrderLoyaltyState => ({
  programActive: true,
  stampsRequired: 10,
  customer: null,
  redeem: r,
});

describe("redeemOptionFor: el botón Canjear premio por línea", () => {
  it("la línea con opción devuelve la opción", () => {
    expect(redeemOptionFor(state(redeem()), L1)).toEqual({ itemId: L1, amountCents: 7000 });
  });
  it("otra línea no tiene opción", () => {
    expect(redeemOptionFor(state(redeem()), L2)).toBeNull();
  });
  it("sin canRedeem no hay opción aunque la línea esté en options", () => {
    expect(redeemOptionFor(state(redeem({ canRedeem: false })), L1)).toBeNull();
  });
  it("sin estado o sin redeem no hay opción", () => {
    expect(redeemOptionFor(null, L1)).toBeNull();
    expect(redeemOptionFor(state(null), L1)).toBeNull();
  });
});

describe("unlinkBlocked: no se cambia de cliente con canjes en la cuenta", () => {
  it("con un canje bloquea; sin canjes no", () => {
    expect(unlinkBlocked(state(redeem({ rewardsInOrder: 1 })))).toBe(true);
    expect(unlinkBlocked(state(redeem({ rewardsInOrder: 0 })))).toBe(false);
  });
  it("sin estado o sin redeem no bloquea", () => {
    expect(unlinkBlocked(null)).toBe(false);
    expect(unlinkBlocked(state(null))).toBe(false);
  });
});

describe("availableToRedeem: nunca negativo", () => {
  it("saldo −3 se muestra como 0; 12 como 12; sin redeem null", () => {
    expect(availableToRedeem(state(redeem({ available: -3 })))).toBe(0);
    expect(availableToRedeem(state(redeem({ available: 12 })))).toBe(12);
    expect(availableToRedeem(state(null))).toBeNull();
    expect(availableToRedeem(null)).toBeNull();
  });
});

describe("requestId del canje: estable por intento", () => {
  it("se reutiliza en el reintento tras una falla y se renueva tras un resultado definitivo", () => {
    let n = 0;
    const reqs = createRedeemRequests(() => `id-${++n}`);
    const first = reqs.take(L1);
    expect(reqs.take(L1)).toBe(first);
    expect(reqs.take(L2)).not.toBe(first);
    reqs.settle(L1);
    expect(reqs.take(L1)).not.toBe(first);
  });
  it("solo una falla de red o del servidor conserva el id (el canje pudo quedar hecho)", () => {
    expect(settlesRedeemRequest(null)).toBe(false);
    expect(settlesRedeemRequest(fail("failed"))).toBe(false);
    expect(settlesRedeemRequest(ok({}))).toBe(true);
    expect(settlesRedeemRequest(fail("conflict"))).toBe(true);
    expect(settlesRedeemRequest(fail("stale"))).toBe(true);
    expect(settlesRedeemRequest(fail("forbidden"))).toBe(true);
  });
});
