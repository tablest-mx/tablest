import { describe, expect, it } from "vitest";
import { fail, ok } from "@/lib/orders/errors";
import {
  addPayment,
  checkoutSummary,
  draftKey,
  newDraft,
  parseDraft,
  payOutcome,
  prepareSend,
  removePayment,
  serializeDraft,
  setMode,
  tipWarnings,
  updatePayment,
} from "@/lib/orders/checkout-state";
import { remaining, validateDraft, type PaymentInput } from "@/lib/orders/payments";
import type { OrderPaid } from "@/lib/orders/service";

const ORDER = "11111111-1111-4111-8111-111111111111";
const REQ = "22222222-2222-4222-8222-222222222222";
const REQ2 = "33333333-3333-4333-8333-333333333333";
const sum = (ps: { amountCents: number }[]) => ps.reduce((s, p) => s + p.amountCents, 0);

const paid: OrderPaid = {
  order_id: ORDER,
  folio: 1,
  version: 3,
  total_cents: 10000,
  tip_cents: 0,
  change_cents: 0,
  sent_round: null,
  closed_at: "2026-11-13T00:00:00Z",
};

describe("newDraft", () => {
  it("un pago en efectivo por el total, exacto, que valida", () => {
    const d = newDraft(ORDER, 4, 10575, REQ);
    expect(d).toMatchObject({ orderId: ORDER, version: 4, requestId: REQ, mode: "single" });
    expect(d.payments).toEqual([
      { method: "cash", amountCents: 10575, tipCents: 0, receivedCents: 10575, reference: null },
    ]);
    expect(validateDraft(10575, d.payments)).toEqual({ ok: true });
  });
  it("una cuenta en 0 no lleva pagos y valida", () => {
    const d = newDraft(ORDER, 1, 0, REQ);
    expect(d.payments).toEqual([]);
    expect(validateDraft(0, d.payments)).toEqual({ ok: true });
  });
});

describe("setMode", () => {
  it("partes iguales: 10000 entre 3 = 3334, 3333, 3333 y suma el total", () => {
    const d = setMode(newDraft(ORDER, 1, 10000, REQ), "equal", 10000, 3);
    expect(d.mode).toBe("equal");
    expect(d.parts).toBe(3);
    expect(d.payments.map((p) => p.amountCents)).toEqual([3334, 3333, 3333]);
    expect(remaining(10000, d.payments)).toBe(0);
    expect(validateDraft(10000, d.payments)).toEqual({ ok: true });
  });
  it("conserva forma de pago, referencia y propina por fila cuando puede", () => {
    let d = setMode(newDraft(ORDER, 1, 10000, REQ), "equal", 10000, 2);
    d = updatePayment(d, 0, { method: "card", reference: "A-1" });
    d = updatePayment(d, 0, { tipCents: 500 });
    d = updatePayment(d, 1, { tipCents: 300 });
    const d3 = setMode(d, "equal", 10000, 3);
    expect(d3.payments.map((p) => [p.method, p.tipCents, p.reference])).toEqual([
      ["card", 500, "A-1"],
      ["cash", 300, null],
      ["cash", 0, null],
    ]);
    expect(validateDraft(10000, d3.payments)).toEqual({ ok: true });
  });
  it("las partes se acotan de 2 a 20 y a los centavos que hay", () => {
    expect(setMode(newDraft(ORDER, 1, 10000, REQ), "equal", 10000, 1).payments).toHaveLength(2);
    expect(setMode(newDraft(ORDER, 1, 10000, REQ), "equal", 10000, 99).payments).toHaveLength(20);
    const small = setMode(newDraft(ORDER, 1, 3, REQ), "equal", 3, 20);
    expect(small.payments.map((p) => p.amountCents)).toEqual([1, 1, 1]);
  });
  it("de partes a un solo pago vuelve al total en una fila", () => {
    const d = setMode(setMode(newDraft(ORDER, 1, 10000, REQ), "equal", 10000, 4), "single", 10000);
    expect(d.mode).toBe("single");
    expect(d.payments).toHaveLength(1);
    expect(d.payments[0].amountCents).toBe(10000);
  });
  it("por montos conserva las filas que ya había", () => {
    const eq = setMode(newDraft(ORDER, 1, 10000, REQ), "equal", 10000, 2);
    const d = setMode(eq, "amounts", 10000);
    expect(d.mode).toBe("amounts");
    expect(d.payments.map((p) => p.amountCents)).toEqual([5000, 5000]);
  });
});

