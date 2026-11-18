import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveSessionContext } from "./context";
import type { DeviceLink } from "./device";
import { isMemberRole, type MemberRole } from "./roles";

/**
 * Datos que el proxy necesita para decidir rutas, leídos con la sesión de quien entra (RLS y
 * `has_permission` en la base). Nunca lanzan: ante cualquier error responden lo más
 * restrictivo (`null` / `false`).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Puesto de la membresía ACTIVA de `userId` en `orgId`; `null` si no hay o no se pudo leer. */
export async function staffRoleFor(
  session: SupabaseClient,
  userId: string,
  orgId: string,
): Promise<MemberRole | null> {
  if (typeof userId !== "string" || !UUID.test(userId) || typeof orgId !== "string" || !UUID.test(orgId)) {
    return null;
  }
  try {
    const { data, error } = await session
      .from("memberships")
      .select("role")
      .eq("user_id", userId)
      .eq("org_id", orgId)
      .eq("active", true)
      .maybeSingle<{ role: string }>();
    if (error) {
      console.error("puesto de la sesión falló", { code: error.code });
      return null;
    }
    return isMemberRole(data?.role) ? data.role : null;
  } catch (e) {
    console.error("puesto de la sesión falló", e instanceof Error ? e.message : "error");
    return null;
  }
}

/** ¿La sesión tiene `kitchen.manage` en su negocio actual (ver `resolveSessionContext`)? */
export async function kitchenAccessFor(session: SupabaseClient, device: DeviceLink | null): Promise<boolean> {
  try {
    const ctx = await resolveSessionContext(session, device);
    if (!ctx) return false;
    const { data, error } = await session.rpc("has_permission", { p_org: ctx.orgId, p_key: "kitchen.manage" });
    return !error && data === true;
  } catch (e) {
    console.error("permiso de cocina falló", e instanceof Error ? e.message : "error");
    return false;
  }
}
