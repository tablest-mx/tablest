import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStaffAccount, staffOrgId } from "./accounts";
import type { DeviceLink } from "./device";
import type { MemberRole } from "./roles";

/**
 * Negocio ACTUAL de la sesión: en qué negocio, y como qué membresía, está operando
 * quien hace la petición. Lo usan `can()` y la autorización con PIN de gerente.
 *
 * El negocio nunca se toma tal cual del navegador. Sale de:
 *   - Cuenta interna de empleado (entró con PIN): el negocio de la cookie de
 *     vinculación de la caja (firmada), que además debe ser el de su cuenta
 *     (`app_metadata.org_id`). Sin caja vinculada a su negocio no hay negocio actual.
 *   - Cuenta con correo: una de SUS membresías activas (leídas con su sesión, RLS):
 *       1. la que se eligió explícitamente (`explicitOrgId`, el mismo mecanismo que
 *          `/staff?org=`), solo si es suya; si no lo es, no hay negocio actual;
 *       2. si no se eligió: la del negocio de la caja vinculada, si es miembro;
 *       3. si no: su única membresía;
 *       4. con varios negocios y sin elección: ninguno. No se adivina.
 * En todos los casos la membresía debe estar activa.
 */

export interface SessionContext {
  userId: string;
  orgId: string;
  membershipId: string;
  role: MemberRole;
  /** Cuenta interna de empleado (sesión abierta con PIN). */
  staff: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface OwnMembership {
  id: string;
  org_id: string;
  role: SessionContext["role"];
  active: boolean;
}

export async function resolveSessionContext(
  session: SupabaseClient,
  device: DeviceLink | null,
  explicitOrgId?: string | null,
): Promise<SessionContext | null> {
  const { data: auth, error: authError } = await session.auth.getUser();
  const user = auth?.user;
  if (authError || !user) return null;

  const explicit = explicitOrgId == null ? null : explicitOrgId;
  if (explicit !== null && (typeof explicit !== "string" || !UUID.test(explicit))) return null;
  const wanted = explicit?.toLowerCase() ?? null;

  const { data, error } = await session
    .from("memberships")
    .select("id, org_id, role, active")
    .eq("user_id", user.id)
    .eq("active", true);
  if (error) return null;
  const own = ((data ?? []) as OwnMembership[]).filter((m) => m.active);
  const inOrg = (orgId: string) => own.find((m) => m.org_id.toLowerCase() === orgId) ?? null;

  const staff = isStaffAccount(user);
  let chosen: OwnMembership | null;
  if (staff) {
    const orgId = device?.orgId.toLowerCase() ?? null;
    if (!orgId || staffOrgId(user) !== orgId) return null;
    if (wanted !== null && wanted !== orgId) return null;
    chosen = inOrg(orgId);
  } else if (wanted !== null) {
    chosen = inOrg(wanted);
  } else {
    const onDevice = device ? inOrg(device.orgId.toLowerCase()) : null;
    chosen = onDevice ?? (own.length === 1 ? own[0] : null);
  }
  if (!chosen) return null;

  return {
    userId: user.id,
    orgId: chosen.org_id.toLowerCase(),
    membershipId: chosen.id,
    role: chosen.role,
    staff,
  };
}
