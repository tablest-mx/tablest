// Lógica pura de la pantalla /reportes: parámetros de la URL, deltas contra el periodo anterior,
// escala de la gráfica por día y etiquetas de ejes y fechas. Sin React ni servidor: se prueba sola.
// Los importes siguen en centavos enteros; el redondeo de aquí es SOLO para mostrar.
import { deltaPercent } from "./format";
import {
  daysBetween,
  isDateString,
  MAX_CUSTOM_DAYS,
  mondayOf,
  type PeriodKind,
} from "./periods";
import type { SeriesKey } from "./series";
import type { DailyPoint, SummaryReport } from "./service";

export type ReportsLocale = "es" | "en";
const tag = (locale: ReportsLocale) => (locale === "es" ? "es-MX" : "en-US");

// ------------------------------------------------------------------ parámetros de la URL

export type PeriodParams = { kind: PeriodKind; anchor: string; custom?: { from: string; to: string } };

type RawParam = string | string[] | undefined;
const one = (v: RawParam) => (Array.isArray(v) ? v[0] : v);

/**
 * Periodo pedido en la URL (`?p=week|month|custom&d=YYYY-MM-DD` y, para rango libre, `&from=&to=`).
 * Lo que no vale (tipo desconocido, fecha inexistente, rango invertido o de más de 366 días) cae a
 * la semana de `today` (día local de la sucursal): la URL nunca rompe la pantalla.
 */
export function parsePeriodParams(
  sp: { p?: RawParam; d?: RawParam; from?: RawParam; to?: RawParam },
  today: string,
): PeriodParams {
  const p = one(sp.p);
  const d = one(sp.d);
  const anchor = isDateString(d) ? d : today;
  if (p === "month") return { kind: "month", anchor };
  if (p === "custom") {
    const from = one(sp.from);
    const to = one(sp.to);
    if (isDateString(from) && isDateString(to)) {
      const days = daysBetween(from, to) + 1;
      if (days >= 1 && days <= MAX_CUSTOM_DAYS) return { kind: "custom", anchor: to, custom: { from, to } };
    }
    return { kind: "week", anchor: today };
  }
  return { kind: "week", anchor };
}

/** Dirección de la pantalla para un periodo (conserva negocio y sucursal y, si se pide, la serie `?s=`). */
export function reportHref(
  org: string,
  branch: string | null,
  params: PeriodParams,
  base = "/reportes",
  series?: SeriesKey,
): string {
  const q = new URLSearchParams();
  q.set("org", org);
  if (branch) q.set("branch", branch);
  q.set("p", params.kind);
  if (params.kind === "custom" && params.custom) {
    q.set("from", params.custom.from);
    q.set("to", params.custom.to);
  } else {
    q.set("d", params.anchor);
  }
  if (series) q.set("s", series);
  return `${base}?${q.toString()}`;
}

/** ¿Hay un periodo siguiente que ver? Solo si el actual ya terminó (nunca se navega al futuro). */
export const hasNextPeriod = (toDate: string, today: string) => toDate < today;

// ------------------------------------------------------------------ deltas

export type DeltaDirection = "up" | "down" | "flat" | "none";
export type DeltaTone = "good" | "bad" | "neutral";
export type DeltaView = {
  direction: DeltaDirection;
  /** Cambio absoluto entero (para mostrar), tope 999. */
  percent: number;
  /** Texto con flecha además del color: "▲ 12 %", "▼ 5 %", "= 0 %"; vacío si no hay base. */
  text: string;
  tone: DeltaTone;
};

/**
 * Cómo mostrar el cambio de `current` contra `previous`. `higherIsBetter`: true (ventas), false
 * (reembolsos, descuentos: subir es "malo") o null (neutral, sin juicio). Sin base (anterior en 0)
 * no hay porcentaje: `direction: "none"` y la pantalla lo dice con palabras.
 */
