import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { STAFF_EMAIL_DOMAIN } from "@/config/app";
import { hashPin, isValidPin } from "./pin";
import { kitchenHome } from "./routing";
import { endSession } from "./session";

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
 * Una sola sesión por empleado, también si dos PIN correctos llegan a la vez: después
 * de abrir la sesión se llama a `settle_staff_session`, que deja viva solo la más
 * reciente de esa cuenta. Si la de esta llamada no es la que sobrevivió, se descarta
 * aquí y la entrada se da por fallida (la otra pantalla es la que quedó dentro).
 * Auth guarda un solo enlace vigente por cuenta, así que dos entradas simultáneas se
 * pueden pisar el enlace: por eso se reintenta un par de veces.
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

  let accessToken: string | null = null;
  for (let attempt = 0; attempt < OPEN_ATTEMPTS && !accessToken; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 40 + Math.random() * 160));
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email: user.email });
    const tokenHash = link.data?.properties?.hashed_token;
    if (link.error || !tokenHash) continue;
    const verified = await session.auth.verifyOtp({ token_hash: tokenHash, type: "email" });
    if (!verified.error && verified.data.session && verified.data.user?.id === userId) {
      accessToken = verified.data.session.access_token;
    }
  }
  if (!accessToken) throw new Error("openStaffSession: no se pudo abrir la sesión");

  const sessionId = sessionIdOf(accessToken);
  const settled = sessionId
    ? await admin.rpc("settle_staff_session", { p_user: userId, p_session: sessionId })
    : null;
  if (!settled || settled.error || settled.data !== true) {
    // Otra entrada más reciente se quedó con la única sesión (o no se pudo comprobar):
    // esta no vale. Se borra de este cliente; en el servidor ya no existe o se revoca.
    try {
      await session.auth.signOut({ scope: "local" });
    } catch {
      // La sesión ya estaba revocada en el servidor.
    }
    if (settled?.error) throw new Error(`settle_staff_session: ${settled.error.message}`);
    throw new Error("openStaffSession: otra entrada más reciente se quedó con la sesión");
  }
}

const OPEN_ATTEMPTS = 3;

/** Id de sesión (`session_id`) que Auth pone en el token de acceso. No verifica la firma: el token acaba de llegar de Auth. */
function sessionIdOf(accessToken: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString("utf8")) as {
      session_id?: unknown;
    };
    return typeof payload.session_id === "string" && UUID.test(payload.session_id) ? payload.session_id : null;
  } catch {
    return null;
  }
}

/**
 * Entrada completa: verifica el PIN contra el negocio de la computadora vinculada
 * y, solo si es correcto, cierra la sesión previa de este navegador (si la hay) y abre
 * la sesión del empleado en `session`. Es la única implementación: la usa la acción real.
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
  try {
    // Si quedaba otra sesión en este navegador, se cierra antes de abrir la nueva.
    const { data: current } = await session.auth.getUser();
    if (current.user) await endSession(session, "local");
    await openStaffSession(admin, session, attempt.userId);
  } catch (e) {
    // PIN correcto pero la sesión no quedó abierta (p. ej. otra entrada simultánea
    // ganó): no se entra. No se filtran detalles.
    console.error("unlockStaff: no se abrió la sesión", e instanceof Error ? e.message : "error");
    return { ok: false, reason: "invalid" };
  }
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

/**
 * Pantalla a la que va un empleado al entrar con PIN, según su puesto (`kitchenHome`):
 * cocina a /cocina, los demás a la caja. La membresía se lee con la clave de servicio y atada
 * al negocio de la caja; ante cualquier duda, la caja (el proxy vuelve a decidir por puesto).
 */
export async function staffHome(admin: SupabaseClient, orgId: string, membershipId: string): Promise<string> {
  if (typeof orgId !== "string" || !UUID.test(orgId) || typeof membershipId !== "string" || !UUID.test(membershipId)) {
    return kitchenHome(null);
  }
  const { data, error } = await admin
    .from("memberships")
    .select("role")
    .eq("id", membershipId)
    .eq("org_id", orgId)
    .maybeSingle<{ role: string }>();
  if (error) console.error("staffHome falló", { code: error.code });
  return kitchenHome(error ? null : (data?.role ?? null));
}
