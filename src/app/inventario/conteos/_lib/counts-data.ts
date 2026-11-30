import type { VoidedLine } from "@/lib/inventory/count-view";
import type { InvCtx } from "@/lib/inventory/types";

/**
 * Lecturas de apoyo de la pantalla (sin tocar el servicio): si ya hay un conteo en la sucursal
 * (conteo inicial hecho) y las líneas anuladas que descontaron insumos y aún no se revierten.
 * Mejor esfuerzo: si una lectura falla, la pantalla sigue (el reverso queda con código de línea).
 */
export async function loadCountsContext(ctx: InvCtx): Promise<{ hasCount: boolean; voided: VoidedLine[] }> {
  if (!ctx.branchId) return { hasCount: false, voided: [] };
  const empty = { hasCount: false, voided: [] as VoidedLine[] };
  try {
    const counted = await ctx.db
      .from("inventory_movements")
      .select("id")
      .eq("org_id", ctx.orgId)
      .eq("branch_id", ctx.branchId)
      .eq("kind", "count")
      .limit(1);
    const hasCount = !counted.error && (counted.data?.length ?? 0) > 0;

    const sales = await ctx.db
      .from("inventory_movements")
      .select("order_item_id")
      .eq("org_id", ctx.orgId)
      .eq("branch_id", ctx.branchId)
      .eq("kind", "sale")
      .order("recorded_at", { ascending: false })
      .limit(400);
    if (sales.error) return { ...empty, hasCount };
    const ids = [...new Set(((sales.data ?? []) as { order_item_id: string | null }[]).map((r) => r.order_item_id).filter((x): x is string => !!x))].slice(0, 200);
    if (ids.length === 0) return { hasCount, voided: [] };

    const [reversed, lines] = await Promise.all([
      ctx.db.from("inventory_movements").select("order_item_id").eq("org_id", ctx.orgId).eq("kind", "reversal").in("order_item_id", ids),
      ctx.db
        .from("order_items")
        .select("id, name_snapshot, qty, voided_at")
        .eq("org_id", ctx.orgId)
        .eq("status", "void")
        .in("id", ids)
        .order("voided_at", { ascending: false })
        .limit(50),
    ]);
    if (reversed.error || lines.error) return { ...empty, hasCount };
    const done = new Set(((reversed.data ?? []) as { order_item_id: string }[]).map((r) => r.order_item_id));
    const voided = ((lines.data ?? []) as { id: string; name_snapshot: string; qty: number; voided_at: string | null }[])
      .filter((l) => !done.has(l.id))
      .map((l) => ({ id: l.id, name: l.name_snapshot, qty: l.qty, voidedAt: l.voided_at }));
    return { hasCount, voided };
  } catch (e) {
    console.error("conteos: lectura de apoyo falló", e instanceof Error ? e.message : "error");
    return empty;
  }
}