describe("addPayment / updatePayment / removePayment", () => {
  it("addPayment propone lo que falta y no pasa de 20", () => {
    let d = setMode(newDraft(ORDER, 1, 10000, REQ), "amounts", 10000);
    d = updatePayment(d, 0, { amountCents: 4000 });
    d = addPayment(d, 10000);
    expect(d.payments).toHaveLength(2);
    expect(d.payments[1]).toMatchObject({ method: "cash", amountCents: 6000, receivedCents: 6000 });
    expect(validateDraft(10000, d.payments)).toEqual({ ok: true });
    for (let i = 0; i < 30; i++) d = addPayment(d, 10000);
    expect(d.payments).toHaveLength(20);
  });
  it("cambiar de efectivo a tarjeta limpia lo recibido; de vuelta lo pone exacto y sin referencia", () => {
    let d = newDraft(ORDER, 1, 10000, REQ);
    d = updatePayment(d, 0, { tipCents: 1000 });
    expect(d.payments[0].receivedCents).toBe(11000);
    d = updatePayment(d, 0, { method: "card", reference: "T-9" });
    expect(d.payments[0]).toMatchObject({ method: "card", receivedCents: null, reference: "T-9" });
    d = updatePayment(d, 0, { method: "cash" });
    expect(d.payments[0]).toMatchObject({ method: "cash", receivedCents: 11000, reference: null });
  });
  it("lo recibido de más se conserva al cambiar la propina mientras alcance", () => {
    let d = newDraft(ORDER, 1, 10000, REQ);
    d = updatePayment(d, 0, { receivedCents: 20000 });
    d = updatePayment(d, 0, { tipCents: 1000 });
    expect(d.payments[0].receivedCents).toBe(20000);
    d = updatePayment(d, 0, { tipCents: 15000 });
    expect(d.payments[0].receivedCents).toBe(25000);
  });
  it("lo recibido que el cajero escribe corto no se corrige a escondidas", () => {
    let d = newDraft(ORDER, 1, 10000, REQ);
    d = updatePayment(d, 0, { receivedCents: 5000 });
    expect(d.payments[0].receivedCents).toBe(5000);
    expect(validateDraft(10000, d.payments)).toMatchObject({ ok: false });
  });
  it("removePayment quita la fila y nunca deja la cuenta sin pagos", () => {
    let d = setMode(newDraft(ORDER, 1, 10000, REQ), "equal", 10000, 2);
    d = removePayment(d, 0);
    expect(d.payments).toHaveLength(1);
    d = removePayment(d, 0);
    expect(d.payments).toHaveLength(1);
    expect(removePayment(d, 5)).toEqual(d);
  });
});

describe("prepareSend (request_id por intento)", () => {
  it("mismo cuerpo = mismo identificador (doble clic o reintento tras fallo)", () => {
    const d = newDraft(ORDER, 1, 10000, REQ);
    const a = prepareSend(d, () => REQ2);
    expect(a.requestId).toBe(REQ);
    expect(prepareSend(a, () => REQ2).requestId).toBe(REQ);
  });
  it("cambiar importe, propina, forma, referencia o recibido regenera el identificador", () => {
    const base = newDraft(ORDER, 1, 10000, REQ);
    const edits: Partial<PaymentInput>[] = [
      { tipCents: 100 },
      { method: "card" },
      { receivedCents: 12000 },
      { method: "card", reference: "X" },
    ];
    for (const e of edits) {
      const changed = prepareSend(updatePayment(base, 0, e), () => REQ2);
      expect(changed.requestId).toBe(REQ2);
    }
  });
  it("tras regenerar, el nuevo identificador se mantiene mientras el cuerpo no cambie", () => {
    const d = prepareSend(updatePayment(newDraft(ORDER, 1, 10000, REQ), 0, { tipCents: 100 }), () => REQ2);
    expect(prepareSend(d, () => "otro").requestId).toBe(REQ2);
  });
  it("normaliza la referencia (recorta, vacía es null, efectivo sin referencia)", () => {
    let d = updatePayment(newDraft(ORDER, 1, 10000, REQ), 0, { method: "card", reference: "  T-1  " });
    expect(prepareSend(d, () => REQ2).payments[0].reference).toBe("T-1");
    d = updatePayment(d, 0, { reference: "   " });
    expect(prepareSend(d, () => REQ2).payments[0].reference).toBeNull();
  });
});

