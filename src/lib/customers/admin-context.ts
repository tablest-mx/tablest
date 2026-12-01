import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveSessionContext } from "@/lib/auth/context";
import type { DeviceLink } from "@/lib/auth/device";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import type { CustomerResult } from "./errors";

/** Contexto de administración de clientes: la sesión de quien llama (el RLS sigue activo) y su negocio. */
export type CustomersCtx = { db: SupabaseClient; orgId: string };

const fail = (error: "unauthenticated" | "forbidden" | "failed"): { ok: false; error: typeof error } => ({
  ok: false,
  error,
});

/**
 * Núcleo de `requireCustomersCtx` con la sesión y la vinculación dadas (lo que se prueba).
 * Exige una sesión CON CORREO (dueño o gerente: la cuenta de empleado con PIN nunca ve teléfonos)
 * y `customer.manage` en el negocio. `orgId` solo elige entre los negocios propios. La base vuelve
 * a exigir ambas cosas en cada lectura y escritura (`customer_access`).
 */
export async function customersCtxFrom(
  session: SupabaseClient,
  device: DeviceLink | null,
  orgId?: string | null,
): Promise<CustomerResult<CustomersCtx>> {
  const ctx = await resolveSessionContext(session, device, orgId ?? null);
  if (!ctx) return fail("unauthenticated");
  if (ctx.staff) return fail("forbidden");

  const { data, error } = await session.rpc("has_permission", { p_org: ctx.orgId, p_key: "customer.manage" });
  if (error) return fail("failed");
  if (data !== true) return fail("forbidden");
  return { ok: true, data: { db: session, orgId: ctx.orgId } };
}

/** Contexto de administración de clientes para la petición actual (sesión y caja reales). */
export async function requireCustomersCtx(orgId?: string | null): Promise<CustomerResult<CustomersCtx>> {
  try {
    return await customersCtxFrom(await createServerClient(), await readDevice(), orgId);
  } catch (e) {
    console.error("requireCustomersCtx falló", e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}
