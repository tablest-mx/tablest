import { fail, mapRpcError, ok, type OrderResult } from "@/lib/orders/errors";
import type { OrderCtx } from "@/lib/orders/service";

// Servicio de los reportes de ventas (0048). Sin imports de servidor: la pantalla, las rutas de
// descarga y las pruebas lo usan con cualquier cliente. Lee SOLO con las funciones de la base
// (`sales_report`, `sales_orders_page`), que exigen `reports.view` en el negocio y que la sucursal
// sea del negocio; aquí se valida la forma de la entrada, se traducen los errores y se arma cada
// respuesta con tipos. Importes siempre en centavos enteros.

/** Mismo contexto que cuentas y turnos: negocio de la sesión y la sucursal elegida. */
export type ReportsCtx = OrderCtx;

export type ReportRange = { from: Date; to: Date };

/** Rango máximo que acepta la base. */
export const MAX_RANGE_DAYS = 400;
/** Filas por página de la lista de cuentas (máximo de la base: 1000). */
export const MAX_PAGE_LIMIT = 1000;

export type PaymentMethod = "cash" | "card" | "transfer";
export const PAYMENT_METHODS: readonly PaymentMethod[] = ["cash", "card", "transfer"];

export type KindTotals = { ordersCount: number; salesCents: number };

export type SummaryReport = {
  timezone: string;
  ordersCount: number;
  grossCents: number;
  promotionsCents: number;
  manualDiscountCents: number;
  /** Canjes de sellos (0059): promociones + manual + canjes = descuento total. */
  rewardsCents: number;
  /** Canjes con importe > 0. */
  rewardsCount: number;
  discountCents: number;
  /** Lo cobrado SIN propina (ya con descuentos). */
  salesCents: number;
  taxCents: number;
  tipsCents: number;
  refundsCount: number;
  refundsCents: number;
  refundsTaxCents: number;
  refundsTipsCents: number;
  /** Ventas − reembolsos del periodo (sin propina). */
  netSalesCents: number;
  netTaxCents: number;
  netTipsCents: number;
  averageTicketCents: number;
  cancelledCount: number;
  byKind: { dineIn: KindTotals; takeout: KindTotals };
};

export type DailyPoint = {
  /** Día local de la sucursal, "YYYY-MM-DD". */
  date: string;
  ordersCount: number;
  salesCents: number;
  taxCents: number;
  discountCents: number;
  tipsCents: number;
  refundsCents: number;
  /** IVA reembolsado ese día (0051). */
  refundsTaxCents: number;
  refundsTipsCents: number;
  netSalesCents: number;
  /** IVA del día menos el reembolsado: lo que suma la tarjeta de IVA (
etTaxCents). */
  netTaxCents: number;
};

export type MethodRow = {
  method: PaymentMethod;
  paymentsCount: number;
  salesCents: number;
  tipsCents: number;
  refundsCount: number;
  refundsCents: number;
  refundsTipsCents: number;
  netSalesCents: number;
  /** Lo que se movió por esa forma de pago (pagos + propinas − reembolsos). */
  collectedCents: number;
};

export type ProductRow = {
  productId: string;
  name: string;
  categoryId: string | null;
  categoryName: string | null;
  qty: number;
  ordersCount: number;
  grossCents: number;
  discountCents: number;
  netCents: number;
  taxCents: number;
};

export type CategoryRow = {
  categoryId: string | null;
  name: string | null;
  qty: number;
  productsCount: number;
  grossCents: number;
  discountCents: number;
  netCents: number;
  taxCents: number;
};

export type StaffRow = {
  membershipId: string;
  displayName: string;
  role: string;
  openedCount: number;
  openedSalesCents: number;
  closedCount: number;
  closedSalesCents: number;
  closedTipsCents: number;
  /** Canjes que hizo (con importe > 0) en las ventas cobradas del periodo (0059). */
  rewardsCount: number;
  rewardsCents: number;
};

