import { describe, expect, it } from "vitest";
import { adjustRequestFor, panelMode, parseStampDelta, stampsText } from "@/lib/customers/panel-view";
import type { CustomerSummary, OrderLoyaltyState } from "@/lib/customers/types";

const ana: CustomerSummary = {
  id: "11111111-1111-4111-8111-111111111111",
  displayName: "Ana",
  phoneLast4: "4567",
  isStaff: false,
  balance: 7,
  stamps: 7,
  stampsRequired: 10,
  programActive: true,
};
const state = (programActive: boolean, customer: CustomerSummary | null): OrderLoyaltyState => ({
  programActive,
  stampsRequired: 10,
  customer,
  redeem: null,
});

describe("panelMode", () => {
  it("programa apagado y sin cliente: oculto", () => {
    expect(panelMode(state(false, null))).toBe("hidden");
  });
  it("con cliente: ligado (aunque el programa esté apagado)", () => {
    expect(panelMode(state(true, ana))).toBe("linked");
    expect(panelMode(state(false, ana))).toBe("linked");
  });
  it("programa encendido y sin cliente: búsqueda", () => {
    expect(panelMode(state(true, null))).toBe("search");
  });
});

describe("stampsText", () => {
  it("7/10 sin premio", () => {
    expect(stampsText({ stamps: 7, stampsRequired: 10 })).toEqual({ text: "7/10", ready: false });
  });
  it("12/10 con premio; 10/10 también", () => {
    expect(stampsText({ stamps: 12, stampsRequired: 10 })).toEqual({ text: "12/10", ready: true });
    expect(stampsText({ stamps: 10, stampsRequired: 10 })).toEqual({ text: "10/10", ready: true });
  });
  it("saldo negativo se muestra como 0", () => {
    expect(stampsText({ stamps: -3, stampsRequired: 10 })).toEqual({ text: "0/10", ready: false });
  });
});

describe("parseStampDelta", () => {
  it("acepta enteros con signo (también el signo menos tipográfico)", () => {
    expect(parseStampDelta("3")).toBe(3);
    expect(parseStampDelta(" -3 ")).toBe(-3);
    expect(parseStampDelta("−3")).toBe(-3);
    expect(parseStampDelta("+5")).toBe(5);
    expect(parseStampDelta("-100")).toBe(-100);
  });
  it("rechaza 0, decimales, texto y fuera de rango", () => {
    for (const v of ["", "0", "1.5", "abc", "101", "-101", "3a", "--3"]) expect(parseStampDelta(v)).toBeNull();
  });
});

describe("adjustRequestFor", () => {
  let n = 0;
  const fresh = () => `req-${++n}`;
  it("el primer intento crea un id", () => {
    const r = adjustRequestFor(null, ana.id, 3, "Tarjeta de papel", fresh);
    expect(r).toEqual({ key: `${ana.id}|3|Tarjeta de papel`, id: "req-1" });
  });
  it("reintentar lo mismo reutiliza el id", () => {
    const prev = adjustRequestFor(null, ana.id, 3, "Tarjeta de papel", fresh);
    expect(adjustRequestFor(prev, ana.id, 3, "Tarjeta de papel", fresh)).toBe(prev);
  });
  it("cambiar sellos, motivo o cliente crea otro id", () => {
    const prev = adjustRequestFor(null, ana.id, 3, "Tarjeta de papel", fresh);
    expect(adjustRequestFor(prev, ana.id, -3, "Tarjeta de papel", fresh).id).not.toBe(prev.id);
    expect(adjustRequestFor(prev, ana.id, 3, "Canje", fresh).id).not.toBe(prev.id);
    expect(adjustRequestFor(prev, "22222222-2222-4222-8222-222222222222", 3, "Tarjeta de papel", fresh).id).not.toBe(
      prev.id,
    );
  });
});
