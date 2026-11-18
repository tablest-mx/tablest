import type { OrderDetail, SaleDetail } from "@/lib/orders/service";

// Limpieza de los textos que llegan al ticket (Impresión, revisión). Pura. Los textos que teclea
// el personal o el cliente (producto, opción, nota, cliente, motivo, referencia, mesa, mesero)
// pueden traer caracteres que voltean la dirección del texto o no se ven: en papel podrían
// disfrazar lo que dice un renglón. Se limpian ANTES de medir y ajustar (`wrap.ts`).

/** Saltos y tabuladores: se vuelven espacio (el ajuste los colapsa). */
const BREAKS = /[\u{9}-\u{D}\u{85}\u{2028}\u{2029}]/gu;
/** Controles C0/C1, ancho cero y marcas (U+200B–200F), incrustación (U+202A–202E) y aislamiento (U+2066–2069). */
const STRIP = /[\u{0}-\u{1F}\u{7F}-\u{9F}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu;

export function cleanTicketText(text: string): string {
  return text.replace(BREAKS, " ").replace(STRIP, "");
}

const opt = (s: string | null) => (s === null ? null : cleanTicketText(s));

/** Copia de la cuenta con los textos del ticket limpios (las cifras no cambian). */
export function cleanOrder<T extends OrderDetail>(order: T): T {
  return {
    ...order,
    customer_name: opt(order.customer_name),
    lines: order.lines.map((l) => ({
      ...l,
      name_snapshot: cleanTicketText(l.name_snapshot),
      note: opt(l.note),
      modifiers: l.modifiers.map((m) => ({ ...m, name_snapshot: cleanTicketText(m.name_snapshot) })),
    })),
    adjustments: order.adjustments.map((a) => ({ ...a, name: opt(a.name), reason: opt(a.reason) })),
  };
}

/** Copia de la venta con los textos del ticket limpios (pagos y reembolsos incluidos). */
export function cleanSale(sale: SaleDetail): SaleDetail {
  const s = cleanOrder(sale);
  return {
    ...s,
    payments: s.payments.map((p) => ({ ...p, reference: opt(p.reference) })),
    refunds: s.refunds.map((r) => ({ ...r, reason: cleanTicketText(r.reason) })),
  };
}

/** Rótulo y mesero del contexto, limpios. */
export function cleanCtx<C extends { label: string; waiter?: string | null }>(ctx: C): C {
  return { ...ctx, label: cleanTicketText(ctx.label), waiter: ctx.waiter == null ? ctx.waiter : cleanTicketText(ctx.waiter) };
}
