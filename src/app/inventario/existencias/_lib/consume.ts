import "server-only";
import type { InvCtx, InvResult } from "@/lib/inventory/types";

/**
 * ¿Está activo el descuento por venta en la sucursal? Lectura directa de `inventory_branch_settings`
 * (la base la deja leer a quien tiene `inventory.view`); sin fila, está apagado.
 */
export async function loadConsumeEnabled(ctx: InvCtx): Promise<InvResult<boolean>> {
  if (!ctx.branchId) return { ok: true, data: false };
  const { data, error } = await ctx.db
    .from("inventory_branch_settings")
    .select("consume_enabled")
    .eq("org_id", ctx.orgId)
    .eq("branch_id", ctx.branchId)
    .maybeSingle<{ consume_enabled: boolean }>();
  if (error) {
    console.error("inventario: no se pudo leer el descuento por venta", error.code ?? "error");
    return { ok: false, error: "failed" };
  }
  return { ok: true, data: data?.consume_enabled === true };
}
