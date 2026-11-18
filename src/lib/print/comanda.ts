import { formatWhen } from "@/lib/orders/format-when";
import type { OrderDetail } from "@/lib/orders/service";
import { LABELS, type ComandaCtx, type TicketLine } from "./types";
import { hang, rule, twoCol, wrapText } from "./wrap";

/**
 * Comanda de cocina de UNA ronda: solo líneas activas de esa ronda, en el orden de la cuenta, con
 * cantidad, opciones y nota; sin precios. `null` si la ronda no tiene líneas activas (no se imprime).
 */
export function buildComanda(order: OrderDetail, round: number, ctx: ComandaCtx): TicketLine[] | null {
  const items = order.lines.filter((l) => l.status === "active" && l.round === round);
  if (items.length === 0) return null;

  const { cols } = ctx;
  const t = LABELS[ctx.locale];
  const out: TicketLine[] = [];
  const add = (lines: string[], style?: TicketLine["style"], align?: TicketLine["align"]) => {
    for (const text of lines) out.push({ text, ...(style ? { style } : {}), ...(align ? { align } : {}) });
  };

  // "big" se imprime al doble de ancho: se ajusta a la mitad de columnas.
  add(wrapText(ctx.label, Math.max(1, Math.floor(cols / 2))), "big", "center");
  add(twoCol(t.round(round), formatWhen(ctx.now.toISOString(), ctx.locale, ctx.timeZone), cols), "bold");
  if (ctx.waiter?.trim()) add(hang(`${t.waiter}: `, ctx.waiter, cols));
  add([rule(cols)]);
  for (const l of items) {
    add(hang(`${l.qty}x `, l.name_snapshot, cols), "bold");
    for (const m of l.modifiers) add(hang("  + ", m.name_snapshot, cols, "    "));
    if (l.note?.trim()) add(hang(`  * ${t.note}: `, l.note, cols, "    "));
  }
  add([rule(cols)]);
  return out;
}
