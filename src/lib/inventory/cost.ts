// Costo de recetas y de combinaciones (producto × guisado × extras × complementos), puro y sin
// imports de servidor. Costos en centésimas de centavo (cc) por unidad base; cantidades en
// milésimas de la unidad base.
//
// Regla de oro (spec §4.1/§4.7): se suma EXACTO y se redondea UNA sola vez al final (a cc,
// mitades hacia arriba). Redondear por renglón perdería el costo de los insumos baratos
// (sal: 2 g × 80 cc/g = 160 cc = 1.6 ¢, que por renglón a centavos sería 2 ¢ o 0 ¢ según el caso).
//
// Un renglón por insumo:   qty_milli × costo_cc ÷ 1000 ÷ (rendimiento_bps ÷ 10000)
//                         = qty_milli × costo_cc × escala_bps ÷ (1000 × rendimiento_bps)
// donde `escala_bps` es el factor de porción (10000 = 1×) y el rendimiento null cuenta 10000.
// Los rendimientos distintos se suman con denominador común (mcm), todo en BigInt: sin tope
// intermedio; el único tope es que el total quepa en un entero seguro (si no, RangeError).
//
// Un insumo sin costo utilizable NO cuenta como costo 0: se lista en `missing` y quien llama
// muestra "costo incompleto" (sin semáforo). Sin costo utilizable es: sin entrada en el mapa,
// `lastCostCc` nulo, ≤ 0 o no entero, o `yieldBps` fuera de 1..100000 (la base lo impide con un
// CHECK; aquí también, para que una división entre cero sea imposible).

import { ZERO, assertSafeInt, lcm, roundHalfUp, toSafeNumber } from "./int";

const BPS_ONE = 10000;
const MILLI = 1000;
const MAX_YIELD_BPS = 100000;

export type ItemCost = { lastCostCc: number | null; yieldBps: number | null };
export type RecipeLine = { itemId: string; qtyMilli: number };

export type CostResult = { totalCc: number; missing: string[] };

type Part = { lines: readonly RecipeLine[]; scaleBps: number };

/** Costo y rendimiento válidos de un insumo, o null si no hay costo utilizable. */
function usable(cost: ItemCost | undefined): { costCc: number; yieldBps: number } | null {
  if (!cost) return null;
  const { lastCostCc, yieldBps } = cost;
  if (lastCostCc == null || !Number.isSafeInteger(lastCostCc) || lastCostCc <= 0) return null;
  if (yieldBps == null) return { costCc: lastCostCc, yieldBps: BPS_ONE };
  if (!Number.isSafeInteger(yieldBps) || yieldBps < 1 || yieldBps > MAX_YIELD_BPS) return null;
  return { costCc: lastCostCc, yieldBps };
}

function accumulate(parts: readonly Part[], costs: ReadonlyMap<string, ItemCost>): CostResult {
  // numeradores exactos agrupados por rendimiento (el denominador de cada renglón es 1000 × rendimiento)
  const numByYield = new Map<number, bigint>();
  const missing: string[] = [];
  const seen = new Set<string>();

  for (const part of parts) {
    for (const line of part.lines) {
      assertSafeInt(line.qtyMilli, `qtyMilli de ${line.itemId}`);
      const c = usable(costs.get(line.itemId));
      if (!c) {
        if (!seen.has(line.itemId)) {
          seen.add(line.itemId);
          missing.push(line.itemId);
        }
        continue;
      }
      const num = BigInt(line.qtyMilli) * BigInt(c.costCc) * BigInt(part.scaleBps);
      numByYield.set(c.yieldBps, (numByYield.get(c.yieldBps) ?? ZERO) + num);
    }
  }

  let common = BigInt(1);
  for (const y of numByYield.keys()) common = lcm(common, BigInt(y));
  let numerator = ZERO;
  for (const [y, num] of numByYield) numerator += num * (common / BigInt(y));
  const totalCc = toSafeNumber(roundHalfUp(numerator, BigInt(MILLI) * common), "totalCc");
  return { totalCc, missing };
}

/**
 * Costo exacto de una receta, redondeado una sola vez a cc.
 * `missing` lista (sin repetir, en orden de aparición) los insumos sin costo utilizable; el total
 * excluye esos renglones, así que con `missing` no vacío el costo es INCOMPLETO. Una receta vacía
 * da 0 sin faltantes (el hueco de receta lo detecta quien llama). Lanza RangeError si una cantidad
 * no es un entero seguro ≥ 0 o si el total no cabe en un entero seguro.
 */
export function recipeCostCc(lines: readonly RecipeLine[], costs: ReadonlyMap<string, ItemCost>): CostResult {
  return accumulate([{ lines, scaleBps: BPS_ONE }], costs);
}

export type ComboInput = {
  /** Receta del producto (siempre, sin escalar). */
  base: RecipeLine[];
  /** Consumo del guisado elegido; se escala con `portion.guisadoBps`. */
  guisado: RecipeLine[];
  /** Consumo de cada guisado extra elegido (uno por opción); se escala con `portion.extraBps`. */
  extras: RecipeLine[][];
  /** Consumo de cada complemento elegido (crema, aguacate…); NUNCA se escala. */
  complementos: RecipeLine[][];
  /** Factor de porción en bps por grupo (10000 = 1×; pambazo/huarache 15000, extra 5000). */
  portion: { guisadoBps: number; extraBps: number };
};

/**
 * Costo de una combinación producto × guisado × extras × complementos. El factor de porción
 * escala SOLO guisado y extras (spec §4.7); la base y los complementos quedan igual. Mismo
 * contrato que `recipeCostCc`: suma exacta, un solo redondeo a cc, `missing` sin repetir
 * (en orden base, guisado, extras, complementos). Lanza RangeError si un factor de porción no es
 * un entero seguro ≥ 0.
 */
export function comboCostCc(c: ComboInput, costs: ReadonlyMap<string, ItemCost>): CostResult {
  assertSafeInt(c.portion.guisadoBps, "portion.guisadoBps");
  assertSafeInt(c.portion.extraBps, "portion.extraBps");
  return accumulate(
    [
      { lines: c.base, scaleBps: BPS_ONE },
      { lines: c.guisado, scaleBps: c.portion.guisadoBps },
      ...c.extras.map((lines) => ({ lines, scaleBps: c.portion.extraBps })),
      ...c.complementos.map((lines) => ({ lines, scaleBps: BPS_ONE })),
    ],
    costs,
  );
}
