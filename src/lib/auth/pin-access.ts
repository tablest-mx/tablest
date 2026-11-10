import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { STAFF_EMAIL_DOMAIN } from "@/config/app";
import { hashPin, isValidPin } from "./pin";

/**
 * Entrada con PIN en la computadora de caja.
 *
 * Reparto de trabajo:
 *   - El servidor (aquí) calcula el hash del PIN tecleado con el secreto PIN_PEPPER.
 *   - La base (`pin_attempt`, solo `service_role`) compara, cuenta intentos y bloquea
 *     bajo candado de fila: es atómico aunque lleguen muchos intentos a la vez.
 *   - Si el PIN es correcto, el servidor abre la sesión del empleado sin que exista
 *     ninguna credencial permanente (ver `openStaffSession`).
 *
 * `admin` es el cliente con clave de servicio; `session` es el cliente que guarda la
 * sesión del navegador (cookies). Nunca se verifica un enlace con el cliente `admin`:
 * dejaría la sesión del empleado dentro del cliente de servicio.
 */

export type PinFailure = "invalid" | "locked" | "inactive";
export type PinAttempt = { status: "ok"; userId: string } | { status: PinFailure };
export type UnlockResult = { ok: true } | { ok: false; reason: PinFailure };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DUMMY_ORG = "00000000-0000-4000-8000-000000000000";
const DUMMY_PIN = "0000";

/**
 * Un intento de PIN contra una membresía del negocio vinculado.
 *
 * Siempre se calcula exactamente un hash (bcrypt), también cuando el id o el PIN
 * están mal formados o la membresía no existe o está inactiva: el tiempo de
 * respuesta no delata nada de eso. Un PIN mal formado no puede ser el correcto,
 * así que no gasta intentos del empleado.
 */
export async function attemptPin(
  admin: SupabaseClient,
  input: { orgId: string; membershipId: string; pin: string },
): Promise<PinAttempt> {
  const wellFormed =
    typeof input.orgId === "string" &&
    UUID.test(input.orgId) &&
    typeof input.membershipId === "string" &&
    UUID.test(input.membershipId) &&
    isValidPin(input.pin);

  const hash = await hashPin(wellFormed ? input.orgId : DUMMY_ORG, wellFormed ? input.pin : DUMMY_PIN);
  if (!wellFormed) return { status: "invalid" };

  const { data, error } = await admin.rpc("pin_attempt", {
    p_org: input.orgId,
    p_membership: input.membershipId,
    p_pin_hash: hash,
  });
  if (error) throw new Error(`pin_attempt: ${error.message}`);
  const row = (Array.isArray(data) ? data[0] : data) as
    | { status?: string; user_id?: string | null }
    | undefined;
  if (row?.status === "ok" && row.user_id) return { status: "ok", userId: row.user_id };
  if (row?.status === "locked" || row?.status === "inactive") return { status: row.status };
  return { status: "invalid" };
}

/**
 * Abre la sesión de una cuenta interna de empleado en `session`.
 *
 * La cuenta no tiene contraseña (ni puede tenerla: lo impide la base). El servidor
 * pide a Auth, con la clave de servicio, un enlace de un solo uso para ese usuario
 * (no se envía ningún correo: el dominio `.invalid` no existe) y lo canjea en el
 * acto. El enlace queda consumido: no sobrevive ninguna credencial reutilizable.
 *
 * Defensa en profundidad: se niega a abrir sesión de una cuenta que no sea interna,
 * aunque la base ya lo haya comprobado.
 */
export async function openStaffSession(
  admin: SupabaseClient,
  session: SupabaseClient,
  userId: string,
): Promise<void> {
  const found = await admin.auth.admin.getUserById(userId);
  const user = found.data?.user;
  if (found.error || !user?.email) throw new Error("openStaffSession: usuario no encontrado");
  const internal =
    user.email.toLowerCase().endsWith(`@${STAFF_EMAIL_DOMAIN}`) && user.app_metadata?.staff === true;
  if (!internal) throw new Error("openStaffSession: no es una cuenta interna de empleado");

  const link = await admin.auth.admin.generateLink({ type: "magiclink", email: user.email });
  const tokenHash = link.data?.properties?.hashed_token;
  if (link.error || !tokenHash) throw new Error("openStaffSession: no se pudo generar el acceso");

  const verified = await session.auth.verifyOtp({ token_hash: tokenHash, type: "email" });
  if (verified.error || !verified.data.session || verified.data.user?.id !== userId) {
    throw new Error("openStaffSession: no se pudo abrir la sesión");
  }
}

/**
 * Entrada completa: verifica el PIN contra el negocio de la computadora vinculada
 * y, solo si es correcto, abre la sesión del empleado en `session`.
 */
export async function unlockStaff(
  admin: SupabaseClient,
  session: SupabaseClient,
  device: { orgId: string },
  membershipId: string,
  pin: string,
): Promise<UnlockResult> {
  const attempt = await attemptPin(admin, { orgId: device.orgId, membershipId, pin });
  if (attempt.status !== "ok") return { ok: false, reason: attempt.status };
  await openStaffSession(admin, session, attempt.userId);
  return { ok: true };
}

export interface PinStaff {
  id: string;
  displayName: string;
}

/** Empleados que pueden entrar con PIN en un negocio: activos, con PIN, cuenta interna. */
export async function listPinStaff(admin: SupabaseClient, orgId: string): Promise<PinStaff[]> {
  if (typeof orgId !== "string" || !UUID.test(orgId)) return [];
  const { data, error } = await admin.rpc("list_pin_staff", { p_org: orgId });
  if (error) throw new Error(`list_pin_staff: ${error.message}`);
  return ((data ?? []) as { id: string; display_name: string }[]).map((r) => ({
    id: r.id,
    displayName: r.display_name,
  }));
}
