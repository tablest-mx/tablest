import { describe, expect, it } from "vitest";
import {
  defaultRefundMethod,
  nextRefundRequest,
  parseFolio,
  receiptTotals,
  refundAuthLost,
  refundError,
  refundFailurePlan,
  refundScope,
  refundable,
  saleStatus,
} from "@/lib/orders/sale-view";
import { receiptUsable } from "@/lib/orders/account-state";
import { refundFingerprint } from "@/lib/orders/payments";
import type { SaleDetail } from "@/lib/orders/service";

// Caso §0 de la spec: total 21150 en dos pagos, propinas 2500, cambio 8425.
const sale = (over: Partial<SaleDetail> = {}): SaleDetail =>
  ({
    id: "11111111-1111-4111-8111-111111111111",
    version: 7,
    folio: 12,
    status: "closed",
    gross_cents: 23500,
    discount_cents: 2350,
    subtotal_cents: 18233,
    tax_cents: 2917,
    total_cents: 21150,
    tip_cents: 2500,
    refunded_cents: 0,
    refunded_tip_cents: 0,
    payments: [
      { id: "a", position: 1, method: "cash", amount_cents: 10575, tip_cents: 1000, received_cents: 20000, change_cents: 8425, reference: null, created_at: "" },
      { id: "b", position: 2, method: "card", amount_cents: 10575, tip_cents: 1500, received_cents: null, change_cents: 0, reference: "T1", created_at: "" },
    ],
    refunds: [],
    ...over,
  }) as unknown as SaleDetail;

describe("saleStatus", () => {
  it("cobrada, parcial y total", () => {
    expect(saleStatus(sale())).toBe("paid");
    expect(saleStatus(sale({ refunded_cents: 1000 }))).toBe("partially_refunded");
    expect(saleStatus(sale({ refunded_cents: 21150 }))).toBe("partially_refunded"); // falta la propina
    expect(saleStatus(sale({ refunded_cents: 21150, refunded_tip_cents: 2500 }))).toBe("refunded");
  });
  it("venta de total 0 con propina", () => {
    const zero = { total_cents: 0, tip_cents: 500 };
    expect(saleStatus({ ...zero, refunded_cents: 0, refunded_tip_cents: 0 })).toBe("paid");
    expect(saleStatus({ ...zero, refunded_cents: 0, refunded_tip_cents: 200 })).toBe("partially_refunded");
    expect(saleStatus({ ...zero, refunded_cents: 0, refunded_tip_cents: 500 })).toBe("refunded");
  });
});

describe("refundable", () => {
  it("resta lo ya devuelto", () => {
    expect(refundable(sale())).toEqual({ amountCents: 21150, tipCents: 2500 });
    expect(refundable(sale({ refunded_cents: 5000, refunded_tip_cents: 500 }))).toEqual({
      amountCents: 16150,
      tipCents: 2000,
    });
  });
  it("nunca es negativo", () => {
    expect(refundable(sale({ refunded_cents: 99999 }))).toEqual({ amountCents: 0, tipCents: 2500 });
  });
});

describe("refundError", () => {
  const s = sale({ refunded_cents: 1000, refunded_tip_cents: 0 });
  it("válido", () => {
    expect(refundError(s, 20150, 2500, "cliente inconforme")).toBeNull();
    expect(refundError(s, 0, 100, "propina mal")).toBeNull();
  });
  it("exceso de importe y de propina", () => {
    expect(refundError(s, 20151, 0, "x")).toBe("amount");
    expect(refundError(s, 100, 2501, "x")).toBe("tip");
    expect(refundError(s, -1, 0, "x")).toBe("amount");
    expect(refundError(s, 1.5, 0, "x")).toBe("amount");
  });
  it("ambos en 0", () => {
    expect(refundError(s, 0, 0, "x")).toBe("empty");
  });
  it("motivo vacío, largo o con caracteres de control", () => {
    expect(refundError(s, 100, 0, "   ")).toBe("reason");
    expect(refundError(s, 100, 0, "x".repeat(201))).toBe("reason");
    expect(refundError(s, 100, 0, "a\tb")).toBe("reason");
    expect(refundError(s, 100, 0, "x".repeat(200))).toBeNull();
  });
});

