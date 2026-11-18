import { fail, mapRpcError, ok, type OrderResult } from "@/lib/orders/errors";
import { getKitchenMode, type KitchenCtx } from "./config";
import { parseRoundStates, type AccountKitchen } from "./integration";

// Lectura de cocina para la cuenta (Tarea 6). Sin imports de servidor. No hay función nueva en la
// base ni se debilita nada: la modalidad la lee cualquier miembro activo (`kitchen_settings`) y el
// estado de las rondas lo lee quien tiene `order.manage` o `kitchen.manage` en ese negocio (RLS
// de `kitchen_rounds`); quien no tiene ninguno de los dos recibe la modalidad y cero rondas.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Modalidad vigente y estado de las rondas de una cuenta. Errores: `invalid` (id mal formado),
 * `forbidden` (el negocio no es visible para la sesión), `failed`.
 */
export async function getAccountKitchen(ctx: KitchenCtx, orderId: string): Promise<OrderResult<AccountKitchen>> {
  if (typeof orderId !== "string" || !UUID.test(orderId)) return fail("invalid");
  const mode = await getKitchenMode(ctx);
  if (!mode.ok) return mode;
  const rows = await ctx.db
    .from("kitchen_rounds")
    .select("round, status")
    .eq("org_id", ctx.orgId)
    .eq("order_id", orderId.toLowerCase())
    .order("round");
  if (rows.error) {
    const key = mapRpcError(rows.error);
    if (key === "failed") console.error("cocina: error de base", "kitchen_rounds", rows.error.code || "sin codigo");
    return fail(key);
  }
  return ok({ mode: mode.data, rounds: parseRoundStates(rows.data) });
}
