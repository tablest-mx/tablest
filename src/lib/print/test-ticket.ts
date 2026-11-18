import { formatCents } from "@/lib/catalog/money";
import { formatWhen } from "@/lib/orders/format-when";
import type { PrintConfig } from "./config";
import { LABELS, type TicketCtx, type TicketLine } from "./types";
import { rule, twoCol, wrapText } from "./wrap";

/**
 * Ticket de prueba (y vista previa de Ajustes): encabezado y pie guardados, una regla de columnas
 * con `<` y `>` en los bordes para ver si la impresora corta algo, y un renglón de ejemplo. Puro:
 * la vista previa y la hoja impresa salen de aquí, así que se ven igual.
 */
export function buildTestTicket(
  cfg: PrintConfig & { cols: number },
  ctx: Pick<TicketCtx, "locale" | "now" | "timeZone">,
): TicketLine[] {
  const { cols } = cfg;
  const t = LABELS[ctx.locale];
  const out: TicketLine[] = [];
  const add = (lines: string[], style?: TicketLine["style"], align?: TicketLine["align"]) => {
    for (const text of lines) out.push({ text, ...(style ? { style } : {}), ...(align ? { align } : {}) });
  };

  // "big" se imprime al doble de ancho: se ajusta a la mitad de columnas.
  if (cfg.header.trim()) add(wrapText(cfg.header, Math.max(1, Math.floor(cols / 2))), "big", "center");
  add(wrapText(t.testTitle, cols), "bold", "center");
  add(wrapText(formatWhen(ctx.now.toISOString(), ctx.locale, ctx.timeZone), cols), undefined, "center");
  add([rule(cols)]);
  add(wrapText(t.testWidth(cfg.widthMm, cols), cols), undefined, "center");
  add([`<${"-".repeat(Math.max(0, cols - 2))}>`]);
  add([Array.from({ length: cols }, (_, i) => String((i + 1) % 10)).join("")]);
  add(wrapText(t.testHint, cols));
  add([rule(cols)]);
  add(twoCol(`2x ${t.testItem}`, formatCents(12000, ctx.locale), cols));
  add(twoCol(t.total, formatCents(12000, ctx.locale), cols), "bold");
  if (cfg.footer.trim()) {
    add([rule(cols)]);
    add(wrapText(cfg.footer, cols), undefined, "center");
  }
  return out;
}
