// Exportación CSV de los reportes de ventas (módulo sin imports de servidor: la ruta de descarga y
// las pruebas lo usan con cualquier contexto). Valida los parámetros de la URL (aquí NO se corrige
// nada en silencio: un parámetro malo es 400), arma el periodo en la zona horaria de la sucursal,
// lee con las funciones de la base (las que exigen `reports.view`) y devuelve el archivo.
import type { OrderErrorKey, OrderResult } from "@/lib/orders/errors";
import { fail, ok } from "@/lib/orders/errors";
import { toCsv, csvText, type CsvColumn } from "./csv";
import {
  daysBetween,
  isDateString,
  isTimeZone,
  localDate,
  MAX_CUSTOM_DAYS,
  reportWindow,
  resolvePeriod,
  type PeriodKind,
} from "./periods";
import {
  getSalesReport,
  listOrdersPage,
  MAX_PAGE_LIMIT,
  type DailyPoint,
  type MethodRow,
  type OrderSaleRow,
  type OrdersCursor,
  type ProductRow,
  type RefundRow,
  type ReportsCtx,
} from "./service";

export const EXPORT_KINDS = ["ordenes", "dias", "productos", "pagos", "reembolsos"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];
export type ExportLang = "es" | "en";

/** Tope de filas de una descarga de cuentas; más allá se corta y se avisa. */
export const MAX_EXPORT_ROWS = 50_000;
/** Rango máximo de una descarga, en días (el mismo del rango libre de la pantalla). */
export const MAX_EXPORT_DAYS = MAX_CUSTOM_DAYS;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ExportParams = {
  kind: ExportKind;
  period: PeriodKind;
  /** Día ancla (semana o mes); null = hoy de la sucursal. */
  anchor: string | null;
  custom?: { from: string; to: string };
  lang: ExportLang;
  org: string | null;
  branch: string | null;
};

export const isExportKind = (v: unknown): v is ExportKind =>
  typeof v === "string" && (EXPORT_KINDS as readonly string[]).includes(v);

type Raw = URLSearchParams | Record<string, string | string[] | undefined>;
function get(sp: Raw, key: string): string | undefined {
  if (sp instanceof URLSearchParams) return sp.get(key) ?? undefined;
  const v = sp[key];
  return Array.isArray(v) ? v[0] : v;
}

/**
 * Parámetros de la descarga (`kind`, `p`, `d`, `from`, `to`, `org`, `branch`, `lang`). Estricto:
 * cualquier valor que no valga devuelve `null` (la ruta responde 400). `p` por omisión es semana y
 * `d` por omisión es hoy; el rango libre pide `from` y `to` reales y de a lo más 366 días.
 */
export function parseExportParams(sp: Raw): ExportParams | null {
  const kind = get(sp, "kind");
  if (!isExportKind(kind)) return null;
  const p = get(sp, "p") ?? "week";
  if (p !== "week" && p !== "month" && p !== "custom") return null;
  const d = get(sp, "d");
  if (d !== undefined && !isDateString(d)) return null;
  const lang = get(sp, "lang") ?? "es";
  if (lang !== "es" && lang !== "en") return null;
  const org = get(sp, "org");
  const branch = get(sp, "branch");
  if (org !== undefined && !UUID.test(org)) return null;
  if (branch !== undefined && !UUID.test(branch)) return null;
  let custom: { from: string; to: string } | undefined;
  if (p === "custom") {
    const from = get(sp, "from");
    const to = get(sp, "to");
    if (!isDateString(from) || !isDateString(to)) return null;
    const days = daysBetween(from, to) + 1;
    if (days < 1 || days > MAX_EXPORT_DAYS) return null;
    custom = { from, to };
  }
  return {
    kind,
    period: p,
    anchor: d ?? null,
    custom,
    lang,
    org: org?.toLowerCase() ?? null,
    branch: branch?.toLowerCase() ?? null,
  };
}

