import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pickDashboardBranch } from "./branch";
import { parseLowStock, type LowStockCard } from "./low-stock-parse";

export const LOW_STOCK_PERMISSION = "inventory.view";

const EMPTY: LowStockCard = { branchId: "", branchName: "", items: [], total: 0 };

/**
 * Existencias bajas para el tablero: la RPC `inventory_low_stock` (exige `inventory.view` en la
 * base) de una sola sucursal. Falla en silencio: ante cualquier error, respuesta rara o sin
 * sucursal devuelve el estado vacío y el tablero no muestra la tarjeta. Quien llama ya comprobó el
 * permiso y la sesión con correo (comodidad: la base lo vuelve a exigir).
 */
export async function loadLowStock(db: SupabaseClient, orgId: string): Promise<LowStockCard> {
  try {
    const branch = await pickDashboardBranch(db, orgId);
    if (!branch) return EMPTY;
    const { data, error } = await db.rpc("inventory_low_stock", { p_org: orgId, p_branch: branch.id });
    if (error) return EMPTY;
    return parseLowStock(branch, data);
  } catch {
    return EMPTY;
  }
}