export type ShiftMethodCut = {
  salesCents: number;
  tipsCents: number;
  refundsCents: number;
  expectedCents: number;
  countedCents: number | null;
  differenceCents: number | null;
};

export type ShiftCut = {
  shiftId: string;
  openedAt: string;
  closedAt: string;
  openedByName: string | null;
  closedByName: string | null;
  openingCashCents: number;
  cashInCents: number;
  cashOutCents: number;
  salesCount: number;
  refundsCount: number;
  tipsCents: number;
  note: string | null;
  methods: Record<PaymentMethod, ShiftMethodCut>;
};

export type RefundRow = {
  refundId: string;
  createdAt: string;
  createdAtLocal: string;
  orderId: string;
  folio: number | null;
  orderClosedAt: string | null;
  /** Cobro original en hora local de la sucursal ('YYYY-MM-DDTHH24:MI:SS', 0050). */
  orderClosedAtLocal: string | null;
  method: PaymentMethod;
  amountCents: number;
  tipCents: number;
  taxCents: number;
  reason: string | null;
  createdByName: string | null;
  authorizedByName: string | null;
};

export type ReportMap = {
  summary: SummaryReport;
  daily: DailyPoint[];
  methods: MethodRow[];
  products: ProductRow[];
  categories: CategoryRow[];
  staff: StaffRow[];
  shifts: ShiftCut[];
  refunds: RefundRow[];
};
export type ReportKind = keyof ReportMap;
export const REPORT_KINDS: readonly ReportKind[] = [
  "summary",
  "daily",
  "methods",
  "products",
  "categories",
  "staff",
  "shifts",
  "refunds",
];

export type OrderSaleRow = {
  orderId: string;
  folio: number;
  closedAt: string;
  closedAtLocal: string;
  kind: "dine_in" | "takeout";
  tableName: string | null;
  takeoutNumber: number | null;
  customerName: string | null;
  openedByName: string | null;
  closedByName: string | null;
  grossCents: number;
  promotionsCents: number;
  manualDiscountCents: number;
  /** Canjes de sellos de la cuenta (0059). */
  rewardsCents: number;
  discountCents: number;
  totalCents: number;
  taxCents: number;
  subtotalCents: number;
  tipCents: number;
  cashCents: number;
  cardCents: number;
  transferCents: number;
  paymentsCount: number;
  refundsCount: number;
  refundedCents: number;
  refundedTipCents: number;
};

/** Cursor de la página: tal cual lo devuelve la base (el instante conserva sus microsegundos). */
export type OrdersCursor = { closedAt: string; id: string };
export type OrdersPage = { rows: OrderSaleRow[]; next: OrdersCursor | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;

function logFailure(where: string, error: { code?: string; message?: string }) {
  const key = mapRpcError(error);
  if (key === "failed") console.error("reportes: error de base", where, error.code || "sin codigo");
  return fail(key);
}

/** Rango válido para la base: fechas reales, `from < to` y a lo más 400 días. */
function validRange(range: unknown): range is ReportRange {
  if (typeof range !== "object" || range === null) return false;
  const { from, to } = range as Record<string, unknown>;
  if (!(from instanceof Date) || !(to instanceof Date)) return false;
  const a = from.getTime();
  const b = to.getTime();
  return Number.isFinite(a) && Number.isFinite(b) && a < b && b - a <= MAX_RANGE_DAYS * DAY_MS;
}

// ------------------------------------------------------------------ lectura de la respuesta
// Cualquier forma inesperada es `failed` (nunca se muestran cifras a medias).

class Malformed extends Error {}
type J = Record<string, unknown>;

const obj = (v: unknown): J => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Malformed();
  return v as J;
};
const arr = (v: unknown): unknown[] => {
  if (!Array.isArray(v)) throw new Malformed();
  return v;
};
const int = (o: J, key: string): number => {
  const v = o[key];
  if (typeof v !== "number" || !Number.isSafeInteger(v)) throw new Malformed();
  return v;
};
const optInt = (o: J, key: string): number | null => (o[key] == null ? null : int(o, key));
const str = (o: J, key: string): string => {
  const v = o[key];
  if (typeof v !== "string") throw new Malformed();
  return v;
};
const optStr = (o: J, key: string): string | null => {
  const v = o[key];
  if (v == null) return null;
  if (typeof v !== "string") throw new Malformed();
  return v;
};
const method = (o: J, key: string): PaymentMethod => {
  const v = o[key];
  if (v !== "cash" && v !== "card" && v !== "transfer") throw new Malformed();
  return v;
};
const rowsOf = (data: unknown): J[] => arr(obj(data).rows).map(obj);