/** Nombre del archivo: `ventas-<kind>-<desde>-<hasta>.csv` (solo ASCII seguro). */
export const exportFilename = (kind: ExportKind, fromDate: string, toDate: string) =>
  `ventas-${kind}-${fromDate}-${toDate}.csv`;

// ------------------------------------------------------------------ columnas

type Text = Record<ExportLang, string>;
const t = (es: string, en: string): Text => ({ es, en });
type Col<T> = {
  header: Text;
  value: (row: T, lang: ExportLang) => string | number | null;
  money?: boolean;
  /** Texto escrito por una persona: protegido de la conversión a fecha o número de la hoja. */
  freeText?: boolean;
};

// Mismo término que la pantalla (`reportes.methods`): "Terminal" en es y "Card" en en.
const METHOD: Record<string, Text> = {
  cash: t("Efectivo", "Cash"),
  card: t("Terminal", "Card"),
  transfer: t("Transferencia", "Transfer"),
};

/** Nombre de la forma de pago en el CSV (el mismo de la pantalla). */
export const methodLabel = (method: "cash" | "card" | "transfer", lang: ExportLang) => METHOD[method][lang];
const KIND: Record<string, Text> = {
  dine_in: t("Mesa", "Dine-in"),
  takeout: t("Para llevar", "Takeout"),
};

const ORDER_COLS: Col<OrderSaleRow>[] = [
  { header: t("Folio", "Receipt no."), value: (r) => r.folio },
  { header: t("Fecha y hora (local)", "Date and time (local)"), value: (r) => r.closedAtLocal },
  { header: t("Tipo", "Type"), value: (r, l) => KIND[r.kind][l] },
  { header: t("Mesa", "Table"), value: (r) => r.tableName, freeText: true },
  { header: t("Número para llevar", "Takeout number"), value: (r) => r.takeoutNumber },
  { header: t("Cliente", "Customer"), value: (r) => r.customerName, freeText: true },
  { header: t("Abrió", "Opened by"), value: (r) => r.openedByName, freeText: true },
  { header: t("Cobró", "Charged by"), value: (r) => r.closedByName, freeText: true },
  { header: t("Importe bruto", "Gross amount"), value: (r) => r.grossCents, money: true },
  { header: t("Promociones", "Promotions"), value: (r) => r.promotionsCents, money: true },
  { header: t("Recompensas", "Rewards"), value: (r) => r.rewardsCents, money: true },
  { header: t("Descuento manual", "Manual discount"), value: (r) => r.manualDiscountCents, money: true },
  { header: t("Descuento total", "Total discount"), value: (r) => r.discountCents, money: true },
  { header: t("Venta sin propina", "Sale without tip"), value: (r) => r.totalCents, money: true },
  { header: t("IVA incluido", "VAT included"), value: (r) => r.taxCents, money: true },
  { header: t("Subtotal sin IVA", "Subtotal before VAT"), value: (r) => r.subtotalCents, money: true },
  { header: t("Propina", "Tip"), value: (r) => r.tipCents, money: true },
  { header: t("Pagado en efectivo", "Paid in cash"), value: (r) => r.cashCents, money: true },
  { header: t("Pagado con terminal", "Paid by card"), value: (r) => r.cardCents, money: true },
  { header: t("Pagado por transferencia", "Paid by transfer"), value: (r) => r.transferCents, money: true },
  { header: t("Número de pagos", "Number of payments"), value: (r) => r.paymentsCount },
  { header: t("Número de reembolsos", "Number of refunds"), value: (r) => r.refundsCount },
  { header: t("Reembolsado", "Refunded"), value: (r) => r.refundedCents, money: true },
  { header: t("Propina reembolsada", "Tip refunded"), value: (r) => r.refundedTipCents, money: true },
];

