import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStaffAccount } from "@/lib/auth/accounts";
import { resolveSessionContext } from "@/lib/auth/context";
import type { DeviceLink } from "@/lib/auth/device";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import { fail, ok, type OrderResult } from "@/lib/orders/errors";
import type { ReportsCtx } from "./service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Núcleo de `requireReportsCtx` con la sesión y la vinculación dadas (lo que se prueba).
 *
 * Exige `reports.view` en el negocio de la sesión y una sesión CON CORREO (dueño o gerente): una
 * cuenta de empleado con PIN (cajero, mesero, cocina) nunca ve reportes. La sucursal es la que se
 * elige (`branchId`), que debe ser una sucursal del negocio (se lee con la sesión: RLS); si no se
 * elige, la de la caja vinculada si es del negocio; si no hay ninguna, `no_device` (la pantalla le
 * pide elegir una). La base vuelve a exigir el permiso y la sucursal en cada llamada.
 */
export async function reportsCtxFrom(
  session: SupabaseClient,
  device: DeviceLink | null,
  explicitOrgId?: string | null,
  explicitBranchId?: string | null,
): Promise<OrderResult<ReportsCtx>> {
  const ctx = await resolveSessionContext(session, device, explicitOrgId);
  if (!ctx) return fail("unauthenticated");
  if (ctx.staff) return fail("forbidden");

  const { data, error } = await session.rpc("has_permission", { p_org: ctx.orgId, p_key: "reports.view" });
  if (error) return fail("failed");
  if (data !== true) return fail("forbidden");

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
  const deviceBranch =
    device && device.branchId && device.orgId.toLowerCase() === ctx.orgId ? device.branchId.toLowerCase() : null;
  return deviceBranch ? ok({ db: session, orgId: ctx.orgId, branchId: deviceBranch }) : fail("no_device");
}

/**
 * Negocios cuyos reportes puede ver la sesión: cuenta CON CORREO (nunca una cuenta interna de
 * empleado) con membresía activa y `reports.view` en el negocio. Es el mismo criterio de
 * `reportsCtxFrom` (y de la base), así /reportes y /reportes/export responden igual.
 */
export async function reportOrgIdsFor(session: SupabaseClient): Promise<string[]> {
  const { data: auth, error: authError } = await session.auth.getUser();
  if (authError || !auth.user || isStaffAccount(auth.user)) return [];
  const { data, error } = await session
    .from("memberships")
    .select("org_id")
    .eq("user_id", auth.user.id)
    .eq("active", true);
  if (error || !data) return [];
  const ids = [...new Set((data as { org_id: string }[]).map((m) => m.org_id.toLowerCase()))];
  const allowed = await Promise.all(
    ids.map(async (id) => {
      const r = await session.rpc("has_permission", { p_org: id, p_key: "reports.view" });
      return !r.error && r.data === true ? id : null;
    }),
  );
  return allowed.filter((id): id is string => id !== null);
}

/** Contexto de reportes para la petición actual (sesión y caja vinculada reales). */
export async function requireReportsCtx(
  explicitOrgId?: string | null,
  explicitBranchId?: string | null,
): Promise<OrderResult<ReportsCtx>> {
  try {
    return await reportsCtxFrom(await createServerClient(), await readDevice(), explicitOrgId, explicitBranchId);
  } catch (e) {
    console.error("requireReportsCtx falló", e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}
