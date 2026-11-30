import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveSessionContext } from "@/lib/auth/context";
import type { DeviceLink } from "@/lib/auth/device";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import type { PrintCtx, R } from "./stations-service";

const fail = (error: "unauthenticated" | "forbidden" | "failed"): { ok: false; error: typeof error } => ({ ok: false, error });

/**
 * Núcleo de `requirePrintCtx` con la sesión y la vinculación dadas (lo que se prueba).
 *
 * La estación y la cuenta solo operan desde un equipo vinculado: el negocio y la sucursal salen de
 * la vinculación (cookie firmada, verificada en la base por `readDevice`), nunca de los
 * argumentos. La sesión debe ser miembro de ese negocio (incluye cuentas de empleado con PIN) y
 * tener `payment.take` u `order.manage`. La base vuelve a exigir el permiso en cada RPC.
 */
export async function printCtxFrom(session: SupabaseClient, device: DeviceLink | null): Promise<R<PrintCtx>> {
  if (!device) return fail("forbidden");
  const ctx = await resolveSessionContext(session, device, device.orgId);
  if (!ctx) return fail("unauthenticated");
  if (ctx.orgId.toLowerCase() !== device.orgId.toLowerCase()) return fail("forbidden");

  for (const key of ["payment.take", "order.manage"]) {
    const { data, error } = await session.rpc("has_permission", { p_org: ctx.orgId, p_key: key });
    if (error) return fail("failed");
    if (data === true) return { ok: true, data: { db: session, orgId: ctx.orgId, branchId: device.branchId.toLowerCase() } };
  }
  return fail("forbidden");
}

/** Contexto de impresión para la petición actual (sesión y equipo vinculado reales). */
export async function requirePrintCtx(): Promise<R<PrintCtx>> {
  try {
    return await printCtxFrom(await createServerClient(), await readDevice());
  } catch (e) {
    console.error("requirePrintCtx falló", e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}