const DAY_COLS: Col<DailyPoint>[] = [
  { header: t("Fecha", "Date"), value: (r) => r.date },
  { header: t("Cuentas", "Orders"), value: (r) => r.ordersCount },
  { header: t("Ventas", "Sales"), value: (r) => r.salesCents, money: true },
  { header: t("IVA incluido", "VAT included"), value: (r) => r.taxCents, money: true },
  { header: t("Descuentos", "Discounts"), value: (r) => r.discountCents, money: true },
  { header: t("Propinas", "Tips"), value: (r) => r.tipsCents, money: true },
  { header: t("Reembolsos", "Refunds"), value: (r) => r.refundsCents, money: true },
  { header: t("Propina reembolsada", "Tip refunded"), value: (r) => r.refundsTipsCents, money: true },
  { header: t("Ventas netas", "Net sales"), value: (r) => r.netSalesCents, money: true },
];

const PRODUCT_COLS: Col<ProductRow>[] = [
  { header: t("Producto", "Product"), value: (r) => r.name, freeText: true },
  { header: t("Categoría", "Category"), value: (r) => r.categoryName, freeText: true },
  { header: t("Cantidad", "Quantity"), value: (r) => r.qty },
  { header: t("Cuentas", "Orders"), value: (r) => r.ordersCount },
  { header: t("Importe bruto", "Gross amount"), value: (r) => r.grossCents, money: true },
  { header: t("Descuentos", "Discounts"), value: (r) => r.discountCents, money: true },
  { header: t("Importe neto", "Net amount"), value: (r) => r.netCents, money: true },
  { header: t("IVA incluido", "VAT included"), value: (r) => r.taxCents, money: true },
];

const METHOD_COLS: Col<MethodRow>[] = [
  { header: t("Forma de pago", "Payment method"), value: (r, l) => METHOD[r.method][l] },
  { header: t("Pagos", "Payments"), value: (r) => r.paymentsCount },
  { header: t("Ventas", "Sales"), value: (r) => r.salesCents, money: true },
  { header: t("Propinas", "Tips"), value: (r) => r.tipsCents, money: true },
  { header: t("Reembolsos (cantidad)", "Refunds (count)"), value: (r) => r.refundsCount },
  { header: t("Reembolsos", "Refunds"), value: (r) => r.refundsCents, money: true },
  { header: t("Propina reembolsada", "Tip refunded"), value: (r) => r.refundsTipsCents, money: true },
  { header: t("Ventas netas", "Net sales"), value: (r) => r.netSalesCents, money: true },
  { header: t("Total movido", "Total collected"), value: (r) => r.collectedCents, money: true },
];

const REFUND_COLS: Col<RefundRow>[] = [
  { header: t("Fecha y hora (local)", "Date and time (local)"), value: (r) => r.createdAtLocal },
  { header: t("Folio", "Receipt no."), value: (r) => r.folio },
  { header: t("Forma de pago", "Payment method"), value: (r, l) => METHOD[r.method][l] },
  { header: t("Importe", "Amount"), value: (r) => r.amountCents, money: true },
  { header: t("Propina", "Tip"), value: (r) => r.tipCents, money: true },
  { header: t("IVA incluido", "VAT included"), value: (r) => r.taxCents, money: true },
  { header: t("Motivo", "Reason"), value: (r) => r.reason, freeText: true },
  { header: t("Hizo el reembolso", "Refunded by"), value: (r) => r.createdByName, freeText: true },
  { header: t("Autorizó", "Authorized by"), value: (r) => r.authorizedByName, freeText: true },
  { header: t("Cobro original (local)", "Original sale (local)"), value: (r) => r.orderClosedAtLocal },
];

function columnsFor<T>(cols: Col<T>[], lang: ExportLang): CsvColumn<T>[] {
  return cols.map((c) => ({
    header: c.header[lang],
    value: (r: T) => c.value(r, lang),
    money: c.money,
    freeText: c.freeText,
  }));
}

