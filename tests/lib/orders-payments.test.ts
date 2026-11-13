import { webcrypto } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cashChange,
  discountAmount,
  draftFingerprint,
  newRequestId,
  refundFingerprint,
  remaining,
  splitEqual,
  tipFromPercent,
  validateDraft,
  type PaymentInput,
} from "@/lib/orders/payments";

const cash = (amount: number, tip = 0, received: number | null = amount + tip): PaymentInput => ({
  method: "cash",
  amountCents: amount,
  tipCents: tip,
  receivedCents: received,
  reference: null,
});
const card = (amount: number, tip = 0, reference: string | null = null): PaymentInput => ({
  method: "card",
  amountCents: amount,
  tipCents: tip,
  receivedCents: null,
  reference,
});

describe("splitEqual", () => {
  it("reparte el residuo de centavos a las primeras partes", () => {
    expect(splitEqual(10000, 3)).toEqual([3334, 3333, 3333]);
    expect(splitEqual(21150, 2)).toEqual([10575, 10575]);
    expect(splitEqual(10, 4)).toEqual([3, 3, 2, 2]);
  });
  it("una parte es el total; más partes que centavos deja partes en 0", () => {
    expect(splitEqual(5000, 1)).toEqual([5000]);
    expect(splitEqual(2, 5)).toEqual([1, 1, 0, 0, 0]);
    expect(splitEqual(0, 3)).toEqual([0, 0, 0]);
  });
  it("siempre suma el total", () => {
    for (const [t, n] of [[10001, 7], [99999, 20], [1, 3], [123456, 11]] as const) {
      expect(splitEqual(t, n).reduce((x, y) => x + y, 0)).toBe(t);
    }
  });
  it("entradas inválidas dan lista vacía", () => {
    expect(splitEqual(100, 0)).toEqual([]);
    expect(splitEqual(100, -1)).toEqual([]);
    expect(splitEqual(100, 1.5)).toEqual([]);
    expect(splitEqual(-1, 2)).toEqual([]);
    expect(splitEqual(1.5, 2)).toEqual([]);
  });
});

describe("remaining", () => {
  it("lo que falta, o negativo si se pasa", () => {
    expect(remaining(10000, [])).toBe(10000);
    expect(remaining(10000, [{ amountCents: 4000 }, { amountCents: 3000 }])).toBe(3000);
    expect(remaining(10000, [{ amountCents: 6000 }, { amountCents: 5000 }])).toBe(-1000);
  });
});

describe("cashChange", () => {
  it("cambio = recibido - importe - propina; null si no alcanza", () => {
    expect(cashChange(10575, 1000, 20000)).toBe(8425);
    expect(cashChange(10575, 1000, 11575)).toBe(0);
    expect(cashChange(10575, 1000, 11574)).toBeNull();
  });
});

describe("tipFromPercent", () => {
  it("mitades hacia arriba", () => {
    expect(tipFromPercent(10575, 15)).toBe(1586);
    expect(tipFromPercent(10050, 10)).toBe(1005);
    expect(tipFromPercent(1005, 10)).toBe(101);
    expect(tipFromPercent(1004, 10)).toBe(100);
    expect(tipFromPercent(0, 15)).toBe(0);
  });
  it("lo inválido da 0", () => {
    expect(tipFromPercent(-5, 10)).toBe(0);
    expect(tipFromPercent(1000, -10)).toBe(0);
    expect(tipFromPercent(Number.NaN, 10)).toBe(0);
  });
});

describe("discountAmount", () => {
  it("porcentaje en puntos base con la fórmula de la base", () => {
    expect(discountAmount(23500, "percent", 1000)).toBe(2350);
    expect(discountAmount(1005, "percent", 1000)).toBe(101);
    expect(discountAmount(1000, "percent", 10000)).toBe(1000);
  });
  it("monto fijo hasta la base", () => {
    expect(discountAmount(23500, "amount", 5000)).toBe(5000);
    expect(discountAmount(5000, "amount", 5000)).toBe(5000);
  });
  it("null si es inválido", () => {
    expect(discountAmount(5000, "amount", 5001)).toBeNull();
    expect(discountAmount(5000, "amount", 0)).toBeNull();
    expect(discountAmount(5000, "percent", 0)).toBeNull();
    expect(discountAmount(5000, "percent", 10001)).toBeNull();
    expect(discountAmount(4, "percent", 1)).toBeNull(); // redondea a 0
    expect(discountAmount(0, "percent", 1000)).toBeNull();
    expect(discountAmount(1000, "percent", 1.5)).toBeNull();
    expect(discountAmount(-1, "amount", 1)).toBeNull();
  });
});