export function formatDelta(
  current: number,
  previous: number,
  higherIsBetter: boolean | null,
  locale: ReportsLocale,
): DeltaView {
  const pct = deltaPercent(current, previous);
  if (pct === null) return { direction: "none", percent: 0, text: "", tone: "neutral" };
  const whole = Math.round(Math.abs(pct));
  const percent = Math.min(whole, 999);
  const shown = whole > 999 ? "999+" : String(percent);
  const unit = locale === "es" ? `${shown} %` : `${shown}%`;
  if (whole === 0) return { direction: "flat", percent: 0, text: `= ${unit}`, tone: "neutral" };
  const up = pct > 0;
  const tone: DeltaTone = higherIsBetter === null ? "neutral" : up === higherIsBetter ? "good" : "bad";
  return { direction: up ? "up" : "down", percent, text: `${up ? "▲" : "▼"} ${unit}`, tone };
}

/** Las tarjetas del resumen son las mismas siete series de la gráfica. */
export type SummaryCardKey = SeriesKey;
export type SummaryCard = {
  key: SummaryCardKey;
  /** Centavos (`money`) o cantidad (cuentas). */
  value: number;
  money: boolean;
  previous: number;
  delta: DeltaView;
};

const summaryZero = () => ({ netSalesCents: 0, ordersCount: 0, averageTicketCents: 0, netTaxCents: 0, netTipsCents: 0, discountCents: 0, refundsCents: 0 });

/** Las tarjetas del resumen, con su comparación contra el periodo anterior. */
export function summaryCards(cur: SummaryReport, prev: SummaryReport | null, locale: ReportsLocale): SummaryCard[] {
  const before = prev ?? summaryZero();
  const card = (
    key: SummaryCardKey,
    value: number,
    previous: number,
    higherIsBetter: boolean | null,
    money = true,
  ): SummaryCard => ({ key, value, money, previous, delta: formatDelta(value, previous, higherIsBetter, locale) });
  return [
    card("net", cur.netSalesCents, before.netSalesCents, true),
    card("orders", cur.ordersCount, before.ordersCount, true, false),
    card("average", cur.averageTicketCents, before.averageTicketCents, true),
    card("tax", cur.netTaxCents, before.netTaxCents, null),
    card("tips", cur.netTipsCents, before.netTipsCents, null),
    card("discounts", cur.discountCents, before.discountCents, null),
    card("refunds", cur.refundsCents, before.refundsCents, false),
  ];
}

/**
 * Clave (bajo `reportes.summary`) del rótulo de la comparación: si el periodo sigue en curso se
 * compara contra el mismo tramo del anterior y se dice en pantalla; si ya terminó, null.
 */
export const comparisonNoteKey = (kind: PeriodKind, partial: boolean): `partial.${PeriodKind}` | null =>
  partial ? `partial.${kind}` : null;

/** ¿El periodo no tiene movimiento (ni ventas ni reembolsos)? Pantalla de "sin ventas". */
export const isEmptySummary = (s: SummaryReport) => s.ordersCount === 0 && s.refundsCount === 0;

// ------------------------------------------------------------------ gráfica por día

/** Redondea hacia arriba a 1, 2 o 5 por potencia de diez (importes enteros). */
export function niceCeil(x: number): number {
  if (!(x > 0)) return 0;
  const pow = 10 ** Math.floor(Math.log10(x));
  const f = x / pow;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return nice * pow;
}

export type Bar = {
  /** Distancia desde el fondo de la gráfica, 0 a 100. */
  bottomPct: number;
  heightPct: number;
  negative: boolean;
};
export type BarLayout = {
  bars: Bar[];
  /** Posición de la línea del cero, 0 a 100 desde el fondo. */
  zeroPct: number;
  /** Líneas de referencia: valor (centavos) y posición. */
  ticks: { value: number; pct: number }[];
};

/** Alto mínimo visible de una barra que no es cero (para que un día con poca venta no desaparezca). */
const MIN_BAR_PCT = 1.5;

/**
 * Escala de la gráfica. La base es SIEMPRE el cero (nunca el mínimo): un día en cero mide 0 y un
 * día con reembolsos mayores que sus ventas baja de la línea del cero. El tope se redondea a un
 * número "bonito" para que las líneas de referencia sean legibles.
 */
