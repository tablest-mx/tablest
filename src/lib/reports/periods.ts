// Periodos de los reportes de ventas: semana (lunes a domingo), mes calendario o rango libre, SIEMPRE
// en la zona horaria de la sucursal y nunca en la del equipo o la del servidor. Módulo puro (solo
// `Intl`, sin servidor ni React): el instante de cada medianoche local se calcula con la zona dada.
// Los límites son [from, to): `to` es la medianoche local del día siguiente al último (exclusivo),
// como `sales_report` en la base.

export type PeriodKind = "week" | "month" | "custom";

export type Period = {
  /** Primer instante del periodo (medianoche local, inclusive). */
  from: Date;
  /** Primer instante después del periodo (medianoche local del día siguiente al último, exclusivo). */
  to: Date;
  /** Texto neutro "YYYY-MM-DD – YYYY-MM-DD" (mes: "YYYY-MM"); la pantalla lo formatea a su idioma. */
  label: string;
  /** Primer y último día local del periodo (ambos inclusive), "YYYY-MM-DD". */
  fromDate: string;
  toDate: string;
  /** Periodo anterior equivalente: la semana pasada, el mes pasado o los mismos días justo antes. */
  previous: { from: Date; to: Date; fromDate: string; toDate: string };
};

/** Rango libre más largo, en días (el límite de la base es 400: el periodo anterior también cabe). */
export const MAX_CUSTOM_DAYS = 366;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

type Ymd = { y: number; m: number; d: number };

function parseYmd(s: unknown): Ymd | null {
  if (typeof s !== "string") return null;
  const m = DATE.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1970 || y > 2999) return null;
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

/** ¿Es una fecha de calendario "YYYY-MM-DD" real (febrero 30 no lo es)? */
export const isDateString = (s: unknown): s is string => parseYmd(s) !== null;

const utcOf = (s: string) => {
  const p = parseYmd(s)!;
  return Date.UTC(p.y, p.m - 1, p.d);
};
const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Suma (o resta) días de calendario a "YYYY-MM-DD". */
export const addDays = (date: string, days: number) => fmt(utcOf(date) + days * DAY_MS);

/** Días de calendario entre dos fechas (`b - a`). */
export const daysBetween = (a: string, b: string) => Math.round((utcOf(b) - utcOf(a)) / DAY_MS);

