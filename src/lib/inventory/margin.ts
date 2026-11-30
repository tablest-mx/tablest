// Margen, semáforo y precio sugerido de un platillo, puro y sin imports de servidor.
// Precios del menú en centavos con IVA INCLUIDO; costos en centésimas de centavo (cc); metas y
// porcentajes en puntos base (100 bps = 1 %). El margen se calcula sobre el ingreso SIN IVA.
//
// Productos intermedios en BigInt (pueden pasar de 2^53); el único tope es que cada resultado
// quepa en un entero seguro (si no, RangeError). Mitades hacia arriba, un redondeo por resultado.

import { assertSafeInt, ceilDiv, roundHalfUp, toSafeNumber } from "./int";

export type Light = "green" | "amber" | "red" | "none";

/** Puntos base de tolerancia del amarillo sobre la meta: hasta 5 puntos porcentuales peor. */
export const AMBER_BAND_BPS = 500;

const BPS_ONE = BigInt(10000);

/**
 * Precio con IVA incluido → precio sin IVA: `precio × 10000 ÷ (10000 + IVA_bps)`, mitades hacia
 * arriba. 5000 a 16 % (1600) → 4310. Lanza RangeError si precio o IVA no son enteros seguros ≥ 0.
 */
export function netOfPriceCents(priceCents: number, taxBps: number): number {
  assertSafeInt(priceCents, "priceCents");
  assertSafeInt(taxBps, "taxBps");
  return toSafeNumber(roundHalfUp(BigInt(priceCents) * BPS_ONE, BPS_ONE + BigInt(taxBps)), "netCents");
}

/**
 * Margen de un platillo con precio con IVA `priceCents` y costo `costCc`.
 *  - `netCents`: precio sin IVA.
 *  - `costCents`: el costo en centavos (cc ÷ 100, mitades hacia arriba): el que se muestra.
 *  - `marginCents`: `netCents − costCents` (puede ser negativo).
 *  - `costPctBps`: costo ÷ precio sin IVA en bps, calculado con el costo exacto en cc (no con el
 *    ya redondeado a centavos) y redondeado una vez.
 * Precondición: `priceCents > 0` (un precio base 0 con precios por sección NO se usa: quien llama
 * debe pasar el de la sección) y precio sin IVA > 0; si no, RangeError (nunca una división entre
 * cero). Un costo "incompleto" (insumos sin costo) tampoco debe llegar aquí: se marca aparte.
 */
export function marginOf(
  priceCents: number,
  taxBps: number,
  costCc: number,
): { netCents: number; costCents: number; marginCents: number; costPctBps: number } {
  assertSafeInt(costCc, "costCc");
  assertSafeInt(priceCents, "priceCents", 1);
  const netCents = netOfPriceCents(priceCents, taxBps);
  if (netCents < 1) throw new RangeError("el precio sin IVA debe ser ≥ 1 centavo");
  const costCents = toSafeNumber(roundHalfUp(BigInt(costCc), BigInt(100)), "costCents");
  const costPctBps = toSafeNumber(roundHalfUp(BigInt(costCc) * BigInt(100), BigInt(netCents)), "costPctBps");
  return { netCents, costCents, marginCents: netCents - costCents, costPctBps };
}

/**
 * Semáforo contra la meta de costo máximo (% del precio sin IVA, en bps):
 * verde si `costPctBps ≤ meta`; amarillo si ≤ meta + 500; rojo si es peor. Sin meta (null, o una
 * meta que no es un número > 0) o con un porcentaje que no es un número finito → "none": nunca
 * un rojo o un verde falsos.
 */
export function trafficLight(costPctBps: number, targetMaxBps: number | null): Light {
  if (targetMaxBps == null || !Number.isFinite(targetMaxBps) || targetMaxBps <= 0) return "none";
  if (!Number.isFinite(costPctBps)) return "none";
  if (costPctBps <= targetMaxBps) return "green";
  if (costPctBps <= targetMaxBps + AMBER_BAND_BPS) return "amber";
  return "red";
}

/**
 * Precio con IVA (en centavos) que cumple la meta de costo máximo para un costo dado, redondeado
 * HACIA ARRIBA al peso (múltiplo de 100), nunca menos de $1.
 *
 *   costo ÷ (precio ÷ (1 + IVA)) ≤ meta   ⇒   precio ≥ costo_cc × (10000 + IVA_bps) ÷ (meta_bps × 100)
 *
 * Se parte del mínimo exacto (en enteros) y, si por el redondeo del precio sin IVA o del
 * porcentaje la pantalla aún no mostrara verde (`trafficLight` sobre `marginOf`), se sube de peso
 * en peso: el precio sugerido siempre sale en verde con el mismo cálculo que ve el usuario.
 * Precondiciones (si no, RangeError): `costCc ≥ 1` (un costo incompleto o 0 no tiene sugerencia),
 * IVA entero ≥ 0, meta entera en 1..10000.
 */
export function suggestPriceCents(costCc: number, taxBps: number, targetMaxBps: number): number {
  assertSafeInt(costCc, "costCc", 1);
  assertSafeInt(taxBps, "taxBps");
  assertSafeInt(targetMaxBps, "targetMaxBps", 1);
  if (targetMaxBps > 10000) throw new RangeError("targetMaxBps debe estar entre 1 y 10000");

  // pesos enteros mínimos: ceil(costo_cc × (10000 + IVA) ÷ (meta × 10000))
  const pesos = ceilDiv(BigInt(costCc) * (BPS_ONE + BigInt(taxBps)), BigInt(targetMaxBps) * BPS_ONE);
  let price = toSafeNumber(pesos * BigInt(100), "suggestedPriceCents"); // costCc ≥ 1 ⇒ pesos ≥ 1
  for (let i = 0; i < 100; i++) {
    if (marginOf(price, taxBps, costCc).costPctBps <= targetMaxBps) return price;
    price = toSafeNumber(BigInt(price) + BigInt(100), "suggestedPriceCents");
  }
  throw new RangeError("suggestPriceCents no convergió"); // inalcanzable: el mínimo exacto cumple en ≤ 2 pasos
}
