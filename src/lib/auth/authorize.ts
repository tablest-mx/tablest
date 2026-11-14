import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";
import { isStaffAccount } from "./accounts";
import { resolveSessionContext, type SessionContext } from "./context";
import { isPermissionKey } from "./permissions";
import { hashPin, isValidAuthorizationPin, isValidPin } from "./pin";
import { readDevice } from "./session";

/**
 * Autorización con PIN de gerente (especificación, secciones 1 y 2): una acción
 * sensible (cancelar, devolver, descuento manual, quitar promoción) la autoriza un
 * gerente o dueño tecleando SU PIN en la pantalla de quien la pide.
 *
 * Qué es y qué no es ese PIN:
 *   - Gerentes y dueños entran con correo. Su PIN es SOLO de autorización: se guarda
 *     en las mismas columnas que el PIN de entrada de los empleados (mismo hash con
 *     secreto de servidor y mismo contador), pero nunca abre una sesión ni aparece
 *     en la pantalla de PIN de la caja. Tiene exactamente 6 dígitos, no es único en
 *     el negocio (fijarlo no revela el de nadie) y cada quien se lo fija a sí mismo
 *     desde su sesión de correo, reautenticándose con su contraseña.
 *   - Contra la fuerza bruta desde la sesión de un empleado (todo en la base):
 *     5 fallos seguidos bloquean y cada bloqueo dura el doble que el anterior (5 min,
 *     10, 20… hasta 24 h); 10 fallos en una hora bloquean aunque haya aciertos entre
 *     medias; y quien acumula 10 fallos en 15 minutos, contra quien sea, no puede
 *     pedir autorizaciones durante 15 minutos (responde `locked`).
 *
 * Reparto de trabajo (igual que la entrada con PIN):
 *   - El negocio y quién pide salen de la sesión actual, en el servidor
 *     (`resolveSessionContext`). Nada de lo que manda el navegador decide el negocio.
 *   - El servidor calcula el hash del PIN tecleado. Siempre exactamente uno, también
 *     sin sesión o con datos mal formados: el tiempo de respuesta no delata nada.
 *   - La base (`pin_authorize`, solo `service_role`) compara y cuenta intentos bajo
 *     candado de fila, exige que quien autoriza sea gerente o dueño activo de ESE
 *     negocio con ese permiso en `role_permissions`, y lo anota en la bitácora.
 *
 * Respuestas:
 *   - `invalid`: PIN incorrecto, gerente de otro negocio, inexistente, desactivado o
 *     sin PIN de autorización; o quien pide no tiene sesión o negocio actual.
 *   - `no_permission`: la persona elegida no es gerente ni dueño, o su rol no tiene
 *     ese permiso. Se responde sin mirar el PIN. Es seguro distinguirlo de `invalid`:
 *     depende solo del puesto y de los permisos por rol, que cualquier miembro del
 *     negocio ya puede leer; no revela nada de otro negocio (ahí siempre es `invalid`)
 *     ni del PIN de nadie, y no gasta intentos.
 *   - `locked`: demasiados fallos; durante el bloqueo ni el PIN correcto pasa.
 *
 * Para las acciones sensibles de bloques futuros (ventas): el navegador NUNCA debe
 * decir "me autorizó tal gerente". `requestManagerAuthorization` deja en la base un
 * comprobante de un solo uso (2 minutos, atado a quien lo pidió, al permiso y, si se
 * indica, al objetivo, a la versión de la cuenta, al motivo y al importe que el gerente
 * vio) y la
 * acción sensible lo canjea en el servidor con `redeemManagerAuthorization`, que
 * devuelve el id de la membresía que autorizó para guardarlo como `authorized_by`.
 */

export type AuthorizeFailure = "invalid" | "no_permission" | "locked";
export type AuthorizeResult = { ok: true; authorizedBy: string } | { ok: false; reason: AuthorizeFailure };
export type AuthorizationGrant =
  | { ok: true; authorizedBy: string; authorizationId: string }
  | { ok: false; reason: AuthorizeFailure };
