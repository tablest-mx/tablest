const BILLS = [50, 100, 200, 500, 1000];

/** Aplica una tecla del teclado numérico a un importe en texto. Máximo dos decimales. */
export function pressKey(value: string, key: string, maxLen: number): string {
  if (key === "clear") return "";
  if (key === "back") return value.slice(0, -1);
  if (key === ".") {
    if (value.includes(".") || value.length >= maxLen) return value;
    return value === "" ? "0." : `${value}.`;
  }
  if (!/^[0-9]$/.test(key)) return value;
  if (value.length >= maxLen) return value;
  const dot = value.indexOf(".");
  if (dot !== -1 && value.length - dot > 2) return value;
  if (value === "0") return key === "0" ? "0" : key;
  return value + key;
}

/** Montos rápidos de cobro: el exacto y los siguientes billetes redondos (máximo 4). */
export function quickAmounts(due: number): number[] {
  if (!(due > 0)) return [];
  return [due, ...BILLS.filter((b) => b > due)].slice(0, 4);
}

/**
 * Importe en texto → centavos. Vacío es 0; "12." (paso normal al teclear) vale 12; cualquier otra
 * cosa que no sea un importe es null. Es el valor que ve la acción de cobro.
 */
export function parseAmountText(text: string, parse: (s: string) => number | null): number | null {
  const s = text.trim();
  if (s === "") return 0;
  return parse(/^\d+[.,]$/.test(s) ? s.slice(0, -1) : s);
}
