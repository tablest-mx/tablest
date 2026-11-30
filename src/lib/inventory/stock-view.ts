// Ayudas puras de presentación de existencias (sin textos de interfaz: las pantallas traducen).

import type { ShoppingRow } from "./types";
import { formatQty } from "./units";

/** Valor total de las existencias en cc; los insumos sin costo no suman. */
export function totalValueCc(rows: readonly { valueCc: number | null }[]): number {
  return rows.reduce((sum, r) => sum + (r.valueCc ?? 0), 0);
}

/**
 * Lista de compras como texto plano para copiar (WhatsApp). El encabezado es fijo en español;
 * las pantallas que necesiten otro idioma arman su propio texto con las filas.
 */
export function shoppingListText<T extends Pick<ShoppingRow, "name" | "buyMilli" | "unitLabel">>(rows: readonly T[]): string {
  if (rows.length === 0) return "";
  return ["Lista de compras", ...rows.map((r) => `- ${r.name}: ${formatQty(r.buyMilli)} ${r.unitLabel}`)].join("\n");
}
