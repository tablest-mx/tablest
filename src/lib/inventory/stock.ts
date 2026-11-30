// Aritmética pura de existencias (Etapa 2). Sin imports de servidor.
// Cantidades en milésimas de la unidad base (`*Milli`), costos en centésimas de centavo por
// unidad base (`*Cc`). Todo con enteros exactos (BigInt) y un solo redondeo half-up.

import { assertSafeInt, roundHalfUp, toSafeNumber } from "./int";
import { MILLI } from "./units";

/** Motivos de merma en lenguaje de cocina (iguales a los de la RPC `inventory_record_waste`). */
export const WASTE_REASONS = ["se_quemo", "se_cayo", "caduco", "sobro_guisado", "error"] as const;
export type WasteReason = (typeof WASTE_REASONS)[number];

/**
 * Costo promedio ponderado tras una compra, en cc por unidad base:
 *   (existencia × promedio + total de la compra) ÷ (existencia + cantidad comprada)
 * `buyTotalCc` es lo que costó TODA la compra en cc (cc por unidad × unidades compradas). Con
 * existencia <= 0 o sin promedio previo, el promedio es el costo de la compra. Half-up.
 * Lanza RangeError con argumentos no enteros o cantidad comprada < 1.
 */
export function weightedAvgCc(existMilli: number, avgCc: number | null, buyQtyMilli: number, buyTotalCc: number): number {
  if (!Number.isSafeInteger(existMilli)) throw new RangeError("existMilli debe ser un entero seguro");
  assertSafeInt(buyQtyMilli, "buyQtyMilli", 1);
  assertSafeInt(buyTotalCc, "buyTotalCc");
  const buyTotal = BigInt(buyTotalCc) * BigInt(MILLI);
  if (existMilli <= 0 || avgCc === null) {
    return toSafeNumber(roundHalfUp(buyTotal, BigInt(buyQtyMilli)), "costo promedio");
  }
  assertSafeInt(avgCc, "avgCc");
  const numerator = BigInt(existMilli) * BigInt(avgCc) + buyTotal;
  return toSafeNumber(roundHalfUp(numerator, BigInt(existMilli) + BigInt(buyQtyMilli)), "costo promedio");
}

/** Negativo (vendió más de lo que había), bajo (en o bajo el mínimo) u ok. */
export function stockStatus(qtyMilli: number, minMilli: number | null): "negative" | "low" | "ok" {
  if (qtyMilli < 0) return "negative";
  if (minMilli !== null && qtyMilli <= minMilli) return "low";
  return "ok";
}

/** Cuánto comprar para volver al par: par − existencia si está bajo el mínimo; 0 si no. */
export function suggestedBuyMilli(qtyMilli: number, minMilli: number | null, parMilli: number | null): number {
  if (minMilli === null || parMilli === null) return 0;
  if (qtyMilli > minMilli) return 0;
  return Math.max(0, parMilli - qtyMilli);
}

/** Valor de la existencia en cc (half-up); null sin promedio; la existencia negativa vale 0. */
export function valueCc(qtyMilli: number, avgCc: number | null): number | null {
  if (avgCc === null) return null;
  if (qtyMilli <= 0) return 0;
  return toSafeNumber(roundHalfUp(BigInt(qtyMilli) * BigInt(avgCc), BigInt(MILLI)), "valor");
}