const NOTE_TRUNCATED: Text = t(
  "AVISO: el archivo se cortó en {n} cuentas; reduce el periodo para descargar todo.",
  "NOTICE: the file was cut at {n} orders; narrow the period to download everything.",
);

/** ¿La descarga de cuentas de un periodo con `ordersCount` cuentas se cortaría? (aviso en pantalla) */
export const exportWillTruncate = (ordersCount: number, maxRows = MAX_EXPORT_ROWS) => ordersCount > maxRows;

/** CSV de las cuentas cobradas. `truncated` pone el aviso como PRIMERA línea del archivo. */
export function ordersCsv(rows: OrderSaleRow[], lang: ExportLang, truncated = false): string {
  return withNote(toCsv(columnsFor(ORDER_COLS, lang), rows), truncated, lang, rows.length);
}
export const dailyCsv = (rows: DailyPoint[], lang: ExportLang) => toCsv(columnsFor(DAY_COLS, lang), rows);
export const productsCsv = (rows: ProductRow[], lang: ExportLang) => toCsv(columnsFor(PRODUCT_COLS, lang), rows);
export const methodsCsv = (rows: MethodRow[], lang: ExportLang) => toCsv(columnsFor(METHOD_COLS, lang), rows);
export const refundsCsv = (rows: RefundRow[], lang: ExportLang) => toCsv(columnsFor(REFUND_COLS, lang), rows);

function withNote(csv: string, truncated: boolean, lang: ExportLang, n: number): string {
  if (!truncated) return csv;
  // El aviso va arriba, donde se ve al abrir el archivo (después del BOM y antes del encabezado).
  const BOM = "\uFEFF";
  const body = csv.startsWith(BOM) ? csv.slice(BOM.length) : csv;
  return `${BOM}${csvText(NOTE_TRUNCATED[lang].replace("{n}", String(n)))}\r\n${body}`;
}

// ------------------------------------------------------------------ armado del archivo

export type ExportFile = { csv: string; filename: string; truncated: boolean };

async function branchTimezone(ctx: ReportsCtx): Promise<string | null> {
  const r = await ctx.db
    .from("branches")
    .select("timezone")
    .eq("org_id", ctx.orgId)
    .eq("id", ctx.branchId)
    .maybeSingle<{ timezone: string }>();
  if (r.error) return null;
  return r.data && isTimeZone(r.data.timezone) ? r.data.timezone : null;
}

/** Todas las cuentas del rango, de a 1000, hasta `maxRows`. */
async function allOrders(
  ctx: ReportsCtx,
  range: { from: Date; to: Date },
  maxRows: number,
): Promise<OrderResult<{ rows: OrderSaleRow[]; truncated: boolean }>> {
  const rows: OrderSaleRow[] = [];
  let cursor: OrdersCursor | null = null;
  for (;;) {
    const page: Awaited<ReturnType<typeof listOrdersPage>> = await listOrdersPage(
      ctx,
      range,
      cursor,
      Math.min(MAX_PAGE_LIMIT, maxRows - rows.length + 1),
    );
    if (!page.ok) return page;
    rows.push(...page.data.rows);
    if (rows.length > maxRows) return ok({ rows: rows.slice(0, maxRows), truncated: true });
    if (!page.data.next) return ok({ rows, truncated: false });
    cursor = page.data.next;
  }
}

/**
 * El archivo CSV de `params` para la sucursal del contexto (la sesión ya fue comprobada por quien
 * llama; la base vuelve a exigir `reports.view` en cada lectura). Errores: `invalid` (periodo que
 * no se puede armar o rango fuera de límites), `not_found` (la sucursal no existe), `forbidden`,
 * `failed`.
 */
