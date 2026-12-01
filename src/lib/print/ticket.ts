import type { SaleStamps } from "@/lib/customers/types";
import type { OrderDetail, SaleDetail } from "@/lib/orders/service";
import { buildComanda } from "./comanda";
import type { PrintConfig, PrintWidth } from "./config";
import { buildAccount, buildReceipt } from "./receipt";
import { buildTestTicket } from "./test-ticket";
import type { TicketLine, TicketLocale } from "./types";

/** Columnas de texto por ancho de papel: 58 mm → 32, 80 mm → 48. */
export const colsFor = (widthMm: PrintWidth) => (widthMm === 58 ? 32 : 48);

/**
 * Lo que el servidor le pasa a la vista del ticket (serializable): datos ya leídos con la sesión
 * de caja, configuración y rótulo ya traducido. El ticket se arma en el navegador, tras montar,
 * para que las horas salgan en la zona del equipo que imprime y no en la del servidor.
 */
export type TicketPayload = PrintConfig & {
  label: string;
  waiter: string | null;
  /** Logo monocromo (URL firmada) de la cuenta, el recibo y la prueba; la comanda nunca lo lleva. */
  logoUrl?: string | null;
} & (
    | { kind: "comanda"; order: OrderDetail; round: number; reprint?: boolean }
    | { kind: "cuenta"; order: OrderDetail }
    | { kind: "recibo"; sale: SaleDetail; stamps?: SaleStamps | null }
    | { kind: "prueba" }
  );

/** Líneas del ticket, o null si no hay nada que imprimir (ronda sin líneas activas). */
export function buildTicket(
  p: TicketPayload,
  opts: { locale: TicketLocale; now: Date; timeZone?: string },
): TicketLine[] | null {
  const cols = colsFor(p.widthMm);
  const ctx = { label: p.label, waiter: p.waiter, ...opts };
  const cfg = { widthMm: p.widthMm, header: p.header, footer: p.footer, cols };
  if (p.kind === "comanda") return buildComanda(p.order, p.round, { ...ctx, cols, reprint: p.reprint === true });
  if (p.kind === "prueba") return buildTestTicket(cfg, opts);
  if (p.kind === "cuenta") return buildAccount(p.order, cfg, ctx);
  return buildReceipt(p.sale, cfg, { ...ctx, stamps: p.stamps ? { count: p.stamps.stamps, required: p.stamps.required } : null });
}
