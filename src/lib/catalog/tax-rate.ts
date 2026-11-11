/** Tasa de impuesto: el usuario escribe porcentaje; se guarda en puntos base (1 % = 100). */

/** "16", "16.5", "16,25" -> puntos base. Null si no es un porcentaje de 0 a 100 con hasta 2 decimales. */
export function percentToBps(input: string): number | null {
  if (typeof input !== "string") return null;
  const m = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(input.trim());
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bps <= 10000 ? bps : null;
}

/** Puntos base -> texto de porcentaje sin ceros de sobra: 1600 -> "16", 825 -> "8.25". */
export function bpsToPercent(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = String(Math.abs(bps % 100)).padStart(2, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}
