// Curva de los números que cuentan hacia arriba (puro). Trabaja con enteros (centavos o cuentas): el
// valor mostrado en cada cuadro es entero y el último cuadro es EXACTAMENTE el valor final.

/** Duración del conteo: dentro del tope de 250 ms de todo el movimiento de la app. */
export const COUNT_UP_MS = 250;

/** Desaceleración suave (cúbica): sale rápido y llega despacio. */
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/**
 * Valor del conteo en el instante `t` (0 a 1) entre `from` y `to`. `t` fuera de rango se recorta; si
 * algún valor no es un número seguro (NaN, infinito, más allá de los enteros exactos) devuelve `to`
 * sin animar, para no mostrar nunca una cifra inventada ni perder precisión.
 */
export function countUpValue(from: number, to: number, t: number): number {
  if (!Number.isFinite(to)) return 0;
  if (!Number.isSafeInteger(to) || !Number.isSafeInteger(from) || Number.isNaN(t)) return to;
  const p = Math.min(1, Math.max(0, t));
  if (p >= 1) return to;
  if (p <= 0) return from;
  const value = Math.round(from + (to - from) * easeOut(p));
  // Nunca se sale del tramo entre origen y destino (redondeo en los extremos).
  return Math.min(Math.max(value, Math.min(from, to)), Math.max(from, to));
}
