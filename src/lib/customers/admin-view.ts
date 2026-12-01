// Textos de las pantallas de administración de clientes (puros, sin servidor). El dueño o el
// gerente ven el teléfono completo; aquí solo se le da formato legible.

/** Tipos del libro de sellos, en el orden en que se explican en pantalla. */
export const LEDGER_KINDS = ["earn", "earn_reversal", "adjust", "redeem", "redeem_reversal"] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

export function ledgerKindKey(kind: string): LedgerKind | "other" {
  return (LEDGER_KINDS as readonly string[]).includes(kind) ? (kind as LedgerKind) : "other";
}

/** "+529981234567" → "+52 998 123 4567"; cualquier otro número se muestra tal cual. */
export function formatPhone(e164: string): string {
  const m = /^\+52(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `+52 ${m[1]} ${m[2]} ${m[3]}` : e164;
}

/** Sellos con signo: "+3", "−3" (signo menos tipográfico). */
export function signedDelta(delta: number): string {
  return delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`;
}

/** Fecha y hora en la zona dada (la de la sucursal); sin zona, la del entorno. */
export function formatDateTime(iso: string | null, locale: "es" | "en", timeZone?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(locale === "es" ? "es-MX" : "en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(d);
}
