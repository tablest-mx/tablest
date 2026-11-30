// Unidades y conversión de cantidades/costos del inventario. Sin imports de servidor: sirve en
// cliente, servidor y seed.
//
// Convenciones (spec §4.7): las cantidades son ENTEROS en milésimas de la unidad base
// (1 g = 1000; media pieza = 500); el costo por unidad base va en centésimas de centavo (cc)
// por unidad base (1 g de nopales a $32/kg = 320). Nunca se usa `numeric` ni flotantes en dinero.

import { assertSafeInt, roundHalfUp, toSafeNumber } from "./int";

export type BaseUnit = "g" | "ml" | "pza";

/** Milésimas por unidad base: 1 g = 1000. */
export const MILLI = 1000;

/**
 * Texto → milésimas de la unidad base. "1.5" → 1500, "0.4" → 400.
 * Acepta enteros y decimales con hasta 3 decimales ("." y, como en los precios, "," con 1 o 2
 * decimales). Devuelve null si no es un número > 0, tiene más de 3 decimales, trae signo,
 * notación científica, separador de miles (o la forma ambigua "1,234") o más de 9 dígitos
 * enteros (tope: 999 999 999.999 → 999 999 999 999 milésimas).
 */
export function parseQty(text: string): number | null {
  if (typeof text !== "string") return null; // argumentos de acciones de servidor no son confiables
  const m = /^(\d{1,9})(?:\.(\d{1,3})|,(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const decimals = (m[2] ?? m[3] ?? "").padEnd(3, "0");
  const milli = Number(m[1]) * MILLI + Number(decimals); // ≤ 999 999 999 999: seguro
  return milli > 0 ? milli : null;
}

/** Milésimas → texto sin ceros sobrantes. 1500 → "1.5", 400 → "0.4", 1000 → "1". Inverso de `parseQty`. */
export function formatQty(milli: number): string {
  if (!Number.isSafeInteger(milli)) throw new RangeError("milli debe ser un entero seguro");
  const abs = Math.abs(milli);
  const frac = abs % MILLI;
  const whole = (abs - frac) / MILLI;
  const decimals = frac === 0 ? "" : `.${String(frac).padStart(3, "0").replace(/0+$/, "")}`;
  return `${milli < 0 ? "-" : ""}${whole}${decimals}`;
}

/**
 * Núcleo entero de `costPerBaseCc`: la cantidad comprada llega en milésimas de presentación
 * (1500 = 1.5 kg si la presentación es el kilo).
 *
 *   cc por unidad base = costo en centavos × 100 ÷ (presentaciones × factor)
 *                      = centavos × 100 × 1000 ÷ (qtyMilli × factor)
 *
 * Un solo redondeo, mitades hacia arriba. Un costo menor a media cc por unidad base sale 0: quien
 * llama debe rechazarlo (la base rechaza costos ≤ 0). Lanza RangeError si algún argumento no es un
 * entero seguro (costo ≥ 0, milésimas ≥ 1, factor ≥ 1) o si el resultado no cabe en uno.
 * El producto intermedio se calcula en BigInt (puede pasar de 2^53); el tope es solo el del resultado.
 */
export function costPerBaseCcFromMilli(purchaseCostCents: number, purchaseQtyMilli: number, purchaseFactor: number): number {
  assertSafeInt(purchaseCostCents, "purchaseCostCents");
  assertSafeInt(purchaseQtyMilli, "purchaseQtyMilli", 1);
  assertSafeInt(purchaseFactor, "purchaseFactor", 1);
  const numerator = BigInt(purchaseCostCents) * BigInt(100) * BigInt(MILLI);
  const denominator = BigInt(purchaseQtyMilli) * BigInt(purchaseFactor);
  return toSafeNumber(roundHalfUp(numerator, denominator), "costo por unidad base");
}

/**
 * Costo por unidad base en cc, a partir de lo que costó una compra o cotización:
 * `purchaseCostCents` (centavos totales) por `purchaseQty` presentaciones (puede ser decimal con
 * hasta 3 decimales, p. ej. 1.5 kg) de `purchaseFactor` unidades base cada una. Ej.: $32 por
 * 1 kg (factor 1000) → (3200, 1, 1000) = 320.
 *
 * `purchaseQty` se lee por su representación decimal más corta (`String`), así que 1.1 son
 * exactamente 1100 milésimas y no 1100.0000000000002. Lanza RangeError con cantidades ≤ 0, con más
 * de 3 decimales, factor < 1 o no entero, o costo negativo o no entero. Ver `costPerBaseCcFromMilli`.
 */
export function costPerBaseCc(purchaseCostCents: number, purchaseQty: number, purchaseFactor: number): number {
  const qtyMilli = parseQty(String(purchaseQty));
  if (qtyMilli === null) throw new RangeError("purchaseQty debe ser > 0 y tener hasta 3 decimales");
  return costPerBaseCcFromMilli(purchaseCostCents, qtyMilli, purchaseFactor);
}