function parseKind(o: J, key: string): KindTotals {
  const k = obj(o[key]);
  return { ordersCount: int(k, "orders_count"), salesCents: int(k, "sales_cents") };
}

function parseSummary(data: unknown): SummaryReport {
  const o = obj(data);
  const by = obj(o.by_kind);
  return {
    timezone: str(o, "timezone"),
    ordersCount: int(o, "orders_count"),
    grossCents: int(o, "gross_cents"),
    promotionsCents: int(o, "promotions_cents"),
    manualDiscountCents: int(o, "manual_discount_cents"),
    rewardsCents: int(o, "rewards_cents"),
    rewardsCount: int(o, "rewards_count"),
    discountCents: int(o, "discount_cents"),
    salesCents: int(o, "sales_cents"),
    taxCents: int(o, "tax_cents"),
    tipsCents: int(o, "tips_cents"),
    refundsCount: int(o, "refunds_count"),
    refundsCents: int(o, "refunds_cents"),
    refundsTaxCents: int(o, "refunds_tax_cents"),
    refundsTipsCents: int(o, "refunds_tips_cents"),
    netSalesCents: int(o, "net_sales_cents"),
    netTaxCents: int(o, "net_tax_cents"),
    netTipsCents: int(o, "net_tips_cents"),
    averageTicketCents: int(o, "average_ticket_cents"),
    cancelledCount: int(o, "cancelled_count"),
    byKind: { dineIn: parseKind(by, "dine_in"), takeout: parseKind(by, "takeout") },
  };
}

function parseMethodCut(v: unknown): ShiftMethodCut {
  const m = obj(v);
  return {
    salesCents: int(m, "sales_cents"),
    tipsCents: int(m, "tips_cents"),
    refundsCents: int(m, "refunds_cents"),
    expectedCents: int(m, "expected_cents"),
    countedCents: optInt(m, "counted_cents"),
    differenceCents: optInt(m, "difference_cents"),
  };
}

