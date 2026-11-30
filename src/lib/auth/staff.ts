import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { STAFF_EMAIL_DOMAIN } from "@/config/app";
import { hashPin, isValidNewPin } from "./pin";
import { STAFF_ROLES, isStaffRole, type StaffRole } from "./roles";

/**
 * Administración de personal desde el servidor.
 *
 * El cliente no puede insertar membresías ni tocar columnas de PIN. Cada operación:
 *   1. identifica a quien la pide con SU sesión (`caller`, sujeto a RLS);
 *   2. comprueba con esa misma sesión que tiene `staff.manage` en ese negocio (y que
 *      es dueño si la membresía afectada es de dueño);
 *   3. solo entonces escribe con la clave de servicio (`admin`).
 * El `orgId` que llega del navegador nunca se da por bueno: los permisos se evalúan
 * en la base para el usuario de la sesión, y la membresía afectada debe ser de ese
 * mismo negocio.
 */

/**
 * Puestos que se dan de alta aquí (cuenta interna, entran con PIN): cajero, mesero y
 * cocina (ver `./roles`). Los PIN nuevos son de 5 o 6 dígitos (`isValidNewPin`, 0056); los
 * de 4 que ya existen siguen entrando. Un PIN corto no debe dar poder de administración,
 * así que gerentes y dueños tienen cuenta con correo; la base (`pin_attempt`) tampoco
 * deja entrar con PIN a una membresía de otro puesto.
 */
export { STAFF_ROLES, type StaffRole };

export type StaffError =
  | "unauthenticated"
  | "forbidden"
  | "invalid"
  | "pin_taken"
  | "not_found"
  | "last_owner"
  | "failed";

export type StaffResult<T = unknown> = ({ ok: true } & T) | { ok: false; error: StaffError };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NAME = 120;

const fail = (error: StaffError) => ({ ok: false as const, error });

interface Caller {
  userId: string;
  /** Membresía de quien pide la operación, en ese negocio (para la bitácora). */
  membershipId: string | null;
  isOwner: boolean;
}

/** Quién pide la operación y si puede administrar personal en `orgId`. */
async function authorize(
  caller: SupabaseClient,
  orgId: string,
): Promise<{ ok: true; caller: Caller } | { ok: false; error: StaffError }> {
  const { data: auth, error: authError } = await caller.auth.getUser();
  if (authError || !auth.user) return fail("unauthenticated");

  const allowed = await caller.rpc("has_permission", { p_org: orgId, p_key: "staff.manage" });
  if (allowed.error || allowed.data !== true) return fail("forbidden");

  const owner = await caller.rpc("is_org_owner", { p_org: orgId });
  if (owner.error) return fail("failed");

  const own = await caller
    .from("memberships")
    .select("id")
    .eq("org_id", orgId)
    .eq("user_id", auth.user.id)
    .maybeSingle<{ id: string }>();

  return {
    ok: true,
    caller: {
      userId: auth.user.id,
      membershipId: own.data?.id ?? null,
      isOwner: owner.data === true,
    },
  };
}

/** La membresía afectada, leída con la clave de servicio y atada al negocio. */
async function target(admin: SupabaseClient, orgId: string, membershipId: string) {
  const { data } = await admin
    .from("memberships")
    .select("id, role, active")
    .eq("id", membershipId)
    .eq("org_id", orgId)
    .maybeSingle<{ id: string; role: string; active: boolean }>();
  return data;
}

async function log(
  admin: SupabaseClient,
  orgId: string,
  membershipId: string | null,
  actor: string | null,
  event: string,
): Promise<void> {
  const { error } = await admin
    .from("access_log")
    .insert({ org_id: orgId, membership_id: membershipId, actor_membership_id: actor, event });
  if (error) console.error("access_log falló", { event, code: error.code });
}

const isPinTaken = (e: { code?: string; message?: string }) =>
  e.code === "23505" && (e.message ?? "").includes("pin_hash");

/**
 * Alta de un empleado: cuenta interna de Auth (sin correo real ni contraseña) más su
 * membresía con el hash del PIN. Si la membresía falla (p. ej. PIN repetido) se
 * borra la cuenta recién creada para no dejar huérfanas.
 * No crea dueños ni gerentes: necesitan cuenta con correo.
 * Un "PIN repetido" le dice a quien pregunta que ese PIN existe en el negocio; cada
 * vez se anota `pin_taken_probe` en la bitácora para que tantear PIN sea visible.
 */
