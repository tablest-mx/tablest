import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveSessionContext } from "./context";
import type { DeviceLink } from "./device";
import { isMemberRole, type MemberRole } from "./roles";

/**
 * Datos que el proxy necesita para decidir rutas, leídos con la sesión de quien entra (RLS y
 * `has_permission` en la base). Nunca lanzan.
 *
 * Un error de LECTURA (red, base caída, tiempo agotado) no es lo mismo que "no hay membresía" o
 * "equipo eliminado": se reintenta una vez y, si sigue fallando, se responde como desconocido
 * (`{ ok: false }` / `"error"`). El proxy entonces NO cierra la sesión global del empleado
 * (respondería "no disponible"); solo la cierra cuando la base confirma que no hay puesto o equipo.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Intentos ante un error de lectura (el primero y un reintento). */
const READ_ATTEMPTS = 2;

/** Puesto leído de la base: `ok: false` si no se pudo leer (distinto de "sin membresía activa"). */
export type StaffRoleRead = { ok: true; role: MemberRole | null } | { ok: false };

/**
 * Puesto de la membresía ACTIVA de `userId` en `orgId`. `{ ok: true, role: null }` solo si la base
 * respondió y no hay tal membresía (o el puesto no es uno conocido); `{ ok: false }` si la lectura
 * falló dos veces.
 */
export async function readStaffRole(session: SupabaseClient, userId: string, orgId: string): Promise<StaffRoleRead> {
  if (typeof userId !== "string" || !UUID.test(userId) || typeof orgId !== "string" || !UUID.test(orgId)) {
    return { ok: true, role: null };
  }
  for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
    try {
      const { data, error } = await session
        .from("memberships")
        .select("role")
        .eq("user_id", userId)
        .eq("org_id", orgId)
        .eq("active", true)
        .maybeSingle<{ role: string }>();
      if (error) {
        console.error("puesto de la sesión falló", { code: error.code, attempt });
        continue;
      }
      return { ok: true, role: isMemberRole(data?.role) ? data.role : null };
    } catch (e) {
      console.error("puesto de la sesión falló", e instanceof Error ? e.message : "error", { attempt });
    }
  }
  return { ok: false };
}

/** Puesto de la membresía ACTIVA de `userId` en `orgId`; `null` si no hay o no se pudo leer. */
export async function staffRoleFor(
  session: SupabaseClient,
  userId: string,
  orgId: string,
): Promise<MemberRole | null> {
  const read = await readStaffRole(session, userId, orgId);
  return read.ok ? read.role : null;
}

/**
 * ¿Sigue registrado ese equipo (`device_exists`, con la clave de servicio)? `true` o `false` si la
 * base respondió; `"error"` si no se pudo confirmar (dos intentos, o sin cliente de servicio).
 */
export async function readDeviceRegistered(
  admin: () => SupabaseClient,
  link: { deviceId: string; orgId: string; branchId: string },
): Promise<boolean | "error"> {
  for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
    try {
      const { data, error } = await admin().rpc("device_exists", {
        p_device: link.deviceId,
        p_org: link.orgId,
        p_branch: link.branchId,
      });
      if (error) {
        console.error("device_exists falló", { code: error.code, attempt });
        continue;
      }
      return data === true;
    } catch (e) {
      console.error("device_exists falló", e instanceof Error ? e.message : "error", { attempt });
    }
  }
  return "error";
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