const PARSERS: { [K in ReportKind]: (data: unknown) => ReportMap[K] } = {
  summary: parseSummary,
  daily: (data) =>
    rowsOf(data).map((r) => ({
      date: str(r, "date"),
      ordersCount: int(r, "orders_count"),
      salesCents: int(r, "sales_cents"),
      taxCents: int(r, "tax_cents"),
      discountCents: int(r, "discount_cents"),
      tipsCents: int(r, "tips_cents"),
      refundsCents: int(r, "refunds_cents"),
      refundsTaxCents: int(r, "refunds_tax_cents"),
      refundsTipsCents: int(r, "refunds_tips_cents"),
      netSalesCents: int(r, "net_sales_cents"),
      netTaxCents: int(r, "net_tax_cents"),
    })),
  methods: (data) =>
    rowsOf(data).map((r) => ({
      method: method(r, "method"),
      paymentsCount: int(r, "payments_count"),
      salesCents: int(r, "sales_cents"),
      tipsCents: int(r, "tips_cents"),
      refundsCount: int(r, "refunds_count"),
      refundsCents: int(r, "refunds_cents"),
      refundsTipsCents: int(r, "refunds_tips_cents"),
      netSalesCents: int(r, "net_sales_cents"),
      collectedCents: int(r, "collected_cents"),
    })),
  products: (data) =>
    rowsOf(data).map((r) => ({
      productId: str(r, "product_id"),
      name: str(r, "name"),
      categoryId: optStr(r, "category_id"),
      categoryName: optStr(r, "category_name"),
      qty: int(r, "qty"),
      ordersCount: int(r, "orders_count"),
      grossCents: int(r, "gross_cents"),
      discountCents: int(r, "discount_cents"),
      netCents: int(r, "net_cents"),
      taxCents: int(r, "tax_cents"),
    })),
  categories: (data) =>
    rowsOf(data).map((r) => ({
      categoryId: optStr(r, "category_id"),
      name: optStr(r, "name"),
      qty: int(r, "qty"),
      productsCount: int(r, "products_count"),
      grossCents: int(r, "gross_cents"),
      discountCents: int(r, "discount_cents"),
      netCents: int(r, "net_cents"),
      taxCents: int(r, "tax_cents"),
    })),
  staff: (data) =>
    rowsOf(data).map((r) => ({
      membershipId: str(r, "membership_id"),
      displayName: str(r, "display_name"),
      role: str(r, "role"),
      openedCount: int(r, "opened_count"),
      openedSalesCents: int(r, "opened_sales_cents"),
      closedCount: int(r, "closed_count"),
      closedSalesCents: int(r, "closed_sales_cents"),
      closedTipsCents: int(r, "closed_tips_cents"),
      rewardsCount: int(r, "rewards_count"),
      rewardsCents: int(r, "rewards_cents"),
    })),
  shifts: (data) =>
    rowsOf(data).map((r) => {
      const m = obj(r.methods);
      return {
        shiftId: str(r, "shift_id"),
        openedAt: str(r, "opened_at"),
        closedAt: str(r, "closed_at"),
        openedByName: optStr(r, "opened_by_name"),
        closedByName: optStr(r, "closed_by_name"),
        openingCashCents: int(r, "opening_cash_cents"),
        cashInCents: int(r, "cash_in_cents"),
        cashOutCents: int(r, "cash_out_cents"),
        salesCount: int(r, "sales_count"),
        refundsCount: int(r, "refunds_count"),
        tipsCents: int(r, "tips_cents"),
        note: optStr(r, "note"),
        methods: { cash: parseMethodCut(m.cash), card: parseMethodCut(m.card), transfer: parseMethodCut(m.transfer) },
      };
    }),
  refunds: (data) =>
    rowsOf(data).map((r) => ({
      refundId: str(r, "refund_id"),
      createdAt: str(r, "created_at"),
      createdAtLocal: str(r, "created_at_local"),
      orderId: str(r, "order_id"),
      folio: optInt(r, "folio"),
      orderClosedAt: optStr(r, "order_closed_at"),
      orderClosedAtLocal: optStr(r, "order_closed_at_local"),
      method: method(r, "method"),
      amountCents: int(r, "amount_cents"),
      tipCents: int(r, "tip_cents"),
      taxCents: int(r, "tax_cents"),
      reason: optStr(r, "reason"),
      createdByName: optStr(r, "created_by_name"),
      authorizedByName: optStr(r, "authorized_by_name"),
    })),
};

