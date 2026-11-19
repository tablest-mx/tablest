import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerClient } from "@/lib/supabase/server";
import { resolveSessionContext } from "./context";
import type { DeviceLink } from "./device";
import { isGrantable } from "./permission-rules";
import { EDITABLE_ROLES, ROLES, type MemberRole } from "./roles";
import { readDevice } from "./session";

/**
 * Permisos finos por negocio.
 *
 * Qué puede cada rol vive en `role_permissions` (editable por negocio). La respuesta
 * la da siempre la base (`has_permission`) para el usuario de la sesión: aquí no se
 * guarda ni se cachea nada, así que un cambio del dueño vale en la siguiente petición.
 */

/** Puestos: ver `./roles` (puro, lo usan también el proxy y las pantallas). */
export { EDITABLE_ROLES, ROLES, type MemberRole };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERMISSION_KEY = /^[a-z_]+\.[a-z_]+$/;

export const isPermissionKey = (key: unknown): key is string =>
  typeof key === "string" && key.length <= 100 && PERMISSION_KEY.test(key);

/** `can` con la sesión y la vinculación dadas (lo que usa `can` y se puede probar). */
export async function canWith(
  session: SupabaseClient,
  device: DeviceLink | null,
  permissionKey: string,
  orgId?: string | null,
): Promise<boolean> {
  if (!isPermissionKey(permissionKey)) return false;
  const ctx = await resolveSessionContext(session, device, orgId);
  if (!ctx) return false;
  const { data, error } = await session.rpc("has_permission", {
    p_org: ctx.orgId,
    p_key: permissionKey,
  });
  return !error && data === true;
}

/**
 * ¿La sesión actual tiene ese permiso en su negocio actual?
 *
 * El negocio se resuelve en el servidor (ver `resolveSessionContext`): empleados con
 * PIN, el de la caja vinculada; cuentas con correo, su negocio. Quien pertenece a
 * varios negocios debe elegir uno con `orgId` (como `/staff?org=`); solo vale si es
 * uno de los suyos. Ante cualquier duda la respuesta es `false`.
 */
export async function can(permissionKey: string, orgId?: string | null): Promise<boolean> {
  try {
    return await canWith(await createServerClient(), await readDevice(), permissionKey, orgId);
  } catch (e) {
    console.error("can falló", e instanceof Error ? e.message : "error");
    return false;
  }
}

export interface PermissionMatrix {
  /** Catálogo de permisos, en orden alfabético. */
  permissions: string[];
  /** Permisos concedidos a cada rol en ese negocio. */
  granted: Record<MemberRole, string[]>;
}

/**
 * Lo que pinta la pantalla de permisos de un negocio, leído con la sesión de quien
 * entra. Devuelve `null` si no tiene `settings.manage` ahí (o no hay sesión).
 */
export async function loadPermissionMatrix(
  caller: SupabaseClient,
  orgId: string,
): Promise<PermissionMatrix | null> {
  if (typeof orgId !== "string" || !UUID.test(orgId)) return null;
  const allowed = await caller.rpc("has_permission", { p_org: orgId, p_key: "settings.manage" });
  if (allowed.error || allowed.data !== true) return null;

  const [catalog, rows] = await Promise.all([
    caller.from("permissions").select("key").order("key"),
    caller.from("role_permissions").select("role, permission_key").eq("org_id", orgId),
  ]);
  if (catalog.error || rows.error) return null;

  const granted: Record<MemberRole, string[]> = { owner: [], manager: [], cashier: [], waiter: [], cook: [] };
  for (const r of (rows.data ?? []) as { role: MemberRole; permission_key: string }[]) {
    granted[r.role]?.push(r.permission_key);
  }
  for (const role of ROLES) granted[role].sort();
  return {
    permissions: ((catalog.data ?? []) as { key: string }[]).map((p) => p.key),
    granted,
  };
}

export type PermissionEditError =
  | "unauthenticated"
  | "forbidden"
  | "owner_locked"
  | "not_allowed"
  | "invalid"
  | "failed";
export type PermissionEditResult = { ok: true } | { ok: false; error: PermissionEditError };

const fail = (error: PermissionEditError) => ({ ok: false as const, error });

/**
 * Da o quita un permiso a un rol de un negocio.
 *
 * La escritura se hace con la sesión de quien lo pide, así que quien decide es el RLS
 * de `role_permissions` (`settings.manage` en ESE negocio y nunca el rol dueño). No
 * hay UPDATE: dar es insertar la fila y quitar es borrarla. Repetir un cambio ya
 * hecho no es un error. La clave de servicio (`admin`) solo se usa para anotar el
 * cambio en la bitácora, después de que la escritura con la sesión tuvo efecto.
 */
export async function setRolePermission(
  caller: SupabaseClient,
  admin: SupabaseClient,
  input: { orgId: string; role: MemberRole; permissionKey: string; enabled: boolean },
): Promise<PermissionEditResult> {
  if (
    typeof input.orgId !== "string" ||
    !UUID.test(input.orgId) ||
    !ROLES.includes(input.role) ||
    !isPermissionKey(input.permissionKey) ||
    typeof input.enabled !== "boolean"
  ) {
    return fail("invalid");
  }

  const { data: auth, error: authError } = await caller.auth.getUser();
  if (authError || !auth.user) return fail("unauthenticated");

  const allowed = await caller.rpc("has_permission", { p_org: input.orgId, p_key: "settings.manage" });
  if (allowed.error || allowed.data !== true) return fail("forbidden");
  if (input.role === "owner") return fail("owner_locked");
  // reports.view y similares: solo puestos con correo (la base también lo rechaza).
  if (input.enabled && !isGrantable(input.role, input.permissionKey)) return fail("not_allowed");

  const known = await caller
    .from("permissions")
    .select("key")
    .eq("key", input.permissionKey)
    .maybeSingle<{ key: string }>();
  if (known.error) return fail("failed");
  if (!known.data) return fail("invalid");

  let changed: boolean;
  if (input.enabled) {
    const inserted = await caller
      .from("role_permissions")
      .insert({ org_id: input.orgId, role: input.role, permission_key: input.permissionKey });
    if (inserted.error && inserted.error.code !== "23505") {
      return fail(inserted.error.code === "42501" ? "forbidden" : "failed");
    }
    changed = !inserted.error;
  } else {
    const removed = await caller
      .from("role_permissions")
      .delete({ count: "exact" })
      .eq("org_id", input.orgId)
      .eq("role", input.role)
      .eq("permission_key", input.permissionKey);
    if (removed.error) return fail(removed.error.code === "42501" ? "forbidden" : "failed");
    changed = (removed.count ?? 0) > 0;
  }

  if (changed) {
    const own = await caller
      .from("memberships")
      .select("id")
      .eq("org_id", input.orgId)
      .eq("user_id", auth.user.id)
      .maybeSingle<{ id: string }>();
    const { error } = await admin.from("access_log").insert({
      org_id: input.orgId,
      actor_membership_id: own.data?.id ?? null,
      event: input.enabled ? "permission_granted" : "permission_revoked",
      detail: `${input.role}:${input.permissionKey}`,
    });
    if (error) console.error("access_log falló", { code: error.code });
  }
  return { ok: true };
}