export type RedeemResult = { ok: true; authorizedBy: string } | { ok: false };

export type AuthorizationAttempt =
  | { status: "ok"; authorizedBy: string; authorizationId: string }
  | { status: AuthorizeFailure };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DUMMY_ORG = "00000000-0000-4000-8000-000000000000";
const DUMMY_PIN = "0000";
const INT32_MAX = 2_147_483_647;
const MAX_SUBJECT_REASON = 200;

/** Versión de una cuenta: entero de 1 a 2^31-1 (como `orders.version`). */
const isSubjectVersion = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= INT32_MAX;

/** Importe que vio quien autoriza: centavos enteros de 0 a 2^31-1 (0 es un importe, no "sin importe"). */
const isSubjectAmount = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= INT32_MAX;

/**
 * Motivo que vio quien autoriza, recortado igual que lo recortan las acciones de la
 * operación (`reqText`): de 1 a 200 caracteres. `undefined` si no es texto o no cumple.
 */
function subjectReasonOf(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t.length >= 1 && t.length <= MAX_SUBJECT_REASON ? t : undefined;
}

/**
 * Un intento de autorización contra una membresía del negocio `orgId`, pedido por la
 * membresía `requesterId`. Ambos los pone el servidor (ver `requestManagerAuthorization`).
 *
 * Siempre calcula exactamente un hash (bcrypt). Un PIN mal formado no puede ser el
 * correcto, así que no gasta intentos; un permiso mal formado no lo tiene nadie.
 *
 * Con `subjectId` el comprobante queda atado a ese objetivo (una línea, una cuenta):
 * solo se puede canjear para él. Sin sujeto, sirve como siempre. Un sujeto que no es
 * un uuid no gasta intentos y responde `invalid`.
 *
 * Con `subjectVersion` (solo junto a un sujeto) el comprobante queda atado además a la
 * versión de la cuenta que el gerente vio: `cancel_order` la exige y la compara con la
 * versión vigente, de modo que si la cuenta cambió después de autorizar, el comprobante
 * ya no sirve. Una versión mal formada, o sin sujeto, responde `invalid` sin gastar
 * intentos.
 *
 * Con `subjectReason` y `subjectAmountCents` (solo junto a un sujeto) el comprobante queda
 * atado además al motivo y al importe que el gerente vio: la operación que lo canjea debe
 * traer exactamente ese motivo (recortado) y ese importe, o la base lo rechaza. Las
 * operaciones de cuentas exigen el motivo; el importe solo las que mueven uno (descuento,
 * promoción quitada, reembolso). Un motivo que no es texto, vacío o de más de 200
 * caracteres, un importe que no es un entero de 0 en adelante, o cualquiera de los dos sin
 * sujeto, responden `invalid` sin gastar intentos.
 */
