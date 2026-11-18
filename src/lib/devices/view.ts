/** Textos de la pantalla de Dispositivos (puros, sin servidor). */

type Locale = "es" | "en";

const WORDS = {
  es: { never: "Nunca", today: "hoy", yesterday: "ayer" },
  en: { never: "Never", today: "today", yesterday: "yesterday" },
} as const;
const MONTHS = {
  es: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
} as const;

function parts(d: Date, timeZone: string | undefined) {
  const out: Record<string, number> = {};
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  });
  for (const p of fmt.formatToParts(d)) if (p.type !== "literal") out[p.type] = Number(p.value);
  return out as { year: number; month: number; day: number; hour: number; minute: number };
}

/**
 * Última vez en uso de un equipo: "Nunca", "hoy 10:32", "ayer", "12 nov" (con año si es de otro).
 * Los días se cuentan en la zona `timeZone` (la de la sucursal); sin ella, la del entorno.
 */
export function formatLastSeen(
  iso: string | null,
  now: Date,
  locale: Locale,
  timeZone?: string,
): string {
  const w = WORDS[locale];
  if (!iso) return w.never;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return w.never;
  const a = parts(at, timeZone);
  const n = parts(now, timeZone);
  const days = Math.round((Date.UTC(n.year, n.month - 1, n.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86_400_000);
  if (days <= 0) {
    // Hoy (o un reloj adelantado: no se muestra como futuro).
    const time = days === 0 ? a : n;
    const hh = String(time.hour).padStart(2, "0");
    const mm = String(time.minute).padStart(2, "0");
    return `${w.today} ${hh}:${mm}`;
  }
  if (days === 1) return w.yesterday;
  const month = MONTHS[locale][a.month - 1];
  const base = locale === "es" ? `${a.day} ${month}` : `${month} ${a.day}`;
  return a.year === n.year ? base : `${base} ${a.year}`;
}