function parseOrderRow(r: J): OrderSaleRow {
  const kind = r.kind;
  if (kind !== "dine_in" && kind !== "takeout") throw new Malformed();
  return {
    orderId: str(r, "order_id"),
    folio: int(r, "folio"),
    closedAt: str(r, "closed_at"),
    closedAtLocal: str(r, "closed_at_local"),
    kind,
    tableName: optStr(r, "table_name"),
    takeoutNumber: optInt(r, "takeout_number"),
    customerName: optStr(r, "customer_name"),
    openedByName: optStr(r, "opened_by_name"),
    closedByName: optStr(r, "closed_by_name"),
    grossCents: int(r, "gross_cents"),
    promotionsCents: int(r, "promotions_cents"),
    manualDiscountCents: int(r, "manual_discount_cents"),
    rewardsCents: int(r, "rewards_cents"),
    discountCents: int(r, "discount_cents"),
    totalCents: int(r, "total_cents"),
    taxCents: int(r, "tax_cents"),
    subtotalCents: int(r, "subtotal_cents"),
    tipCents: int(r, "tip_cents"),
    cashCents: int(r, "cash_cents"),
    cardCents: int(r, "card_cents"),
    transferCents: int(r, "transfer_cents"),
    paymentsCount: int(r, "payments_count"),
    refundsCount: int(r, "refunds_count"),
    refundedCents: int(r, "refunded_cents"),
    refundedTipCents: int(r, "refunded_tip_cents"),
  };
}

// ------------------------------------------------------------------ llamadas

/**
 * Una sección del reporte de ventas del rango `[from, to)` (límite superior exclusivo; hasta 400
 * días) de la sucursal del contexto. Errores: `invalid` (tipo desconocido o rango vacío, invertido o
 * demasiado largo, sin llegar a la base), `forbidden` (sin `reports.view`, negocio o sucursal ajenos),
 * `failed` (respuesta que no tiene la forma esperada).
 */
export async function getSalesReport<K extends ReportKind>(
  ctx: ReportsCtx,
  kind: K,
  range: ReportRange,
): Promise<OrderResult<ReportMap[K]>> {
  if (typeof kind !== "string" || !Object.hasOwn(PARSERS, kind) || !validRange(range)) return fail("invalid");
  const { data, error } = await ctx.db.rpc("sales_report", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_from: range.from.toISOString(),
    p_to: range.to.toISOString(),
    p_kind: kind,
  });
  if (error) return logFailure("sales_report", error);
  try {
    return ok(PARSERS[kind](data));
  } catch (e) {
    if (e instanceof Malformed) {
      console.error("reportes: respuesta inesperada de sales_report", kind);
      return fail("failed");
    }
    throw e;
  }
}

/**
 * Una página de cuentas cobradas del rango (para el CSV), en orden `(closed_at, id)`, las que van
 * después de `after` (null = desde el principio). `next` es el cursor de la página siguiente (viene
 * lleno cuando la página lo estuvo; la siguiente puede venir vacía). `limit` de 1 a 1000.
 */
export async function listOrdersPage(
  ctx: ReportsCtx,
  range: ReportRange,
  after: OrdersCursor | null,
  limit: number,
): Promise<OrderResult<OrdersPage>> {
  if (!validRange(range) || !Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) return fail("invalid");
  if (
    after !== null &&
    (typeof after !== "object" ||
      typeof after.closedAt !== "string" ||
      Number.isNaN(Date.parse(after.closedAt)) ||
      typeof after.id !== "string" ||
      !UUID.test(after.id))
  ) {
    return fail("invalid");
  }
  const { data, error } = await ctx.db.rpc("sales_orders_page", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_from: range.from.toISOString(),
    p_to: range.to.toISOString(),
    p_after_closed_at: after ? after.closedAt : null,
    p_after_id: after ? after.id : null,
    p_limit: limit,
  });
  if (error) return logFailure("sales_orders_page", error);
  try {
    const o = obj(data);
    const next = o.next == null ? null : obj(o.next);
    return ok({
      rows: arr(o.rows).map((r) => parseOrderRow(obj(r))),
      next: next ? { closedAt: str(next, "closed_at"), id: str(next, "id") } : null,
    });
  } catch (e) {
    if (e instanceof Malformed) {
      console.error("reportes: respuesta inesperada de sales_orders_page");
      return fail("failed");
    }
    throw e;
  }
}