export async function attemptAuthorization(
  admin: SupabaseClient,
  input: {
    orgId: string | null;
    requesterId: string | null;
    membershipId: string;
    pin: string;
    permissionKey: string;
    /** Objetivo del comprobante (p. ej. la línea o la cuenta que se anula); opcional. */
    subjectId?: string | null;
    /** Versión de la cuenta que vio quien autoriza; opcional y solo con sujeto. */
    subjectVersion?: number | null;
    /** Motivo que vio quien autoriza (se guarda recortado); opcional y solo con sujeto. */
    subjectReason?: string | null;
    /** Importe en centavos que vio quien autoriza; opcional y solo con sujeto. */
    subjectAmountCents?: number | null;
  },
): Promise<AuthorizationAttempt> {
  const subject = input.subjectId ?? null;
  const subjectVersion = input.subjectVersion ?? null;
  const rawReason = input.subjectReason ?? null;
  const subjectReason = rawReason === null ? null : subjectReasonOf(rawReason);
  const subjectAmount = input.subjectAmountCents ?? null;
  const wellFormed =
    typeof input.orgId === "string" &&
    UUID.test(input.orgId) &&
    typeof input.requesterId === "string" &&
    UUID.test(input.requesterId) &&
    typeof input.membershipId === "string" &&
    UUID.test(input.membershipId) &&
    isValidPin(input.pin) &&
    (subject === null || (typeof subject === "string" && UUID.test(subject))) &&
    (subjectVersion === null || (subject !== null && isSubjectVersion(subjectVersion))) &&
    (subjectReason === null || (subject !== null && subjectReason !== undefined)) &&
    (subjectAmount === null || (subject !== null && isSubjectAmount(subjectAmount)));

  const hash = await hashPin(
    wellFormed ? (input.orgId as string) : DUMMY_ORG,
    wellFormed ? input.pin : DUMMY_PIN,
  );
  if (!wellFormed) return { status: "invalid" };
  if (!isPermissionKey(input.permissionKey)) return { status: "no_permission" };

  const { data, error } = await admin.rpc("pin_authorize", {
    p_org: input.orgId,
    p_requester: input.requesterId,
    p_membership: input.membershipId,
    p_pin_hash: hash,
    p_permission: input.permissionKey,
    p_subject: subject,
    p_subject_version: subjectVersion,
    p_subject_reason: subjectReason ?? null,
    p_subject_amount_cents: subjectAmount,
  });
  if (error) throw new Error(`pin_authorize: ${error.message}`);
  const row = (Array.isArray(data) ? data[0] : data) as
    | { status?: string; authorized_by?: string | null; authorization_id?: string | null }
    | undefined;
  if (row?.status === "ok" && row.authorized_by && row.authorization_id) {
    return { status: "ok", authorizedBy: row.authorized_by, authorizationId: row.authorization_id };
  }
  if (row?.status === "locked" || row?.status === "no_permission") return { status: row.status };
  // 'inactive' también es 'invalid' hacia fuera: un gerente desactivado no autoriza.
  return { status: "invalid" };
}

/** Sesión actual → negocio y membresía de quien pide. `null` si no hay. Nunca lanza. */
async function currentContext(): Promise<SessionContext | null> {
  try {
    return await resolveSessionContext(await createServerClient(), await readDevice());
  } catch (e) {
    console.error("autorización: no se pudo leer la sesión", e instanceof Error ? e.message : "error");
    return null;
  }
}

/**
 * Autoriza con el PIN de un gerente o dueño del negocio ACTUAL de la sesión y deja un
 * comprobante de un solo uso. No abre, cierra ni modifica ninguna sesión.
 * Cualquier fallo interno responde `invalid`: no se filtran detalles.
 * `subjectId` (opcional) ata el comprobante a un objetivo; `subjectVersion`, `subjectReason`
 * y `subjectAmountCents` (opcionales, solo con sujeto) a la versión de la cuenta, al motivo
 * y al importe que se vieron; ver `attemptAuthorization`.
 */
export async function requestManagerAuthorization(
  membershipId: string,
  pin: string,
  permissionKey: string,
  subjectId?: string | null,
  subjectVersion?: number | null,
  subjectReason?: string | null,
  subjectAmountCents?: number | null,
): Promise<AuthorizationGrant> {
  const ctx = await currentContext();
  try {
    const attempt = await attemptAuthorization(createAdminClient(), {
      orgId: ctx?.orgId ?? null,
      requesterId: ctx?.membershipId ?? null,
      membershipId: typeof membershipId === "string" ? membershipId.slice(0, 64) : "",
      pin: typeof pin === "string" ? pin.slice(0, 16) : "",
      permissionKey,
      // Un sujeto que no es texto (número, objeto...) llega tal cual y se rechaza como invalid.
      subjectId: typeof subjectId === "string" ? subjectId.slice(0, 64) : subjectId,
      // Igual con la versión: lo que no es un entero válido se rechaza como invalid.
      subjectVersion,
      // El motivo y el importe llegan tal cual (sin recortar a un máximo: un motivo largo se
      // rechaza, no se ata a otro texto) y se validan en `attemptAuthorization`.
      subjectReason,
      subjectAmountCents,
    });
    if (attempt.status !== "ok") return { ok: false, reason: attempt.status };
    return { ok: true, authorizedBy: attempt.authorizedBy, authorizationId: attempt.authorizationId };
  } catch (e) {
    console.error("autorización con PIN falló", e instanceof Error ? e.message : "error");
    return { ok: false, reason: "invalid" };
  }
}