export function barLayout(values: number[]): BarLayout {
  const top = niceCeil(Math.max(0, ...values));
  const bottom = -niceCeil(Math.max(0, ...values.map((v) => -v)));
  const domain = top - bottom;
  if (domain === 0) {
    return {
      bars: values.map(() => ({ bottomPct: 0, heightPct: 0, negative: false })),
      zeroPct: 0,
      ticks: [{ value: 0, pct: 0 }],
    };
  }
  const zeroPct = (-bottom / domain) * 100;
  const bars = values.map((v): Bar => {
    if (v === 0) return { bottomPct: zeroPct, heightPct: 0, negative: false };
    const h = Math.max((Math.abs(v) / domain) * 100, MIN_BAR_PCT);
    return v > 0
      ? { bottomPct: zeroPct, heightPct: h, negative: false }
      : { bottomPct: zeroPct - h, heightPct: h, negative: true };
  });
  const ticks = [{ value: 0, pct: zeroPct }];
  if (top > 0) {
    // La línea del medio se redondea a entero y se coloca donde cae ESE valor (con conteos pequeños
    // no se repite el tope ni queda a una altura que no le corresponde).
    const mid = Math.round(top / 2);
    if (mid > 0 && mid < top) ticks.push({ value: mid, pct: zeroPct + (mid / domain) * 100 });
    ticks.push({ value: top, pct: 100 });
  }
  if (bottom < 0) ticks.push({ value: bottom, pct: 0 });
  return { bars, zeroPct, ticks };
}

// ------------------------------------------------------------------ agrupación de la gráfica

/** Hasta cuántos días la gráfica va día por día; más allá, por semana. */
export const CHART_DAY_LIMIT = 62;
/** Hasta cuántos días la gráfica va por semana; más allá, por mes. */
export const CHART_WEEK_LIMIT = 186;

export type ChartGranularity = "day" | "week" | "month";
export type ChartBucket = {
  /** Clave estable: el día, el lunes de la semana o "YYYY-MM". */
  key: string;
  /** Primer y último día del periodo que caen en la barra (inclusive). */
  from: string;
  to: string;
  netSalesCents: number;
  ordersCount: number;
};

/** Granularidad de la gráfica según cuántos días tiene el periodo. */
export const chartGranularity = (days: number): ChartGranularity =>
  days <= CHART_DAY_LIMIT ? "day" : days <= CHART_WEEK_LIMIT ? "week" : "month";

/**
 * Barras de la gráfica: un día por barra hasta 62 días; por semana (lunes a domingo, recortada al
 * periodo) hasta 186; por mes más allá. Las sumas se conservan (centavos enteros): la suma de las
 * barras es la suma de los días.
 */
export function chartBuckets(rows: DailyPoint[]): { granularity: ChartGranularity; buckets: ChartBucket[] } {
  const granularity = chartGranularity(rows.length);
  const keyOf = (date: string) =>
    granularity === "day" ? date : granularity === "week" ? mondayOf(date) : date.slice(0, 7);
  const buckets: ChartBucket[] = [];
  for (const r of rows) {
    const key = keyOf(r.date);
    const last = buckets[buckets.length - 1];
    if (last && last.key === key) {
      last.to = r.date;
      last.netSalesCents += r.netSalesCents;
      last.ordersCount += r.ordersCount;
    } else {
      buckets.push({ key, from: r.date, to: r.date, netSalesCents: r.netSalesCents, ordersCount: r.ordersCount });
    }
  }
  return { granularity, buckets };
}

/** Ancho útil mínimo de la gráfica: 320 px de pantalla − 2 × 16 de margen − 2 × 16 de relleno. */
export const CHART_MIN_WIDTH_PX = 256;

/**
 * Separación entre barras y margen de cada barra: con más de 31 barras, sin separación y con
 * margen mínimo, para que quepan en 320 px sin barra de desplazamiento horizontal.
 */
export function chartSpacing(count: number): { gapClass: string; gapPx: number; insetClass: string } {
  return count > 31
    ? { gapClass: "gap-0", gapPx: 0, insetClass: "inset-x-[6%]" }
    : { gapClass: "gap-1", gapPx: 4, insetClass: "inset-x-[12%]" };
}

