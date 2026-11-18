import type { SupabaseClient } from "@supabase/supabase-js";
import { fail, mapRpcError, ok, type OrderResult } from "@/lib/orders/errors";

// Modalidad de cocina por negocio (0041). Sin imports de servidor: la usan la pantalla de ajustes,
// las acciones, la caja y las pruebas. La escritura llama SOLO a `set_kitchen_mode` (dueño o
// gerente activo con correo; la base lo exige); la lectura depende del RLS (miembros activos).

export type KitchenCtx = { db: SupabaseClient; orgId: string };

/** `printer`: la comanda se imprime como siempre. `screen`: las rondas llegan a /cocina. */
export type KitchenMode = "printer" | "screen";
export const KITCHEN_MODES: readonly KitchenMode[] = ["printer", "screen"];
export const DEFAULT_KITCHEN_MODE: KitchenMode = "printer";

/** Entrada a modalidad válida, o null. */
export function parseKitchenMode(input: unknown): KitchenMode | null {
  return input === "printer" || input === "screen" ? input : null;
}

function logFailure(where: string, error: { code?: string; message?: string }) {
  const key = mapRpcError(error);
  if (key === "failed") console.error("cocina: error de base", where, error.code || "sin codigo");
  return fail(key);
}

/**
 * Modalidad del negocio. Sin fila: `printer`. Si el negocio no es visible para la sesión (otro
 * negocio, sin sesión o membresía inactiva): `forbidden`.
 */
export async function getKitchenMode(ctx: KitchenCtx): Promise<OrderResult<KitchenMode>> {
  const settings = await ctx.db
    .from("kitchen_settings")
    .select("mode")
    .eq("org_id", ctx.orgId)
    .maybeSingle<{ mode: string }>();
  if (settings.error) return logFailure("kitchen_settings", settings.error);
  if (settings.data) return ok(parseKitchenMode(settings.data.mode) ?? DEFAULT_KITCHEN_MODE);

  const org = await ctx.db.from("orgs").select("id").eq("id", ctx.orgId).maybeSingle<{ id: string }>();
  if (org.error) return logFailure("orgs", org.error);
  if (!org.data) return fail("forbidden");
  return ok(DEFAULT_KITCHEN_MODE);
}

/**
 * Guarda la modalidad. Entrada mal formada: `invalid` sin llegar a la base. Solo dueño o gerente
 * activo con correo; los demás reciben `forbidden` de la base.
 */
export async function saveKitchenMode(ctx: KitchenCtx, mode: unknown): Promise<OrderResult<KitchenMode>> {
  const wanted = parseKitchenMode(mode);
  if (!wanted) return fail("invalid");
  const { data, error } = await ctx.db.rpc("set_kitchen_mode", { p_org: ctx.orgId, p_mode: wanted });
  if (error) return logFailure("set_kitchen_mode", error);
  const saved = parseKitchenMode(data);
  return saved ? ok(saved) : fail("failed");
}