/**
 * ¿Ese gerente o dueño, con ese PIN, autoriza `permissionKey` en el negocio actual de
 * la sesión? Devuelve quién autorizó (su membresía).
 *
 * El resultado solo es de fiar DENTRO del servidor, en la misma acción que lo pidió.
 * Si el PIN se teclea en un diálogo y la acción sensible llega en otra petición, hay
 * que usar el comprobante (`requestManagerAuthorization` + `redeemManagerAuthorization`).
 * `subjectReason` y `subjectAmountCents` (opcionales, solo con sujeto) quedan guardados en
 * el comprobante; aquí no hay versión.
 */
export async function authorizeWithManagerPin(
  membershipId: string,
  pin: string,
  permissionKey: string,
  subjectId?: string | null,
  subjectReason?: string | null,
  subjectAmountCents?: number | null,
): Promise<AuthorizeResult> {
  const granted = await requestManagerAuthorization(
    membershipId,
    pin,
    permissionKey,
    subjectId,
    undefined,
    subjectReason,
    subjectAmountCents,
  );
  return granted.ok ? { ok: true, authorizedBy: granted.authorizedBy } : granted;
}

/**
 * Canjea un comprobante de autorización desde la acción sensible (p. ej. cancelar una
 * venta): una sola vez, solo para la sesión que lo pidió, solo para ese permiso y
 * antes de 2 minutos. Devuelve la membresía que autorizó, para guardarla junto a la
 * operación (`authorized_by`). Un comprobante con sujeto solo se canjea para ese
 * sujeto (`subjectId`); uno sin sujeto, como siempre.
 *
 * Las operaciones de cuentas (anular una línea, cancelar una cuenta, descuento, quitar
 * una promoción, reembolso) NO pasan por aquí: canjean el comprobante dentro de su propia
 * transacción en la base, que además compara la versión de la cuenta, el motivo y el
 * importe guardados en el comprobante.
 */
export async function redeemManagerAuthorization(
  authorizationId: string,
  permissionKey: string,
  subjectId?: string | null,
): Promise<RedeemResult> {
  const subject = subjectId ?? null;
  if (
    typeof authorizationId !== "string" ||
    !UUID.test(authorizationId) ||
    !isPermissionKey(permissionKey) ||
    (subject !== null && (typeof subject !== "string" || !UUID.test(subject)))
  ) {
    return { ok: false };
  }
  const ctx = await currentContext();
  if (!ctx) return { ok: false };
  try {
    const { data, error } = await createAdminClient().rpc("consume_pin_authorization", {
      p_org: ctx.orgId,
      p_requester: ctx.membershipId,
      p_authorization: authorizationId,
      p_permission: permissionKey,
      p_subject: subject,
    });
    if (error) throw new Error(error.message);
    return typeof data === "string" && data ? { ok: true, authorizedBy: data } : { ok: false };
  } catch (e) {
    console.error("canje de autorización falló", e instanceof Error ? e.message : "error");
    return { ok: false };
  }
}

export interface Authorizer {
  id: string;
  displayName: string;
}

/**
 * Quién puede autorizar ese permiso en el negocio actual de la sesión: gerentes y
 * dueños activos con PIN de autorización cuyo rol tiene el permiso. Solo id y nombre
 * (lo mismo que cualquier miembro del negocio ya puede ver). Sin sesión o sin negocio
 * actual, lista vacía.
 */