/** Primer día del mes de `date`, desplazado `months` meses. */
function addMonths(date: string, months: number): string {
  const p = parseYmd(date)!;
  return fmt(Date.UTC(p.y, p.m - 1 + months, 1));
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function zoneFormatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Desfase de la zona respecto de UTC (ms, positivo al este) en un instante. */
function offsetAt(ms: number, tz: string): number {
  const parts = zoneFormatter(tz).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * Primer instante del día local `date` en la zona `tz` (su medianoche). Si ese día el reloj salta
 * de 00:00 a 01:00 (Santiago, La Habana), la medianoche no existe y el primer instante es el del
 * salto: se prueban los desfases de antes y de después del día y se toma el primer candidato cuyo
 * día local sea `date` (en el salto solo el mayor lo es; si el 00:00 se repite, el primero).
 */
export function localMidnight(date: string, tz: string): Date {
  const wall = utcOf(date);
  const candidates = [
    wall - offsetAt(wall - DAY_MS / 2, tz),
    wall - offsetAt(wall + DAY_MS / 2, tz),
    wall - offsetAt(wall, tz),
  ];
  const valid = candidates.filter((c) => localDate(new Date(c), tz) === date);
  if (valid.length === 0) {
    // Sin candidato válido (no debería pasar): la corrección clásica de una vuelta.
    let guess = wall - offsetAt(wall, tz);
    const again = wall - offsetAt(guess, tz);
    if (again !== guess) guess = again;
    return new Date(guess);
  }
  return new Date(Math.min(...valid));
}

/** Fecha local "YYYY-MM-DD" de un instante en la zona `tz` (para "hoy" de la sucursal). */
export function localDate(at: Date, tz: string): string {
  const parts = zoneFormatter(tz).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get("year").padStart(4, "0")}-${get("month").padStart(2, "0")}-${get("day").padStart(2, "0")}`;
}

/** ¿Es una zona horaria que `Intl` conoce? */
export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz === "") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Lunes de la semana (lunes a domingo) que contiene `date`. */
export function mondayOf(date: string): string {
  const dow = new Date(utcOf(date)).getUTCDay(); // 0 = domingo
  return addDays(date, -((dow + 6) % 7));
}

function build(fromDate: string, toDate: string, prevFrom: string, prevTo: string, tz: string, label: string): Period {
  // `to` = medianoche local del día siguiente al último día.
  return {
    from: localMidnight(fromDate, tz),
    to: localMidnight(addDays(toDate, 1), tz),
    label,
    fromDate,
    toDate,
    previous: {
      from: localMidnight(prevFrom, tz),
      to: localMidnight(addDays(prevTo, 1), tz),
      fromDate: prevFrom,
      toDate: prevTo,
    },
  };
}

/**
 * Periodo que contiene `anchor` ("YYYY-MM-DD", día local de la sucursal), en la zona `tz`.
 * Semana: lunes a domingo. Mes: calendario. Rango libre (`custom`): de `custom.from` a `custom.to`
 * (ambos días inclusive, hasta 366 días); su periodo anterior son los mismos días justo antes.
 * Entrada inválida (fecha inexistente, zona desconocida, rango invertido o demasiado largo): lanza.
 */
export function resolvePeriod(
  kind: PeriodKind,
  anchor: string,
  tz: string,
  custom?: { from: string; to: string },
): Period {
  if (!isTimeZone(tz)) throw new RangeError("zona horaria inválida");
  if (kind === "custom") {
    if (!custom || !isDateString(custom.from) || !isDateString(custom.to)) throw new RangeError("rango inválido");
    const days = daysBetween(custom.from, custom.to) + 1;
    if (days < 1 || days > MAX_CUSTOM_DAYS) throw new RangeError("rango inválido");
    return build(
      custom.from,
      custom.to,
      addDays(custom.from, -days),
      addDays(custom.from, -1),
      tz,
      `${custom.from} – ${custom.to}`,
    );
  }
  if (!isDateString(anchor)) throw new RangeError("fecha inválida");
  if (kind === "week") {
    const monday = mondayOf(anchor);
    const sunday = addDays(monday, 6);
    return build(monday, sunday, addDays(monday, -7), addDays(monday, -1), tz, `${monday} – ${sunday}`);
  }
  if (kind === "month") {
    const first = addMonths(anchor, 0);
    const last = addDays(addMonths(anchor, 1), -1);
    const prevFirst = addMonths(anchor, -1);
    return build(first, last, prevFirst, addDays(first, -1), tz, first.slice(0, 7));
  }
  throw new RangeError("periodo inválido");
}

export type ReportWindow = {
  /** Rango que se lee del periodo que se ve. */
  current: { from: Date; to: Date };
  /** Rango contra el que se compara: el periodo anterior completo o, si el actual sigue en curso, su mismo tramo. */
  previous: { from: Date; to: Date };
  /** ¿El periodo contiene `now` (sigue en curso)? */
  partial: boolean;
};

/**
 * Rangos de lectura de un periodo con un solo reloj (`now`, fijo por petición). El actual va de
 * `from` a min(`to`, `now`): todas las secciones (y el CSV) usan ese mismo límite. Si el periodo sigue
 * en curso (from < now < to), la comparación es contra el MISMO tramo transcurrido del periodo
 * anterior: de `previous.from` a `previous.from + (now − from)` (sin pasar de `previous.to`), para
 * no comparar unos días contra una semana o un mes completos.
 */
export function reportWindow(period: Period, now: Date): ReportWindow {
  const at = now.getTime();
  const from = period.from.getTime();
  const partial = at > from && at < period.to.getTime();
  const prevTo = partial
    ? new Date(Math.min(period.previous.from.getTime() + (at - from), period.previous.to.getTime()))
    : period.previous.to;
  return {
    // Periodo en curso: todo se lee hasta `now` (el mismo instante para todas las secciones).
    current: { from: period.from, to: partial ? new Date(at) : period.to },
    previous: { from: period.previous.from, to: prevTo },
    partial,
  };
}

/**
 * Ancla del periodo anterior (`-1`) o siguiente (`1`) para los botones de la barra: semana ±7 días,
 * mes ±1 mes (primer día). El rango libre se mueve por su propia longitud (devuelve su `custom`).
 */
export function shiftAnchor(
  kind: PeriodKind,
  anchor: string,
  direction: -1 | 1,
  custom?: { from: string; to: string },
): { anchor: string; custom?: { from: string; to: string } } {
  if (kind === "custom") {
    if (!custom || !isDateString(custom.from) || !isDateString(custom.to)) throw new RangeError("rango inválido");
    const days = daysBetween(custom.from, custom.to) + 1;
    return {
      anchor,
      custom: { from: addDays(custom.from, direction * days), to: addDays(custom.to, direction * days) },
    };
  }
  if (!isDateString(anchor)) throw new RangeError("fecha inválida");
  return { anchor: kind === "week" ? addDays(anchor, direction * 7) : addMonths(anchor, direction) };
}