export async function buildExportFile(
  ctx: ReportsCtx,
  params: ExportParams,
  now: Date,
  maxRows = MAX_EXPORT_ROWS,
): Promise<OrderResult<ExportFile>> {
  const tz = await branchTimezone(ctx);
  if (!tz) return fail("not_found");
  let period;
  try {
    period = resolvePeriod(params.period, params.anchor ?? localDate(now, tz), tz, params.custom);
  } catch {
    return fail("invalid");
  }
  if (daysBetween(period.fromDate, period.toDate) + 1 > MAX_EXPORT_DAYS) return fail("invalid");
  // Mismo límite que la pantalla: min(fin del periodo, `now`), fijo para todas las páginas.
  const range = reportWindow(period, now).current;
  const filename = exportFilename(params.kind, period.fromDate, period.toDate);
  const { lang } = params;

  if (params.kind === "ordenes") {
    const r = await allOrders(ctx, range, maxRows);
    if (!r.ok) return r;
    return ok({ csv: ordersCsv(r.data.rows, lang, r.data.truncated), filename, truncated: r.data.truncated });
  }
  const file = (csv: string) => ok({ csv, filename, truncated: false });
  if (params.kind === "dias") {
    const r = await getSalesReport(ctx, "daily", range);
    return r.ok ? file(dailyCsv(r.data, lang)) : r;
  }
  if (params.kind === "productos") {
    const r = await getSalesReport(ctx, "products", range);
    return r.ok ? file(productsCsv(r.data, lang)) : r;
  }
  if (params.kind === "pagos") {
    const r = await getSalesReport(ctx, "methods", range);
    return r.ok ? file(methodsCsv(r.data, lang)) : r;
  }
  const r = await getSalesReport(ctx, "refunds", range);
  return r.ok ? file(refundsCsv(r.data, lang)) : r;
}

// ------------------------------------------------------------------ respuesta HTTP

const STATUS: Partial<Record<OrderErrorKey, number>> = {
  unauthenticated: 401,
  forbidden: 403,
  invalid: 400,
  no_device: 400,
  not_found: 404,
};

const plain = (status: number, body: string) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });

/**
 * Atiende una descarga: valida la URL, pide el contexto (sesión de dueño o gerente con
 * `reports.view`) y devuelve el CSV. Sin sesión o permiso: 401/403 con texto fijo y NINGÚN dato.
 */
export async function handleExportRequest(
  url: URL,
  getCtx: (org: string | null, branch: string | null) => Promise<OrderResult<ReportsCtx>>,
  opts: { now?: Date; maxRows?: number } = {},
): Promise<Response> {
  const params = parseExportParams(url.searchParams);
  if (!params) return plain(400, "invalid");
  const ctx = await getCtx(params.org, params.branch);
  if (!ctx.ok) return plain(STATUS[ctx.error] ?? 500, ctx.error === "unauthenticated" || ctx.error === "forbidden" ? ctx.error : "error");
  const file = await buildExportFile(ctx.data, params, opts.now ?? new Date(), opts.maxRows);
  if (!file.ok) return plain(STATUS[file.error] ?? 500, STATUS[file.error] ? file.error : "error");
  const headers: Record<string, string> = {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${file.data.filename}"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (file.data.truncated) headers["X-Truncated"] = "1";
  return new Response(file.data.csv, { status: 200, headers });
}

// ------------------------------------------------------------------ enlaces de la pantalla

/** Dirección de descarga para el periodo que se está viendo (mismos parámetros que la pantalla). */
export function exportHref(
  kind: ExportKind,
  org: string,
  branch: string,
  period: { kind: PeriodKind; anchor: string; custom?: { from: string; to: string } },
  lang: ExportLang,
  base = "/reportes/export",
): string {
  const q = new URLSearchParams();
  q.set("kind", kind);
  q.set("org", org);
  q.set("branch", branch);
  q.set("p", period.kind);
  if (period.kind === "custom" && period.custom) {
    q.set("from", period.custom.from);
    q.set("to", period.custom.to);
  } else {
    q.set("d", period.anchor);
  }
  q.set("lang", lang);
  return `${base}?${q.toString()}`;
}