describe("validateDraft", () => {
  const codes = (r: ReturnType<typeof validateDraft>) => (r.ok ? [] : r.errors.map((e) => [e.index, e.code]));

  it("un borrador correcto", () => {
    expect(validateDraft(10575, [cash(5000, 0, 10000), card(5575, 500, "A1")])).toEqual({ ok: true });
    expect(validateDraft(0, [])).toEqual({ ok: true });
  });
  it("suma distinta del total", () => {
    expect(codes(validateDraft(10000, [cash(9999)]))).toContainEqual([null, "sum"]);
    expect(codes(validateDraft(10000, [cash(6000), card(5000)]))).toContainEqual([null, "sum"]);
  });
  it("sin pagos solo si el total es 0; más de 20 no", () => {
    expect(codes(validateDraft(100, []))).toContainEqual([null, "count"]);
    expect(codes(validateDraft(0, [cash(0, 100)]))).toEqual([]);
    const many = Array.from({ length: 21 }, () => card(1));
    expect(codes(validateDraft(21, many))).toContainEqual([null, "count"]);
    const twenty = Array.from({ length: 20 }, () => card(1));
    expect(validateDraft(20, twenty)).toEqual({ ok: true });
  });
  it("efectivo sin recibido suficiente", () => {
    expect(codes(validateDraft(10000, [cash(10000, 0, 9999)]))).toContainEqual([0, "received"]);
    expect(codes(validateDraft(10000, [cash(10000, 0, null)]))).toContainEqual([0, "received"]);
    expect(codes(validateDraft(10000, [cash(10000, 500, 10000)]))).toContainEqual([0, "received"]);
  });
  it("tarjeta con recibido", () => {
    const p = { ...card(10000), receivedCents: 10000 };
    expect(codes(validateDraft(10000, [p]))).toContainEqual([0, "received"]);
  });
  it("referencia de 61 caracteres, con control o en efectivo", () => {
    expect(codes(validateDraft(10000, [card(10000, 0, "x".repeat(61))]))).toContainEqual([0, "reference"]);
    expect(validateDraft(10000, [card(10000, 0, "x".repeat(60))])).toEqual({ ok: true });
    expect(codes(validateDraft(10000, [card(10000, 0, "a\tb")]))).toContainEqual([0, "reference"]);
    expect(codes(validateDraft(10000, [{ ...cash(10000), reference: "x" }]))).toContainEqual([0, "reference"]);
  });
  it("importe y propina inválidos o pago de 0", () => {
    expect(codes(validateDraft(10000, [card(-1), card(10001)]))).toContainEqual([0, "amount"]);
    expect(codes(validateDraft(10000, [card(10000.5)]))).toContainEqual([0, "amount"]);
    expect(codes(validateDraft(10000, [card(10000), card(0)]))).toContainEqual([1, "amount"]);
    expect(codes(validateDraft(10000, [card(10000, -5)]))).toContainEqual([0, "tip"]);
    expect(codes(validateDraft(10000, [card(10000, 1.5)]))).toContainEqual([0, "tip"]);
  });
});

describe("draftFingerprint", () => {
  it("cambia con la versión o con cualquier campo del cuerpo", () => {
    const base = draftFingerprint(3, [cash(100), card(50, 5, "R")]);
    expect(draftFingerprint(3, [cash(100), card(50, 5, "R")])).toBe(base);
    expect(draftFingerprint(4, [cash(100), card(50, 5, "R")])).not.toBe(base);
    expect(draftFingerprint(3, [cash(100), card(50, 6, "R")])).not.toBe(base);
    expect(draftFingerprint(3, [cash(100), card(50, 5, "S")])).not.toBe(base);
    expect(draftFingerprint(3, [card(50, 5, "R"), cash(100)])).not.toBe(base);
  });
});

describe("newRequestId", () => {
  afterEach(() => vi.unstubAllGlobals());
  const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it("da un UUID v4 con randomUUID", () => {
    expect(newRequestId()).toMatch(V4);
  });
  it("sin randomUUID (HTTP sin contexto seguro) usa getRandomValues y sigue siendo UUID v4", () => {
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => webcrypto.getRandomValues(a) });
    const ids = new Set(Array.from({ length: 50 }, () => newRequestId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(V4);
  });
  it("con bytes fijos fija versión y variante", () => {
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => a.fill(0xff) });
    expect(newRequestId()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => a.fill(0) });
    expect(newRequestId()).toBe("00000000-0000-4000-8000-000000000000");
  });
});

describe("refundFingerprint", () => {
  it("cambia con importe, propina, forma de devolución o motivo; igual si nada cambia", () => {
    const base = refundFingerprint(5000, 500, "cash", "Producto frío");
    expect(refundFingerprint(5000, 500, "cash", "Producto frío")).toBe(base);
    expect(refundFingerprint(5001, 500, "cash", "Producto frío")).not.toBe(base);
    expect(refundFingerprint(5000, 0, "cash", "Producto frío")).not.toBe(base);
    expect(refundFingerprint(5000, 500, "card", "Producto frío")).not.toBe(base);
    expect(refundFingerprint(5000, 500, "cash", "Otro")).not.toBe(base);
  });
  it("el motivo se compara recortado, como lo manda la acción", () => {
    expect(refundFingerprint(100, 0, "card", "  Frío ")).toBe(refundFingerprint(100, 0, "card", "Frío"));
  });
});
