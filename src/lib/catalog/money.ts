// Dinero en centavos enteros, IVA incluido. Sin imports de servidor: sirve en cliente y en el seed.

const MAX_CENTS = 999_999_999; // 9 999 999.99

/**
 * Convierte texto en pesos a centavos. Acepta "55", "55.5", "55.50" y "55,50" (la coma es
 * separador decimal). Rechaza (null): vacío, negativos, signo +, notación científica,
 * más de 2 decimales, separadores de miles o formas ambiguas como "1,234.50", y montos
 * mayores a 9 999 999.99.
 */
export function parsePesosToCents(input: string): number | null {
  const s = input.trim();
  const m = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const pesos = Number(m[1]);
  const cents = Number((m[2] ?? "").padEnd(2, "0") || "0");
  const total = pesos * 100 + cents;
  if (!Number.isSafeInteger(total) || total > MAX_CENTS) return null;
  return total;
}

export function formatCents(cents: number, locale: "es" | "en"): string {
  if (!Number.isInteger(cents)) throw new RangeError("cents debe ser un entero");
  const tag = locale === "es" ? "es-MX" : "en-US";
  return new Intl.NumberFormat(tag, { style: "currency", currency: "MXN" }).format(cents / 100);
}

/** Hay un importe que mostrar: 0 cuenta, `null` y `undefined` no (nunca llegan a `formatCents`). */
export function hasCents(cents: number | null | undefined): cents is number {
  return cents != null;
}
