import { addPayment, updatePayment, type CheckoutDraft } from "./checkout-state";
import { cashChange, type PaymentInput, type PaymentMethod } from "./payments";

/**
 * Filas del cobro: la activa se muestra completa (campos y teclado) y las demás como una fila
 * compacta (forma de pago, resumen e importe). Aquí solo se decide QUÉ se muestra; los importes
 * siguen entrando al borrador por `updatePayment` y se validan con `validateDraft`, igual que antes.
 */

/**
 * Agrega un pago "Por montos" con la forma de pago ya elegida (botones "+ Efectivo",
 * "+ Terminal", "+ Transferencia"). Es lo mismo que "Agregar pago" y luego tocar la forma de pago:
 * `addPayment` propone lo que falta y `updatePayment` cambia la forma con sus reglas de siempre.
 * Con 20 pagos no hace nada.
 */
export function addPaymentWith(draft: CheckoutDraft, totalCents: number, method: PaymentMethod): CheckoutDraft {
  const added = addPayment(draft, totalCents);
  if (added === draft || added.payments.length === draft.payments.length) return draft;
  const last = added.payments.length - 1;
  return added.payments[last].method === method ? added : updatePayment(added, last, { method });
}

/** Lo que dice la fila compacta debajo de la forma de pago. */
export type RowSummary =
  /** Efectivo con lo recibido: `changeCents` null si no alcanza para importe y propina. */
  | { kind: "cash"; receivedCents: number; changeCents: number | null }
  /** Terminal o transferencia con referencia capturada. */
  | { kind: "reference"; reference: string }
  /** Aún sin lo recibido (efectivo) o sin referencia (terminal o transferencia). */
  | { kind: "capturing" };

export function paymentRowSummary(p: PaymentInput): RowSummary {
  if (p.method === "cash") {
    if (p.receivedCents === null) return { kind: "capturing" };
    return { kind: "cash", receivedCents: p.receivedCents, changeCents: cashChange(p.amountCents, p.tipCents, p.receivedCents) };
  }
  const ref = p.reference?.trim() ?? "";
  return ref === "" ? { kind: "capturing" } : { kind: "reference", reference: ref };
}

/** El campo `${fila}:${campo}` de `setFieldInvalid` pertenece a la fila `index`. */
export function rowHasInvalidField(invalid: ReadonlySet<string>, index: number): boolean {
  const prefix = `${index}:`;
  for (const key of invalid) if (key.startsWith(prefix)) return true;
  return false;
}

/**
 * La fila se muestra completa si es la activa o si tiene un importe que no se entiende: ese texto
 * no está en el borrador y, al plegarla, se perdería sin que el cajero lo viera (y dejaría de
 * bloquear Confirmar).
 */
export function rowExpanded(index: number, activeRow: number, invalid: ReadonlySet<string>): boolean {
  return index === activeRow || rowHasInvalidField(invalid, index);
}
