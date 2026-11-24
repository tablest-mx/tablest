// Series de la gráfica de reportes (puro): cuál de las siete cifras del resumen se dibuja por día,
// su valor en cada barra, el parámetro `?s=` de la URL y la interacción con el puntero y el teclado.
// Los importes siguen en centavos enteros; el redondeo del ticket promedio es el MISMO de la base
// ((ventas + cuentas / 2) / cuentas, enteros), para que la barra y la tarjeta no discrepen.
import { formatCents } from "@/lib/catalog/money";
import type { ChartBucket, ChartGranularity, ReportsLocale } from "./view";
import { chartBuckets, compactMoney } from "./view";
import type { DailyPoint } from "./service";

export const SERIES_KEYS = ["net", "orders", "average", "tax", "tips", "discounts", "refunds"] as const;
export type SeriesKey = (typeof SERIES_KEYS)[number];
export const DEFAULT_SERIES: SeriesKey = "net";

export const isSeriesKey = (v: unknown): v is SeriesKey =>
  typeof v === "string" && (SERIES_KEYS as readonly string[]).includes(v);

/** Serie pedida en `?s=` (o la primera si vienen varias); lo que no vale cae a ventas netas. */
export function parseSeries(raw: string | string[] | undefined): SeriesKey {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return isSeriesKey(v) ? v : DEFAULT_SERIES;
}

/** Todas son dinero salvo las cuentas. */
export const isMoneySeries = (key: SeriesKey) => key !== "orders";

/** Mismo redondeo entero que la base para el ticket promedio. */
const averageOf = (salesCents: number, orders: number) =>
  orders > 0 ? Math.floor((salesCents + Math.floor(orders / 2)) / orders) : 0;

/** Valor de una serie en UN día. */
function dayValue(d: DailyPoint, key: SeriesKey): number {
  switch (key) {
    case "net":
      return d.netSalesCents;
    case "orders":
      return d.ordersCount;
    case "average":
      return averageOf(d.salesCents, d.ordersCount);
    case "tax":
      // IVA neto (cobrado − reembolsado), como la tarjeta del resumen (`net_tax_cents`).
      return d.netTaxCents;
    case "tips":
      return d.tipsCents - d.refundsTipsCents;
    case "discounts":
      return d.discountCents;
    case "refunds":
      return d.refundsCents;
  }
}

/** La serie día por día, en el orden recibido. */
export function seriesFor(daily: DailyPoint[], key: SeriesKey): { date: string; value: number }[] {
  return daily.map((d) => ({ date: d.date, value: dayValue(d, key) }));
}

/** Valor de la serie en un conjunto de días: suma, salvo el ticket promedio (sale de las sumas). */
function valueOfRows(rows: DailyPoint[], key: SeriesKey): number {
  if (key === "average") {
    let sales = 0;
    let orders = 0;
    for (const r of rows) {
      sales += r.salesCents;
      orders += r.ordersCount;
    }
    return averageOf(sales, orders);
  }
  let sum = 0;
  for (const r of rows) sum += dayValue(r, key);
  return sum;
}

/** Total de la serie en todo el periodo (lo que dice la etiqueta de la gráfica). */
export const seriesTotal = (daily: DailyPoint[], key: SeriesKey) => valueOfRows(daily, key);

export type SeriesBucket = ChartBucket & { value: number };

/**
 * Barras de la gráfica para una serie: igual que `chartBuckets` (día, semana o mes según el largo
 * del periodo) pero con el valor de la serie. Las series aditivas conservan su suma; el ticket
 * promedio de una semana o un mes sale de sus ventas y cuentas, no del promedio de promedios.
 */
export function seriesBuckets(
  daily: DailyPoint[],
  key: SeriesKey,
): { granularity: ChartGranularity; buckets: SeriesBucket[] } {
  const { granularity, buckets } = chartBuckets(daily);
  let at = 0;
  return {
    granularity,
    buckets: buckets.map((b) => {
      const rows: DailyPoint[] = [];
      while (at < daily.length && daily[at].date <= b.to) {
        if (daily[at].date >= b.from) rows.push(daily[at]);
        at++;
      }
      return { ...b, value: valueOfRows(rows, key) };
    }),
  };
}

/** Valor completo para mostrar: pesos o entero. */
export function formatSeriesValue(value: number, key: SeriesKey, locale: ReportsLocale): string {
  return isMoneySeries(key) ? formatCents(value, locale) : String(value);
}

/** Valor corto para los ejes y las etiquetas sobre las barras. */
export function compactValue(value: number, key: SeriesKey, locale: ReportsLocale): string {
  return isMoneySeries(key)
    ? compactMoney(value, locale)
    : new Intl.NumberFormat(locale === "es" ? "es-MX" : "en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

/**
 * Dirección con la serie elegida: pone `s=` (o lo quita con `null`) y conserva todo lo demás.
 * Sirve para los enlaces del servidor y para actualizar la barra de direcciones sin recargar.
 */
export function hrefWithSeries(href: string, key: SeriesKey | null): string {
  const url = new URL(href, "http://local.invalid");
  if (key) url.searchParams.set("s", key);
  else url.searchParams.delete("s");
  return `${url.pathname}${url.search}${url.hash}`;
}

// ------------------------------------------------------------------ puntero y teclado

/** Barra bajo el puntero: `x` en píxeles dentro de un área de `width` con `count` barras iguales. */
export function indexAtPosition(x: number, width: number, count: number): number | null {
  if (!(width > 0) || !(count > 0) || !Number.isFinite(x)) return null;
  const i = Math.floor((x / width) * count);
  return Math.min(count - 1, Math.max(0, i));
}

/** Siguiente barra con el teclado: flechas, inicio y fin; nunca se sale del rango. */
export function stepIndex(current: number | null, move: "left" | "right" | "home" | "end", count: number): number | null {
  if (!(count > 0)) return null;
  if (move === "home") return 0;
  if (move === "end") return count - 1;
  if (current === null) return move === "right" ? 0 : count - 1;
  const next = current + (move === "right" ? 1 : -1);
  return Math.min(count - 1, Math.max(0, next));
}