describe("refundScope", () => {
  it("suma importe y propina y usa la versión de la venta", () => {
    expect(refundScope(sale(), 1000, 200, " producto frío ")).toMatchObject({
      subject: sale().id,
      version: 7,
      reason: "producto frío",
      amountCents: 1200,
    });
  });
  it("null si el reembolso no es válido", () => {
    expect(refundScope(sale(), 999999, 0, "x")).toBeNull();
    expect(refundScope(sale(), 100, 0, "")).toBeNull();
  });
  it("el comprobante deja de servir si cambia importe, motivo, versión o lo ya devuelto", () => {
    const s = sale();
    const want = refundScope(s, 1000, 0, "motivo")!;
    const receipt = { ...want, id: "r" };
    expect(receiptUsable(receipt, refundScope(s, 1000, 0, "motivo"))).toBe(true);
    expect(receiptUsable(receipt, refundScope(s, 1100, 0, "motivo"))).toBe(false);
    expect(receiptUsable(receipt, refundScope(s, 1000, 0, "otro"))).toBe(false);
    expect(receiptUsable(receipt, refundScope(sale({ version: 8 }), 1000, 0, "motivo"))).toBe(false);
    expect(receiptUsable(receipt, refundScope(sale({ refunded_cents: 500 }), 1000, 0, "motivo"))).toBe(false);
  });
});

describe("receiptTotals", () => {
  it("cuadra con el caso de la spec", () => {
    expect(receiptTotals(sale())).toEqual({
      grossCents: 23500,
      discountCents: 2350,
      subtotalCents: 18233,
      taxCents: 2917,
      totalCents: 21150,
      tipCents: 2500,
      changeCents: 8425,
      paidCents: 21150,
    });
  });
});

describe("parseFolio", () => {
  it("acepta enteros positivos", () => {
    expect(parseFolio("12")).toBe(12);
    expect(parseFolio(" 7 ")).toBe(7);
  });
  it("rechaza 0, decimales, texto, negativos y fuera de rango", () => {
    for (const bad of ["0", "1.5", "abc", "", "-3", "12a", "2147483648", "99999999999"]) {
      expect(parseFolio(bad)).toBeNull();
    }
  });
});

describe("defaultRefundMethod", () => {
  it("el del primer pago o efectivo", () => {
    expect(defaultRefundMethod(sale())).toBe("cash");
    expect(defaultRefundMethod({ payments: [{ method: "card" }] } as unknown as SaleDetail)).toBe("card");
    expect(defaultRefundMethod({ payments: [] } as unknown as SaleDetail)).toBe("cash");
  });
});

describe("nextRefundRequest", () => {
  const make = () => "nuevo";
  const fp = (amount: number) => refundFingerprint(amount, 0, "cash", "m");
  it("el primer envío usa el id con que nació el diálogo", () => {
    expect(nextRefundRequest({ requestId: "ini", bodyKey: null }, fp(100), make)).toEqual({
      requestId: "ini",
      bodyKey: fp(100),
    });
  });
  it("reintento idéntico conserva el id; editado genera uno nuevo", () => {
    const first = nextRefundRequest({ requestId: "ini", bodyKey: null }, fp(100), make);
    expect(nextRefundRequest(first, fp(100), make)).toBe(first);
    expect(nextRefundRequest(first, fp(200), make)).toEqual({ requestId: "nuevo", bodyKey: fp(200) });
  });
});

describe("refundFailurePlan: qué hacer tras un reembolso fallido", () => {
  it("failed (ambiguo): recarga y bloquea el envío hasta ver la venta recargada", () => {
    expect(refundFailurePlan("failed")).toEqual({ reload: true, hold: true });
  });
  it("conflict y stale: recarga sin bloquear", () => {
    expect(refundFailurePlan("conflict")).toEqual({ reload: true, hold: false });
    expect(refundFailurePlan("stale")).toEqual({ reload: true, hold: false });
  });
  it("invalid, no_open_shift, forbidden: ni recarga ni bloquea", () => {
    for (const e of ["invalid", "no_open_shift", "forbidden", "not_found"]) {
      expect(refundFailurePlan(e)).toEqual({ reload: false, hold: false });
    }
  });
  it("tras failed, editar el importe daría un request_id nuevo: por eso se bloquea", () => {
    let n = 0;
    const make = () => `id-${++n}`;
    const first = nextRefundRequest({ requestId: "id-0", bodyKey: null }, refundFingerprint(5000, 0, "cash", "x"), make);
    const edited = nextRefundRequest(first, refundFingerprint(3000, 0, "cash", "x"), make);
    expect(edited.requestId).not.toBe(first.requestId);
    expect(refundFailurePlan("failed").hold).toBe(true);
  });
});

describe("refundAuthLost: el PIN del gerente se cierra si el reembolso deja de ser válido", () => {
  it("pidiendo PIN y sin alcance: se cierra; con alcance o sin pedir: no", () => {
    const s = sale();
    const scope = refundScope(s, 1000, 0, "Motivo");
    expect(scope).not.toBeNull();
    expect(refundAuthLost(true, scope)).toBe(false);
    expect(refundAuthLost(false, null)).toBe(false);
    // Otra caja reembolsó casi todo: lo pedido ya no cabe.
    const later = sale({ refunded_cents: s.total_cents - 500, version: s.version });
    expect(refundAuthLost(true, refundScope(later, 1000, 0, "Motivo"))).toBe(true);
  });
});
