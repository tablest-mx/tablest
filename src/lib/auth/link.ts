import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStaffAccount } from "./accounts";

/**
 * Vinculación de la computadora de caja: quién puede hacerla (y deshacerla).
 *
 * Solo un dueño o gerente ACTIVO de ese negocio, con sesión de correo (una cuenta
 * interna de empleado, que entra con PIN, no puede vincular computadoras), y solo a
 * una sucursal de ese mismo negocio. Todo se lee con la sesión de quien lo pide, así
 * que además aplica el RLS: no puede ver sucursales ni membresías de otro negocio.
 */

export type LinkError = "unauthenticated" | "forbidden" | "invalid";
export type LinkResult =
  | { ok: true; orgId: string; branchId: string; membershipId: string }
  | { ok: false; error: LinkError };
export type ManagerResult =
  | { ok: true; orgId: string; membershipId: string }
  | { ok: false; error: LinkError };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ¿Quien tiene la sesión es dueño o gerente activo de `orgId`, con cuenta de correo? */
export async function authorizeDeviceManager(
  caller: SupabaseClient,
  orgId: string,
): Promise<ManagerResult> {
  if (typeof orgId !== "string" || !UUID.test(orgId)) return { ok: false, error: "invalid" };

  const { data: auth, error: authError } = await caller.auth.getUser();
  if (authError || !auth.user) return { ok: false, error: "unauthenticated" };
  if (isStaffAccount(auth.user)) return { ok: false, error: "forbidden" };

  const membership = await caller
    .from("memberships")
    .select("id, role, active")
    .eq("org_id", orgId)
    .eq("user_id", auth.user.id)
    .maybeSingle<{ id: string; role: string; active: boolean }>();
  const m = membership.data;
  if (!m || !m.active || (m.role !== "owner" && m.role !== "manager")) {
    return { ok: false, error: "forbidden" };
  }
  return { ok: true, orgId: orgId.toLowerCase(), membershipId: m.id };
}

/** ¿Puede vincular esta computadora a esa sucursal de ese negocio? */
export async function authorizeDeviceLink(
  caller: SupabaseClient,
  input: { orgId: string; branchId: string },
): Promise<LinkResult> {
  if (typeof input.branchId !== "string" || !UUID.test(input.branchId)) {
    return { ok: false, error: "invalid" };
  }
  const manager = await authorizeDeviceManager(caller, input.orgId);
  if (!manager.ok) return manager;

  const branch = await caller
    .from("branches")
    .select("id")
    .eq("id", input.branchId)
    .eq("org_id", input.orgId)
    .maybeSingle<{ id: string }>();
  if (!branch.data) return { ok: false, error: "forbidden" };

  return {
    ok: true,
    orgId: manager.orgId,
    branchId: input.branchId.toLowerCase(),
    membershipId: manager.membershipId,
  };
}