export async function createStaff(
  caller: SupabaseClient,
  admin: SupabaseClient,
  input: { orgId: string; role: StaffRole; displayName: string; pin: string },
): Promise<StaffResult<{ membershipId: string }>> {
  const displayName = typeof input.displayName === "string" ? input.displayName.trim() : "";
  if (
    typeof input.orgId !== "string" ||
    !UUID.test(input.orgId) ||
    !isStaffRole(input.role) ||
    !displayName ||
    displayName.length > MAX_NAME ||
    !isValidNewPin(input.pin)
  ) {
    return fail("invalid");
  }

  const auth = await authorize(caller, input.orgId);
  if (!auth.ok) return auth;

  const pinHash = await hashPin(input.orgId, input.pin);

  const created = await admin.auth.admin.createUser({
    // Aleatorio y distinto del id del usuario: los compañeros ven `user_id`, y el
    // correo interno no debe poder deducirse de él.
    email: `${randomUUID()}@${STAFF_EMAIL_DOMAIN}`,
    email_confirm: true,
    app_metadata: { staff: true, org_id: input.orgId },
  });
  const userId = created.data?.user?.id;
  if (created.error || !userId) {
    console.error("alta de cuenta interna falló", { code: created.error?.code });
    return fail("failed");
  }

  const inserted = await admin
    .from("memberships")
    .insert({
      org_id: input.orgId,
      user_id: userId,
      role: input.role,
      display_name: displayName,
      pin_hash: pinHash,
      pin_length: input.pin.length,
    })
    .select("id")
    .single<{ id: string }>();

  if (inserted.error || !inserted.data) {
    const removed = await admin.auth.admin.deleteUser(userId);
    if (removed.error) console.error("no se pudo borrar la cuenta interna huérfana", { userId });
    if (inserted.error && isPinTaken(inserted.error)) {
      await log(admin, input.orgId, null, auth.caller.membershipId, "pin_taken_probe");
      return fail("pin_taken");
    }
    console.error("alta de membresía falló", { code: inserted.error?.code });
    return fail("failed");
  }

  await log(admin, input.orgId, inserted.data.id, auth.caller.membershipId, "staff_created");
  return { ok: true, membershipId: inserted.data.id };
}

/**
 * Restablece el PIN de entrada de un empleado (cajero, mesero o cocina) y levanta su bloqueo.
 * La base cierra además sus sesiones abiertas (`set_member_pin`); al desactivarlo o
 * cambiarlo de puesto, también (disparador).
 *
 * El PIN de un gerente o dueño es su firma para autorizar acciones sensibles: por
 * aquí no se toca nunca, ni el propio. Solo se lo fija él mismo, con su contraseña,
 * en `setOwnAuthorizationPin`. La base lo impone igual (`set_member_pin` exige que
 * quien lo fija sea esa misma membresía) y borra el PIN al cambiar de puesto entre
 * cajero/mesero y gerente/dueño, así que tampoco sirve degradar, poner un PIN y
 * volver a ascender.
 */
export async function resetStaffPin(
  caller: SupabaseClient,
  admin: SupabaseClient,
  input: { orgId: string; membershipId: string; pin: string },
): Promise<StaffResult> {
  if (
    typeof input.orgId !== "string" ||
    !UUID.test(input.orgId) ||
    typeof input.membershipId !== "string" ||
    !UUID.test(input.membershipId) ||
    !isValidNewPin(input.pin)
  ) {
    return fail("invalid");
  }

  const auth = await authorize(caller, input.orgId);
  if (!auth.ok) return auth;

  const member = await target(admin, input.orgId, input.membershipId);
  if (!member) return fail("not_found");
  // Solo puestos con PIN de entrada (cajero, mesero, cocina): lista cerrada, no exclusión.
  if (!isStaffRole(member.role)) return fail("forbidden");

  const pinHash = await hashPin(input.orgId, input.pin);
  const { data, error } = await admin.rpc("set_member_pin", {
    p_org: input.orgId,
    p_membership: input.membershipId,
    p_pin_hash: pinHash,
    p_pin_length: input.pin.length,
    p_actor: auth.caller.membershipId,
    p_event: "pin_reset",
  });
  if (error) {
    if (isPinTaken(error)) {
      await log(admin, input.orgId, input.membershipId, auth.caller.membershipId, "pin_taken_probe");
      return fail("pin_taken");
    }
    // El puesto cambió a gerente o dueño entre la lectura y la escritura.
    if (error.code === "42501") return fail("forbidden");
    console.error("set_member_pin falló", { code: error.code });
    return fail("failed");
  }
  return data === true ? { ok: true } : fail("not_found");
}

/**
 * Activa o desactiva una membresía. La escritura se hace con la sesión de quien lo
 * pide, así que además de la comprobación de arriba aplican el RLS de `memberships`
 * y el disparador que protege al último dueño.
 */
export async function setStaffActive(
  caller: SupabaseClient,
  admin: SupabaseClient,
  input: { orgId: string; membershipId: string; active: boolean },
): Promise<StaffResult> {
  if (
    typeof input.orgId !== "string" ||
    !UUID.test(input.orgId) ||
    typeof input.membershipId !== "string" ||
    !UUID.test(input.membershipId) ||
    typeof input.active !== "boolean"
  ) {
    return fail("invalid");
  }

  const auth = await authorize(caller, input.orgId);
  if (!auth.ok) return auth;

  const member = await target(admin, input.orgId, input.membershipId);
  if (!member) return fail("not_found");
  if (member.role === "owner" && !auth.caller.isOwner) return fail("forbidden");

  const updated = await caller
    .from("memberships")
    .update({ active: input.active }, { count: "exact" })
    .eq("id", input.membershipId)
    .eq("org_id", input.orgId);
  if (updated.error) {
    if (updated.error.message === "last_owner") return fail("last_owner");
    return fail(updated.error.code === "42501" ? "forbidden" : "failed");
  }
  if (updated.count !== 1) return fail("forbidden");

  if (member.active !== input.active) {
    await log(
      admin,
      input.orgId,
      input.membershipId,
      auth.caller.membershipId,
      input.active ? "staff_activated" : "staff_deactivated",
    );
  }
  return { ok: true };
}
