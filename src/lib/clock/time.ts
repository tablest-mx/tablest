// Fechas y horas en la zona de la sucursal, sin librerías: solo `Intl.DateTimeFormat`.
// Puro (sin imports de servidor), lo usan tanto el servidor como las pantallas.
//
// Convenciones: una fecha de calendario es `YYYY-MM-DD`, una hora local es `HH:MM`
// (se acepta `HH:MM:SS`, como la devuelve Postgres, y se ignoran los segundos).

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(tz, f);
  }
  return f;
}

type WallParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function wallParts(ms: number, tz: string): WallParts {
  const out: Record<string, number> = {};
  for (const p of formatterFor(tz).formatToParts(new Date(ms))) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  // Algunos motores dan "24" a medianoche aun con h23; se normaliza.
  return {
    year: out.year,
    month: out.month,
    day: out.day,
    hour: out.hour % 24,
    minute: out.minute,
    second: out.second,
  };
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** Desfase de la zona en ese instante: hora local (leída como UTC) − instante. */
function offsetMs(ms: number, tz: string): number {
  const whole = Math.floor(ms / 1000) * 1000;
  const w = wallParts(whole, tz);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - whole;
}

function parseDate(date: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`fecha inválida: ${date}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function parseTime(time: string): [number, number] {
  const m = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(time);
  if (!m) throw new Error(`hora inválida: ${time}`);
  return [Number(m[1]), Number(m[2])];
}

/** Fecha local `YYYY-MM-DD` del instante en la zona. */
export function localDate(iso: string, tz: string): string {
  const w = wallParts(Date.parse(iso), tz);
  return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`;
}

/** Hora local `HH:MM` del instante en la zona. */
export function localTime(iso: string, tz: string): string {
  const w = wallParts(Date.parse(iso), tz);
  return `${pad(w.hour)}:${pad(w.minute)}`;
}

/**
 * Hora local de la zona → instante. Prueba el desfase de un día antes y el de un
 * día después (las dos pasadas): si alguno da exactamente esa hora local, gana el
 * más temprano (hora ambigua al atrasar el reloj → la primera). Si ninguno la da,
 * la hora no existe (se adelantó el reloj) y se avanza al primer instante válido,
 * es decir, al momento del cambio.
 */
export function zonedToUtc(date: string, time: string, tz: string): Date {
  const [y, mo, d] = parseDate(date);
  const [h, mi] = parseTime(time);
  const wall = Date.UTC(y, mo - 1, d, h, mi);

  const before = wall - offsetMs(wall - DAY_MS, tz);
  const after = wall - offsetMs(wall + DAY_MS, tz);
  const valid = [before, after]
    .filter((t) => t + offsetMs(t, tz) === wall)
    .sort((a, b) => a - b);
  if (valid.length > 0) return new Date(valid[0]);

  // Hueco: busca el primer minuto con el desfase nuevo entre los dos candidatos.
  let lo = Math.min(before, after);
  let hi = Math.max(before, after);
  const oldOffset = offsetMs(lo, tz);
  while (hi - lo > MINUTE_MS) {
    const mid = lo + Math.floor((hi - lo) / 2 / MINUTE_MS) * MINUTE_MS;
    if (offsetMs(mid, tz) === oldOffset) lo = mid;
    else hi = mid;
  }
  return new Date(hi);
}

/** Suma días de calendario a una fecha `YYYY-MM-DD`. */
export function addDays(date: string, n: number): string {
  const [y, mo, d] = parseDate(date);
  const t = new Date(Date.UTC(y, mo - 1, d) + n * DAY_MS);
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Día de la semana ISO: lunes 1 … domingo 7. */
export function isoDow(date: string): number {
  const [y, mo, d] = parseDate(date);
  const js = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
  return js === 0 ? 7 : js;
}

/** Primer día de la semana que contiene la fecha (`weekStartsOn` ISO 1–7). */
export function weekStartOf(date: string, weekStartsOn: number): string {
  const back = (isoDow(date) - weekStartsOn + 7) % 7;
  return addDays(date, -back);
}
