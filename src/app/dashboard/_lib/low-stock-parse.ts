// Lectura pura (sin servidor) de la respuesta de `inventory_low_stock` para la tarjeta del tablero.

import type { BaseUnit } from "@/lib/inventory/units";

export type LowStockItem = { name: string; unit: BaseUnit; qtyMilli: number; buyMilli: number; negative: boolean };
export type LowStockCard = { branchId: string; branchName: string; items: LowStockItem[]; total: number };

export const LOW_STOCK_MAX_ITEMS = 5;

const UNITS = new Set(["g", "ml", "pza"]);
const int = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

/**
 * Renglones válidos de la respuesta (los mal formados se descartan, nunca rompen el tablero), los
 * faltantes primero y luego los más escasos; se muestran pocos y `total` cuenta todos.
 */
export function parseLowStock(branch: { id: string; name: string }, raw: unknown): LowStockCard {
  if (!Array.isArray(raw)) return { branchId: branch.id, branchName: branch.name, items: [], total: 0 };
  const rows: LowStockItem[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r.name !== "string" || typeof r.base_unit !== "string" || !UNITS.has(r.base_unit)) continue;
    if (!int(r.qty_milli) || !int(r.buy_milli)) continue;
    rows.push({
      name: r.name,
      unit: r.base_unit as BaseUnit,
      qtyMilli: r.qty_milli,
      buyMilli: r.buy_milli,
      negative: r.negative === true,
    });
  }
  rows.sort((a, b) => Number(b.negative) - Number(a.negative) || a.qtyMilli - b.qtyMilli || a.name.localeCompare(b.name, "es"));
  return { branchId: branch.id, branchName: branch.name, items: rows.slice(0, LOW_STOCK_MAX_ITEMS), total: rows.length };
}
