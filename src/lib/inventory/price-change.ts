// Variación de precio de un insumo entre dos cotizaciones, en puntos base (100 bps = 1 %).
// Puro y sin imports de servidor. Costos en centésimas de centavo (cc) por unidad base.

import { assertSafeInt, roundHalfUp, toSafeNumber } from "./int";

/**
 * Variación `(next − prev) × 10000 ÷ prev` en bps, mitades hacia arriba (hacia +∞), igual que
 * `_inventory_change_bps` en la base (el servidor devuelve lo mismo en `changed_bps`).
 * 320 → 378 = +1813 (18.13 %); 378 → 320 = −1534. Null si no hay precio previo (null, 0 o
 * negativo: nunca se divide entre cero). El producto intermedio va en BigInt (puede pasar de
 * 2^53). Lanza RangeError si algún costo no es un entero seguro.
 */
export function changeBps(prevCc: number | null, nextCc: number): number | null {
  assertSafeInt(nextCc, "nextCc", Number.MIN_SAFE_INTEGER);
  if (prevCc == null) return null;
  assertSafeInt(prevCc, "prevCc", Number.MIN_SAFE_INTEGER);
  if (prevCc <= 0) return null;
  const change = roundHalfUp((BigInt(nextCc) - BigInt(prevCc)) * BigInt(10000), BigInt(prevCc));
  return toSafeNumber(change, "changeBps");
}

/**
 * ¿La variación es un alza que merece aviso? Inclusivo: una alza igual al umbral avisa
 * (umbral 1000 = "avísame desde 10 %"; subió justo 10 % → sí). Alza = variación estrictamente
 * positiva, así que sin variación (0), baja, sin precio previo (null) o valores que no son
 * número nunca avisan.
 */
export function isRise(changeBpsValue: number | null, thresholdBps: number): boolean {
  if (changeBpsValue == null || !Number.isFinite(changeBpsValue) || !Number.isFinite(thresholdBps)) return false;
  return changeBpsValue > 0 && changeBpsValue >= thresholdBps;
}