describe("persistencia del borrador", () => {
  it("draftKey es estable y distinta por cuenta", () => {
    expect(draftKey(ORDER)).toBe(draftKey(ORDER));
    expect(draftKey(ORDER)).not.toBe(draftKey(REQ));
  });
  it("ida y vuelta conserva todo, también el requestId", () => {
    let d = setMode(newDraft(ORDER, 3, 10000, REQ), "equal", 10000, 3);
    d = updatePayment(d, 1, { method: "card", reference: "T" });
    expect(parseDraft(serializeDraft(d), ORDER, 3)).toEqual(d);
  });
  it("rechaza otra versión, otra cuenta, nulo, JSON roto y tipos incorrectos", () => {
    const d = newDraft(ORDER, 3, 10000, REQ);
    const raw = serializeDraft(d);
    expect(parseDraft(raw, ORDER, 4)).toBeNull();
    expect(parseDraft(raw, REQ, 3)).toBeNull();
    expect(parseDraft(null, ORDER, 3)).toBeNull();
    expect(parseDraft("{no", ORDER, 3)).toBeNull();
    expect(parseDraft("[]", ORDER, 3)).toBeNull();
    const bad = (patch: Record<string, unknown>) =>
      JSON.stringify({ ...JSON.parse(raw), ...patch });
    expect(parseDraft(bad({ requestId: "no-es-uuid" }), ORDER, 3)).toBeNull();
    expect(parseDraft(bad({ mode: "otro" }), ORDER, 3)).toBeNull();
    expect(parseDraft(bad({ parts: "3" }), ORDER, 3)).toBeNull();
    expect(parseDraft(bad({ payments: "x" }), ORDER, 3)).toBeNull();
    expect(parseDraft(bad({ payments: [{ method: "cash", amountCents: "1" }] }), ORDER, 3)).toBeNull();
    expect(
      parseDraft(
        bad({ payments: [{ method: "bitcoin", amountCents: 1, tipCents: 0, receivedCents: null, reference: null }] }),
        ORDER,
        3,
      ),
    ).toBeNull();
    expect(
      parseDraft(
        bad({ payments: [{ method: "card", amountCents: 1.5, tipCents: 0, receivedCents: null, reference: null }] }),
        ORDER,
        3,
      ),
    ).toBeNull();
    expect(parseDraft(bad({ payments: Array(21).fill(d.payments[0]) }), ORDER, 3)).toBeNull();
  });
});

describe("payOutcome", () => {
  it("ok es done; stale es stale; failed es retry; el resto bloquea", () => {
    expect(payOutcome(ok(paid))).toBe("done");
    expect(payOutcome(fail("stale"))).toBe("stale");
    expect(payOutcome(fail("failed"))).toBe("retry");
    for (const e of ["conflict", "forbidden", "invalid", "no_open_shift", "not_found", "no_device", "unauthenticated"] as const) {
      expect(payOutcome(fail(e))).toBe("blocked");
    }
  });
});

describe("checkoutSummary y propinas", () => {
  it("falta, propinas y cambio total (solo efectivo)", () => {
    const d = setMode(newDraft(ORDER, 1, 10000, REQ), "equal", 10000, 2);
    let e = updatePayment(d, 0, { tipCents: 500, receivedCents: 10000 });
    e = updatePayment(e, 1, { method: "card", tipCents: 200 });
    const s = checkoutSummary(10000, e.payments);
    expect(s).toEqual({ paidCents: 10000, remainingCents: 0, tipsCents: 700, changeCents: 4500, grandCents: 10700 });
  });
  it("la propina mayor que el importe del pago pide confirmación (no cambia la base)", () => {
    const d = updatePayment(setMode(newDraft(ORDER, 1, 10000, REQ), "equal", 10000, 2), 0, { tipCents: 5001 });
    expect(tipWarnings(d.payments)).toEqual([0]);
    expect(tipWarnings(updatePayment(d, 0, { tipCents: 5000 }).payments)).toEqual([]);
    expect(sum(d.payments)).toBe(10000);
  });
});