export async function listAuthorizers(permissionKey: string): Promise<Authorizer[]> {
  if (!isPermissionKey(permissionKey)) return [];
  const ctx = await currentContext();
  if (!ctx) return [];
  try {
    const { data, error } = await createAdminClient().rpc("list_pin_authorizers", {
      p_org: ctx.orgId,
      p_permission: permissionKey,
    });
    if (error) throw new Error(error.message);
    return ((data ?? []) as { id: string; display_name: string }[]).map((r) => ({
      id: r.id,
      displayName: r.display_name,
    }));
  } catch (e) {
    console.error("lista de autorizadores falló", e instanceof Error ? e.message : "error");
    return [];
  }
}

export type OwnPinError = "unauthenticated" | "forbidden" | "invalid" | "wrong_password" | "failed";
export type OwnPinResult = { ok: true } | { ok: false; error: OwnPinError };

/** Comprueba la contraseña actual de una cuenta sin tocar la sesión de quien pide. */
export type PasswordVerifier = (email: string, password: string) => Promise<boolean>;

/**
 * Un gerente o dueño se fija (o cambia) SU PIN de autorización en `orgId`.
 *
 *   - Solo para sí mismo, con sesión de correo (una cuenta interna de empleado no) y
 *     con membresía activa de gerente o dueño en ese negocio, leída con su propia
 *     sesión. `orgId` solo elige entre SUS negocios.
 *   - Exige REAUTENTICARSE con la contraseña actual de la cuenta, también para
 *     cambiar un PIN que ya existe: una sesión de correo desatendida no basta para
 *     ponerle a un gerente una firma conocida. La contraseña se comprueba con
 *     `verifyPassword` (un inicio de sesión aparte, ver `reauth.ts`).
 *   - Exactamente 6 dígitos.
 *   - No hay "PIN repetido": los PIN de autorización no son únicos en el negocio, así
 *     que la respuesta no dice nada sobre el PIN de nadie más.
 *   - No cierra ninguna sesión. Ni el PIN ni la contraseña se anotan en ningún lado.
 */
export async function setOwnAuthorizationPin(
  caller: SupabaseClient,
  admin: SupabaseClient,
  input: { orgId: string; pin: string; password: string },
  verifyPassword: PasswordVerifier,
): Promise<OwnPinResult> {
  if (
    typeof input.orgId !== "string" ||
    !UUID.test(input.orgId) ||
    !isValidAuthorizationPin(input.pin)
  ) {
    return { ok: false, error: "invalid" };
  }
  const { data: auth, error: authError } = await caller.auth.getUser();
  if (authError || !auth.user) return { ok: false, error: "unauthenticated" };
  if (isStaffAccount(auth.user) || !auth.user.email) return { ok: false, error: "forbidden" };

  const own = await caller
    .from("memberships")
    .select("id, role, active")
    .eq("org_id", input.orgId)
    .eq("user_id", auth.user.id)
    .maybeSingle<{ id: string; role: string; active: boolean }>();
  const m = own.data;
  if (!m || !m.active || (m.role !== "manager" && m.role !== "owner")) {
    return { ok: false, error: "forbidden" };
  }

  let passwordOk = false;
  try {
    passwordOk = await verifyPassword(auth.user.email, typeof input.password === "string" ? input.password : "");
  } catch {
    passwordOk = false;
  }
  if (!passwordOk) {
    const logged = await admin.from("access_log").insert({
      org_id: input.orgId,
      membership_id: m.id,
      actor_membership_id: m.id,
      event: "pin_set_reauth_failed",
    });
    if (logged.error) console.error("access_log falló", { code: logged.error.code });
    return { ok: false, error: "wrong_password" };
  }

  const pinHash = await hashPin(input.orgId, input.pin);
  const { data, error } = await admin.rpc("set_member_pin", {
    p_org: input.orgId,
    p_membership: m.id,
    p_pin_hash: pinHash,
    p_pin_length: input.pin.length,
    p_actor: m.id,
    p_event: "pin_set",
  });
  if (error) {
    console.error("set_member_pin falló", { code: error.code });
    return { ok: false, error: "failed" };
  }
  return data === true ? { ok: true } : { ok: false, error: "forbidden" };
}
