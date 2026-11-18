import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";

/**
 * Utilidades para pruebas contra Supabase LOCAL con usuarios reales.
 *
 * Los clientes que se devuelven aquí inician sesión de verdad (correo + contraseña
 * contra GoTrue) y hablan con PostgREST con un JWT firmado: es el mismo camino que
 * recorre la aplicación, no una simulación de `request.jwt.claims`.
 */

const env = loadLocalEnv();

const NO_SESSION = { auth: { persistSession: false, autoRefreshToken: false } } as const;

let admin: SupabaseClient | undefined;

/** Cliente con la clave de servicio: salta RLS. Solo para preparar y verificar datos. */
export function adminClient(): SupabaseClient {
  admin ??= createClient(env.url, env.serviceRoleKey, NO_SESSION);
  return admin;
}

/** Cliente con la clave anónima y sin sesión: lo que ve cualquiera en internet. */
export function anonClient(): SupabaseClient {
  return createClient(env.url, env.anonKey, NO_SESSION);
}

function must<T>(result: { data: T | null; error: { message: string } | null }, what: string): T {
  if (result.error || result.data === null) {
    throw new Error(`${what}: ${result.error?.message ?? "sin datos"}`);
  }
  return result.data;
}

export interface TestUser {
  userId: string;
  email: string;
  /** Contraseña de la cuenta de prueba (para probar la reautenticación). */
  password: string;
  /** Cliente con sesión iniciada como este usuario (JWT real). */
  client: SupabaseClient;
}

/** Crea un usuario real de autenticación (sin membresía) e inicia sesión con él. */
export async function createUser(label = "user"): Promise<TestUser> {
  const email = `${label}-${randomUUID()}@test.local`;
  const password = randomUUID();
  const created = await adminClient().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (created.error || !created.data.user) {
    throw new Error(`crear usuario: ${created.error?.message ?? "sin usuario"}`);
  }
  const client = createClient(env.url, env.anonKey, NO_SESSION);
  const signedIn = await client.auth.signInWithPassword({ email, password });
  if (signedIn.error || !signedIn.data.session) {
    throw new Error(`iniciar sesión: ${signedIn.error?.message ?? "sin sesión"}`);
  }
  return { userId: created.data.user.id, email, password, client };
}

export interface OrgWithOwner extends TestUser {
  orgId: string;
  branchId: string;
  membershipId: string;
}

/**
 * Crea un negocio completo con el cliente de servicio (inserciones directas):
 * negocio (el disparador siembra `role_permissions`), una sucursal, un usuario
 * real y su membresía de dueño. Devuelve un cliente autenticado como ese dueño.
 */
export async function createOrgWithOwner(name: string): Promise<OrgWithOwner> {
  const db = adminClient();
  const org = must(
    await db.from("orgs").insert({ name }).select("id").single<{ id: string }>(),
    "crear negocio",
  );
  const branch = must(
    await db
      .from("branches")
      .insert({ org_id: org.id, name: "Matriz" })
      .select("id")
      .single<{ id: string }>(),
    "crear sucursal",
  );
  const user = await createUser("owner");
  const membership = must(
    await db
      .from("memberships")
      .insert({ org_id: org.id, user_id: user.userId, role: "owner", display_name: `Dueño de ${name}` })
      .select("id")
      .single<{ id: string }>(),
    "crear membresía de dueño",
  );
  return { ...user, orgId: org.id, branchId: branch.id, membershipId: membership.id };
}

export interface OrgMember {
  userId: string;
  membershipId: string;
  /** Cliente con sesión real iniciada como este miembro. */
  client: SupabaseClient;
}

/**
 * Agrega a un negocio existente un empleado con sesión real: usuario de
 * autenticación creado con el administrador, membresía insertada con el cliente
 * de servicio e inicio de sesión con la clave anónima (como `createOrgWithOwner`).
 * El llamador debe borrar al usuario (`cleanup`) con el `userId` devuelto.
 */
export async function createOrgMember(
  orgId: string,
  role: "manager" | "cashier" | "waiter" | "cook",
): Promise<OrgMember> {
  const user = await createUser(role);
  const membership = must(
    await adminClient()
      .from("memberships")
      .insert({ org_id: orgId, user_id: user.userId, role, display_name: `${role} de prueba` })
      .select("id")
      .single<{ id: string }>(),
    `crear membresía de ${role}`,
  );
  return { userId: user.userId, membershipId: membership.id, client: user.client };
}

/** Borra negocios (en cascada) y usuarios creados por una prueba. */
export async function cleanup(orgIds: string[], userIds: string[]): Promise<void> {
  const db = adminClient();
  if (orgIds.length > 0) {
    const { error } = await db.from("orgs").delete().in("id", orgIds);
    if (error) throw new Error(`borrar negocios: ${error.message}`);
  }
  for (const id of userIds) {
    const { error } = await db.auth.admin.deleteUser(id);
    if (error) throw new Error(`borrar usuario: ${error.message}`);
  }
}
