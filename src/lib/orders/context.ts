import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveSessionContext } from "@/lib/auth/context";
import type { DeviceLink } from "@/lib/auth/device";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import { fail, type OrderResult } from "./errors";
import type { OrderCtx } from "./service";

export type { OrderCtx } from "./service";
export type OrderPermission = "order.manage" | "shift.manage" | "payment.take";

/** Núcleo de `requireOrderCtx` con la sesión y la vinculación dadas (lo que se prueba). */
export async function orderCtxFrom(
  session: SupabaseClient,
  device: DeviceLink | null,
  permission: OrderPermission,
  explicitOrgId?: string | null,
): Promise<OrderResult<OrderCtx>> {
  const ctx = await resolveSessionContext(session, device, explicitOrgId);
  if (!ctx) return fail("unauthenticated");
  // La sucursal sale SOLO de la cookie de vinculación firmada, y únicamente si es del negocio
  // de la sesión. Sin caja vinculada no hay sucursal: "vincula esta computadora".
  if (!device || !device.branchId || device.orgId.toLowerCase() !== ctx.orgId) {
    return fail("no_device");
  }
  const { data, error } = await session.rpc("has_permission", {
    p_org: ctx.orgId,
    p_key: permission,
  });
  if (error) return fail("failed");
  if (data !== true) return fail("forbidden");
  // Cliente de la sesión de quien llama: el RLS y `auth.uid()` siguen activos en cada llamada.
  return {
    ok: true,
    data: { db: session, orgId: ctx.orgId, branchId: device.branchId.toLowerCase() },
  };
}

/**
 * Contexto de cuentas y turnos para la petición actual: negocio de la sesión, sucursal de la
 * caja vinculada (nunca de un dato del navegador). `explicitOrgId` solo elige entre negocios
 * propios. Comprueba el permiso como comodidad; la base lo vuelve a exigir en cada función.
 */
export async function requireOrderCtx(
  permission: OrderPermission,
  explicitOrgId?: string | null,
): Promise<OrderResult<OrderCtx>> {
  try {
    return await orderCtxFrom(
      await createServerClient(),
      await readDevice(),
      permission,
      explicitOrgId,
    );
  } catch (e) {
    console.error("requireOrderCtx falló", e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}