/** Etiqueta del eje de una barra. */
export function bucketAxisLabel(b: ChartBucket, granularity: ChartGranularity, count: number, locale: ReportsLocale): string {
  if (granularity === "day") return dayAxisLabel(b.from, count, locale);
  if (granularity === "week") return String(utcNoon(b.from).getUTCDate());
  return new Intl.DateTimeFormat(tag(locale), { month: "short", timeZone: "UTC" })
    .format(utcNoon(b.from))
    .replace(".", "");
}

/** Texto de la barra en la tabla alternativa: "lun 2 nov", "16–22 de nov" o "noviembre de 2026". */
export function bucketLongLabel(b: ChartBucket, granularity: ChartGranularity, locale: ReportsLocale): string {
  if (granularity === "day") return dayLongLabel(b.from, locale);
  if (granularity === "month") {
    return new Intl.DateTimeFormat(tag(locale), { month: "long", year: "numeric", timeZone: "UTC" }).format(
      utcNoon(b.from),
    );
  }
  const f = new Intl.DateTimeFormat(tag(locale), { day: "numeric", month: "short", timeZone: "UTC" });
  return (b.from === b.to ? f.format(utcNoon(b.from)) : f.formatRange(utcNoon(b.from), utcNoon(b.to))).replace(/\./g, "");
}

/** Cada cuántas barras se escribe la etiqueta del eje, para que no se encimen (máx. ~8 etiquetas). */
export const labelEvery = (count: number) => Math.max(1, Math.ceil(count / 8));

const utcNoon = (date: string) => new Date(`${date}T12:00:00Z`);

/** Etiqueta del eje: "lun 2" en periodos de una semana o menos; solo el día ("2") en los largos. */
export function dayAxisLabel(date: string, count: number, locale: ReportsLocale): string {
  const day = utcNoon(date).getUTCDate();
  if (count > 7) return String(day);
  const wd = new Intl.DateTimeFormat(tag(locale), { weekday: "short", timeZone: "UTC" })
    .format(utcNoon(date))
    .replace(".", "");
  return `${wd} ${day}`;
}

/** Fecha completa para la tabla alternativa: "lun 2 nov". */
export function dayLongLabel(date: string, locale: ReportsLocale): string {
  return new Intl.DateTimeFormat(tag(locale), {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  })
    .format(utcNoon(date))
    .replace(/\./g, "");
}

/** Texto del periodo para el encabezado: "2 – 8 nov 2026" o "noviembre de 2026". */
export function periodTitle(kind: PeriodKind, fromDate: string, toDate: string, locale: ReportsLocale): string {
  if (kind === "month") {
    return new Intl.DateTimeFormat(tag(locale), { month: "long", year: "numeric", timeZone: "UTC" }).format(
      utcNoon(fromDate),
    );
  }
  const f = new Intl.DateTimeFormat(tag(locale), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return fromDate === toDate ? f.format(utcNoon(fromDate)) : f.formatRange(utcNoon(fromDate), utcNoon(toDate));
}

/**
 * Título del periodo para el encabezado: como `periodTitle`, con SOLO la primera letra en
 * mayúscula ("Noviembre de 2026", "16–22 de nov de 2026"). Nunca `text-transform: capitalize`,
 * que pondría "De Nov De".
 */
export function periodHeading(kind: PeriodKind, fromDate: string, toDate: string, locale: ReportsLocale): string {
  const s = periodTitle(kind, fromDate, toDate, locale);
  return s.charAt(0).toLocaleUpperCase(tag(locale)) + s.slice(1);
}

/** Importe corto para etiquetas de la gráfica ("$1.2 K"); SOLO para mostrar. */
export function compactMoney(cents: number, locale: ReportsLocale): string {
  return new Intl.NumberFormat(tag(locale), {
    style: "currency",
    currency: "MXN",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(Math.round(cents) / 100);
}

/** Fecha y hora de un instante en la zona de la sucursal ("2 nov, 22:00"). */
export function instantLabel(iso: string, tz: string, locale: ReportsLocale): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return new Intl.DateTimeFormat(tag(locale), {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: tz,
  })
    .format(at)
    .replace(/\./g, "");
}

/** Primeros `limit` renglones y el resto (para "ver todos"). */
export function splitTop<T>(rows: T[], limit: number): { top: T[]; rest: T[] } {
  return { top: rows.slice(0, limit), rest: rows.slice(limit) };
}
