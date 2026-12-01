import { formatCents } from "@/lib/catalog/money";
import { manualDiscount, visiblePromotions, visibleRewards } from "@/lib/orders/account-state";
import { formatWhen } from "@/lib/orders/format-when";
import { receiptTotals } from "@/lib/orders/sale-view";
import type { OrderDetail, SaleDetail } from "@/lib/orders/service";
import { cleanCtx, cleanOrder, cleanSale } from "./clean";
import type { PrintConfig } from "./config";
import { LABELS, type TicketCtx, type TicketLine } from "./types";
import { hang, rule, twoCol, wrapText } from "./wrap";

type Cfg = PrintConfig & { cols: number };

/** Constructor de líneas con las columnas, el idioma y el formato de dinero ya fijos. */
function sheet(cols: number, ctx: TicketCtx) {
  const t = LABELS[ctx.locale];
  const out: TicketLine[] = [];
  const add = (lines: string[], style?: TicketLine["style"], align?: TicketLine["align"]) => {
    for (const text of lines) out.push({ text, ...(style ? { style } : {}), ...(align ? { align } : {}) });
  };
  const money = (cents: number) => formatCents(cents, ctx.locale);
  const when = (iso: string) => formatWhen(iso, ctx.locale, ctx.timeZone);
  /** Renglón texto + importe (el importe se ajusta a la derecha). */
  const row = (left: string, right: string, style?: TicketLine["style"]) => add(twoCol(left, right, cols), style);
  /** Encabezado del negocio y mesa, centrados; "big" a media columna. */
  const head = (header: string, label: string) => {
    if (header.trim()) add(wrapText(header, Math.max(1, Math.floor(cols / 2))), "big", "center");
    add(wrapText(label, cols), "bold", "center");
  };
  const footer = (text: string) => {
    if (text.trim()) {
      add([rule(cols)]);
      add(wrapText(text, cols), undefined, "center");
    }
  };
  return { t, out, add, money, when, row, head, footer, rule: () => add([rule(cols)]) };
}

type Sheet = ReturnType<typeof sheet>;

/** Líneas activas con sus opciones y nota, más promociones y descuento manual. */
function body(s: Sheet, order: OrderDetail, cols: number) {
  const { t, add, row, money } = s;
  for (const l of order.lines.filter((x) => x.status === "active")) {
    row(`${l.qty}x ${l.name_snapshot}`, money(l.line_total_cents));
    for (const m of l.modifiers) add(hang("  + ", m.name_snapshot, cols, "    "));
    if (l.note?.trim()) add(hang(`  * ${t.note}: `, l.note, cols, "    "));
  }
  const promos = visiblePromotions(order);
  const manual = manualDiscount(order);
  const rewards = visibleRewards(order).filter((a) => a.amount_cents > 0);
  if (promos.length > 0 || rewards.length > 0 || manual) {
    s.rule();
    for (const a of promos) row(a.name ?? t.discount, `-${money(a.amount_cents)}`);
    for (const a of rewards) row(`${t.reward}: ${a.name ?? ""}`, `-${money(a.amount_cents)}`);
    if (manual) {
      row(t.discount, `-${money(manual.amount_cents)}`);
      if (manual.reason?.trim()) add(hang(`  ${t.reason}: `, manual.reason, cols, "    "));
    }
  }
}

/** Importe, descuento, subtotal, IVA y total tal como los guardó la cuenta. */
function totals(s: Sheet, order: OrderDetail) {
  const { t, row, money } = s;
  s.rule();
  if (order.discount_cents > 0) {
    row(t.gross, money(order.gross_cents));
    row(t.discount, `-${money(order.discount_cents)}`);
  }
  row(t.subtotal, money(order.subtotal_cents));
  row(t.tax, money(order.tax_cents));
  row(t.total, money(order.total_cents), "bold");
}

/** Cuenta del cliente (precuenta): líneas activas, totales, encabezado y pie del negocio. */
export function buildAccount(rawOrder: OrderDetail, cfg: Cfg, rawCtx: TicketCtx): TicketLine[] {
  const order = cleanOrder(rawOrder);
  const ctx = cleanCtx(rawCtx);
  const s = sheet(cfg.cols, ctx);
  s.head(cfg.header, ctx.label);
  s.add([s.t.account, s.when(ctx.now.toISOString())], "bold", "center");
  s.rule();
  body(s, order, cfg.cols);
  totals(s, order);
  s.footer(cfg.footer);
  return s.out;
}

/**
 * Recibo de una venta cobrada. Todas las cifras son las que guardó el cobro (`receiptTotals`); la
 * fecha es la del cobro, así que reimprimirlo da el mismo texto (salvo reembolsos nuevos). Los
 * textos se limpian antes de ajustar (`clean.ts`).
 */
export function buildReceipt(rawSale: SaleDetail, cfg: Cfg, rawCtx: TicketCtx): TicketLine[] {
  const sale = cleanSale(rawSale);
  const ctx = cleanCtx(rawCtx);
  const s = sheet(cfg.cols, ctx);
  const { t, add, row, money } = s;
  const tot = receiptTotals(sale);
  s.head(cfg.header, ctx.label);
  add([`${t.folio} #${sale.folio}`], "bold", "center");
  add([s.when(sale.closed_at)], undefined, "center");
  // Para llevar, el rótulo (`takeoutLabel`) ya trae al cliente: no se repite.
  const takeout = sale.kind === "takeout" || sale.table_id === null;
  if (!takeout && sale.customer_name?.trim()) add(hang(`${t.customer}: `, sale.customer_name, cfg.cols));
  s.rule();
  body(s, sale, cfg.cols);
  totals(s, sale);
  if (tot.tipCents > 0) {
    row(t.tip, money(tot.tipCents));
    row(t.grandTotal, money(tot.totalCents + tot.tipCents), "bold");
  }

  if (sale.payments.length > 0) {
    s.rule();
    add([t.payments], "bold");
    for (const p of sale.payments) {
      row(t.methods[p.method], money(p.amount_cents));
      if (p.tip_cents > 0) row(`  ${t.tip}`, money(p.tip_cents));
      if (p.received_cents !== null) row(`  ${t.received}`, money(p.received_cents));
      if (p.reference?.trim()) add(hang(`  ${t.reference}: `, p.reference, cfg.cols, "    "));
    }
    if (tot.changeCents > 0) row(t.change, money(tot.changeCents), "bold");
  }

  if (sale.refunds.length > 0) {
    s.rule();
    add([t.refunds], "bold");
    for (const r of sale.refunds) {
      row(`${t.methods[r.method]} ${s.when(r.created_at)}`, `-${money(r.amount_cents)}`);
      if (r.tip_cents > 0) row(`  ${t.tip}`, `-${money(r.tip_cents)}`);
      add(hang(`  ${t.reason}: `, r.reason, cfg.cols, "    "));
    }
    row(t.refunded, `-${money(sale.refunded_cents)}`, "bold");
    if (sale.refunded_tip_cents > 0) row(t.refundedTip, `-${money(sale.refunded_tip_cents)}`);
  }

  if (ctx.stamps) {
    s.rule();
    add([t.stamps(ctx.stamps.count, ctx.stamps.required)], "bold", "center");
    if (ctx.stamps.count >= ctx.stamps.required) add([t.rewardReady], undefined, "center");
  }

  s.footer(cfg.footer);
  return s.out;
}
