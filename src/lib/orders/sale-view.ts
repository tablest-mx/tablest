// Lógica pura del recibo en pantalla y del reembolso (Bloque 3B). Sin imports de servidor ni de
// React: la usan las pantallas y las pruebas. Solo sirve para mostrar y para validar lo que el
// cajero teclea; la base (`refund_order`) vuelve a decidir todo el dinero.
import type { ReceiptScope } from "./account-state";
import type { PaymentMethod } from "./payments";
import type { SaleDetail } from "./service";

const INT32_MAX = 2_147_483_647;
const MAX_REASON = 200;
// Sin tabuladores, saltos de línea ni otros caracteres de control (igual que la base).
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export type SaleStatus = "paid" | "partially_refunded" | "refunded";

type Refunded = Pick<SaleDetail, "total_cents" | "tip_cents" | "refunded_cents" | "refunded_tip_cents">;

/**
 * Estado de la venta: cobrada, con reembolsos parciales o reembolsada por completo (importe y
 * propina). Una venta de total 0 con propina queda reembolsada cuando se devolvió la propina.
 */
export function saleStatus(sale: Refunded): SaleStatus {
  if (sale.refunded_cents <= 0 && sale.refunded_tip_cents <= 0) return "paid";
  if (sale.refunded_cents >= sale.total_cents && sale.refunded_tip_cents >= sale.tip_cents) return "refunded";
  return "partially_refunded";
}

/** Lo que todavía se puede reembolsar: lo cobrado menos lo ya devuelto (nunca negativo). */
export function refundable(sale: Refunded): { amountCents: number; tipCents: number } {
  return {
    amountCents: Math.max(0, sale.total_cents - sale.refunded_cents),
    tipCents: Math.max(0, sale.tip_cents - sale.refunded_tip_cents),
  };
}

const isMoney = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= INT32_MAX;

export type RefundError = "amount" | "tip" | "empty" | "reason";

/**
 * Primer problema de un reembolso: importe o propina fuera de lo que queda por devolver,
 * ambos en 0, o motivo vacío, largo o con caracteres de control. null si se puede enviar.
 */
export function refundError(
  sale: Refunded,
  amountCents: number,
  tipCents: number,
  reason: string,
): RefundError | null {
  const left = refundable(sale);
  if (!isMoney(amountCents) || amountCents > left.amountCents) return "amount";
  if (!isMoney(tipCents) || tipCents > left.tipCents) return "tip";
  if (amountCents + tipCents === 0) return "empty";
  const r = reason.trim();
  if (r === "" || r.length > MAX_REASON || CONTROL.test(r)) return "reason";
  return null;
}

/**
 * Alcance del comprobante de gerente de un reembolso: sujeto = la venta, versión = la de la
 * venta cerrada, motivo e importe + propina (lo que ve el gerente). `seen` incluye lo ya
 * reembolsado: si otro reembolso se hace mientras tanto, el comprobante deja de servir. null si
 * el reembolso no es válido.
 */
export function refundScope(
  sale: SaleDetail,
  amountCents: number,
  tipCents: number,
  reason: string,
): ReceiptScope | null {
  if (refundError(sale, amountCents, tipCents, reason) !== null) return null;
  return {
    subject: sale.id,
    version: sale.version,
    reason: reason.trim(),
    seen: JSON.stringify([sale.id, sale.total_cents, sale.tip_cents, sale.refunded_cents, sale.refunded_tip_cents]),
    amountCents: amountCents + tipCents,
  };
}

export type ReceiptTotals = {
  grossCents: number;
  discountCents: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  tipCents: number;
  /** Cambio total entregado en efectivo. */
  changeCents: number;
  /** Suma de los importes de los pagos (sin propina). */
  paidCents: number;
};

/** Cifras del recibo tal como las guardó el cobro (nada se recalcula en el navegador). */
export function receiptTotals(sale: SaleDetail): ReceiptTotals {
  return {
    grossCents: sale.gross_cents,
    discountCents: sale.discount_cents,
    subtotalCents: sale.subtotal_cents,
    taxCents: sale.tax_cents,
    totalCents: sale.total_cents,
    tipCents: sale.tip_cents,
    changeCents: sale.payments.reduce((s, p) => s + p.change_cents, 0),
    paidCents: sale.payments.reduce((s, p) => s + p.amount_cents, 0),
  };
}

/** Folio tecleado: entero de 1 a 2147483647 sin signo ni decimales; null si no sirve. */
export function parseFolio(text: string): number | null {
  const s = text.trim();
  if (!/^\d{1,10}$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= INT32_MAX ? n : null;
}

/** Forma de devolución propuesta: la del primer pago de la venta (efectivo si no hay pagos). */
export function defaultRefundMethod(sale: Pick<SaleDetail, "payments">): PaymentMethod {
  return sale.payments[0]?.method ?? "cash";
}

export type RefundRequestState = { requestId: string; bodyKey: string | null };

/**
 * Identificador del intento de reembolso. El diálogo nace con un `requestId` nuevo y
 * `bodyKey = null`. El primer envío lo usa y fija la huella del cuerpo (`refundFingerprint`); un
 * reintento idéntico (doble clic, fallo de red) conserva el identificador; uno con el cuerpo
 * editado genera uno NUEVO. La base responde `conflict` si un identificador llega con otro cuerpo.
 */
export function nextRefundRequest(
  prev: RefundRequestState,
  bodyKey: string,
  make: () => string,
): RefundRequestState {
  if (prev.bodyKey === null) return { requestId: prev.requestId, bodyKey };
  if (prev.bodyKey === bodyKey) return prev;
  return { requestId: make(), bodyKey };
}

/**
 * Qué hace el diálogo de reembolso tras un resultado fallido. `failed` es AMBIGUO (pudo quedar
 * registrado): se recarga la venta y no se deja enviar nada hasta que esa recarga salga bien y
 * se vean los acumulados (`hold`); si no, editar el importe daría otro `request_id` y la base lo
 * tomaría como OTRO reembolso. `conflict` y `stale` dicen que la venta cambió: se recarga sin
 * bloquear (la base no guardó nada). El resto (`invalid`, `no_open_shift`, ...) no recarga.
 */
export function refundFailurePlan(error: string): { reload: boolean; hold: boolean } {
  if (error === "failed") return { reload: true, hold: true };
  if (error === "conflict" || error === "stale") return { reload: true, hold: false };
  return { reload: false, hold: false };
}

/**
 * Se pedía el PIN del gerente pero el reembolso dejó de ser válido (otra caja reembolsó y el
 * sondeo bajó lo que queda): el diálogo del gerente se cierra con aviso, sin reaparecer solo.
 */
export function refundAuthLost(asking: boolean, scope: ReceiptScope | null): boolean {
  return asking && scope === null;
}
