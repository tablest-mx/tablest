import { describe, expect, it } from "vitest";
import { addPayment, newDraft, setMode, updatePayment } from "@/lib/orders/checkout-state";
import {
  addPaymentWith,
  paymentRowSummary,
  rowExpanded,
  rowHasInvalidField,
} from "@/lib/orders/checkout-rows";
import { MAX_PAYMENTS, tipFromPercent, type PaymentInput } from "@/lib/orders/payments";

const ORDER = "11111111-1111-4111-8111-111111111111";
const REQ = "22222222-2222-4222-8222-222222222222";
const amounts = (total: number) => setMode(newDraft(ORDER, 1, total, REQ), "amounts", total);
const pay = (p: Partial<PaymentInput>): PaymentInput => ({
  method: "cash",
  amountCents: 10000,
  tipCents: 0,
  receivedCents: 10000,
  reference: null,
  ...p,
});

describe("addPaymentWith", () => {
  it("efectivo es exactamente addPayment", () => {
    const d = updatePayment(amounts(23500), 0, { amountCents: 20000 });
    expect(addPaymentWith(d, 23500, "cash")).toEqual(addPayment(d, 23500));
  });

  it("terminal y transferencia: addPayment y luego cambiar la forma con updatePayment", () => {
    const d = updatePayment(amounts(23500), 0, { amountCents: 20000 });
    for (const m of ["card", "transfer"] as const) {
      const viaChips = updatePayment(addPayment(d, 23500), 1, { method: m });
      const next = addPaymentWith(d, 23500, m);
      expect(next).toEqual(viaChips);
      expect(next.payments[1]).toEqual({ method: m, amountCents: 3500, tipCents: 0, receivedCents: null, reference: null });
    }
  });

  it("no toca los pagos existentes ni el resto del borrador", () => {
    const d = updatePayment(amounts(23500), 0, { amountCents: 20000, tipCents: 2000 });
    const next = addPaymentWith(d, 23500, "card");
    expect(next.payments[0]).toEqual(d.payments[0]);
    expect({ ...next, payments: [] }).toEqual({ ...d, payments: [] });
  });

  it("propone 0 si ya está cubierto y no pasa de 20 pagos", () => {
    let d = amounts(10000);
    d = addPaymentWith(d, 10000, "transfer");
    expect(d.payments[1].amountCents).toBe(0);
    for (let i = 0; i < 30; i++) d = addPaymentWith(d, 10000, "card");
    expect(d.payments).toHaveLength(MAX_PAYMENTS);
    expect(addPaymentWith(d, 10000, "cash")).toBe(d);
  });
});

describe("paymentRowSummary", () => {
  it("efectivo: recibido y cambio", () => {
    expect(paymentRowSummary(pay({ amountCents: 20000, receivedCents: 25000 }))).toEqual({
      kind: "cash",
      receivedCents: 25000,
      changeCents: 5000,
    });
  });

  it("efectivo: el cambio descuenta la propina; null si no alcanza", () => {
    expect(paymentRowSummary(pay({ amountCents: 20000, tipCents: 2000, receivedCents: 25000 }))).toMatchObject({
      changeCents: 3000,
    });
    expect(paymentRowSummary(pay({ amountCents: 20000, tipCents: 2000, receivedCents: 21000 }))).toMatchObject({
      kind: "cash",
      changeCents: null,
    });
  });

  it("efectivo sin lo recibido: capturando", () => {
    expect(paymentRowSummary(pay({ receivedCents: null }))).toEqual({ kind: "capturing" });
  });

  it("terminal o transferencia: referencia recortada o capturando", () => {
    expect(paymentRowSummary(pay({ method: "card", receivedCents: null }))).toEqual({ kind: "capturing" });
    expect(paymentRowSummary(pay({ method: "card", receivedCents: null, reference: "   " }))).toEqual({ kind: "capturing" });
    expect(paymentRowSummary(pay({ method: "transfer", receivedCents: null, reference: " ABC1 " }))).toEqual({
      kind: "reference",
      reference: "ABC1",
    });
  });
});

describe("filas plegadas", () => {
  it("rowHasInvalidField mira solo las claves de esa fila", () => {
    const set = new Set(["1:tip", "12:amount"]);
    expect(rowHasInvalidField(set, 1)).toBe(true);
    expect(rowHasInvalidField(set, 12)).toBe(true);
    expect(rowHasInvalidField(set, 2)).toBe(false);
    expect(rowHasInvalidField(new Set(), 0)).toBe(false);
  });

  it("se muestra completa la activa y la que tiene un importe que no se entiende", () => {
    const set = new Set(["2:received"]);
    expect(rowExpanded(0, 0, set)).toBe(true);
    expect(rowExpanded(1, 0, set)).toBe(false);
    expect(rowExpanded(2, 0, set)).toBe(true);
  });
});

describe("chips de propina con monto", () => {
  it("el monto del chip es el mismo que se pone al tocarlo", () => {
    // 10 % de $235.00 = $23.50; 15 % = $35.25 (mitades hacia arriba).
    expect(tipFromPercent(23500, 10)).toBe(2350);
    expect(tipFromPercent(23500, 15)).toBe(3525);
  });
});
