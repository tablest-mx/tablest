// Formato y comparación de importes de los reportes. Puro. Los importes viajan SIEMPRE en
// centavos enteros; aquí solo se convierten a texto para mostrar o exportar.

/**
 * Centavos enteros a "1234.50" (siempre dos decimales, sin separador de miles, punto decimal), para
 * el CSV y las hojas de cálculo. Negativos: "-12.50". Lo que no sea un entero seguro lanza.
 */
export function centsToMoney(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError("importe inválido");
  const abs = Math.abs(cents);
  const text = `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
  return cents < 0 ? `-${text}` : text;
}

/**
 * Cambio porcentual de `current` respecto de `previous`: `(actual − anterior) / anterior × 100`, sin
 * redondear. `null` si no hay base de comparación (anterior en 0) o algo no es finito.
 */
export function deltaPercent(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}
