import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveSessionContext } from "@/lib/auth/context";
import type { DeviceLink } from "@/lib/auth/device";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import { fail, ok, type OrderResult } from "@/lib/orders/errors";
import type { KitchenBoardCtx } from "./service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Núcleo de `requireKitchenCtx` con la sesión y la vinculación dadas (lo que se prueba).
 *
 * Exige `kitchen.manage` en el negocio de la sesión. La sucursal:
 *  - Empleado con PIN (cocinero): SOLO la de la caja vinculada, de su negocio; lo que pida el
 *    navegador no cuenta.
 *  - Dueño o gerente con correo: la que elige (`branchId`), que debe ser una sucursal de su
 *    negocio (se lee con su sesión: RLS); si no elige, la de la caja vinculada si es de ese
 *    negocio; si no hay ninguna, `no_device` (la pantalla le pide elegir una).
 * La base vuelve a exigir el permiso y que la sucursal sea del negocio en cada llamada.
 */
export async function kitchenCtxFrom(
  session: SupabaseClient,
  device: DeviceLink | null,
  explicitOrgId?: string | null,
  explicitBranchId?: string | null,
): Promise<OrderResult<KitchenBoardCtx>> {
  const ctx = await resolveSessionContext(session, device, explicitOrgId);
  if (!ctx) return fail("unauthenticated");

  const { data, error } = await session.rpc("has_permission", { p_org: ctx.orgId, p_key: "kitchen.manage" });
  if (error) return fail("failed");
  if (data !== true) return fail("forbidden");

  const deviceBranch =
    device && device.branchId && device.orgId.toLowerCase() === ctx.orgId ? device.branchId.toLowerCase() : null;

  if (ctx.staff) {
    return deviceBranch ? ok({ db: session, orgId: ctx.orgId, branchId: deviceBranch }) : fail("no_device");
  }

  if (explicitBranchId != null) {
    if (typeof explicitBranchId !== "string" || !UUID.test(explicitBranchId)) return fail("invalid");
    const branch = await session
      .from("branches")
      .select("id")
      .eq("org_id", ctx.orgId)
      .eq("id", explicitBranchId.toLowerCase())
      .maybeSingle<{ id: string }>();
    if (branch.error) return fail("failed");
    if (!branch.data) return fail("forbidden");
    return ok({ db: session, orgId: ctx.orgId, branchId: branch.data.id.toLowerCase() });
  }
  return deviceBranch ? ok({ db: session, orgId: ctx.orgId, branchId: deviceBranch }) : fail("no_device");
}

/** Contexto de la pantalla de cocina para la petición actual (sesión y caja vinculada reales). */
export async function requireKitchenCtx(
  explicitOrgId?: string | null,
  explicitBranchId?: string | null,
): Promise<OrderResult<KitchenBoardCtx>> {
  try {
    return await kitchenCtxFrom(await createServerClient(), await readDevice(), explicitOrgId, explicitBranchId);
  } catch (e) {
    console.error("requireKitchenCtx falló", e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}
