/**
 * Decisión de rutas del proxy, separada para poder probarla.
 *
 * Es solo la primera barrera (redirige temprano): cada página y cada Server Action
 * vuelve a comprobar la sesión y los permisos por su cuenta, y los datos los protege
 * el RLS de la base.
 */

export const LOGIN_PATH = "/login";
export const REGISTER_PATH = "/register";
export const PIN_PATH = "/caja/unlock";
export const REGISTER_SCREEN_PATH = "/caja";
/** Reloj checador (Bloque 4): no usa sesión de empleado, solo la caja vinculada. */
export const CLOCK_PATH = "/checador";

export interface RouteContext {
  pathname: string;
  /** Hay una sesión válida (confirmada con el servidor de Auth). */
  hasUser: boolean;
  /**
   * Negocio de la cookie de vinculación, solo si su firma es válida y no venció;
   * `null` si falta, venció o está alterada.
   */
  deviceOrgId: string | null;
  /** La sesión es de una cuenta interna de empleado (entró con PIN). */
  staffAccount?: boolean;
  /** Negocio de esa cuenta interna (`app_metadata.org_id`). */
  staffOrgId?: string | null;
  /**
   * El equipo de la cookie sigue registrado en la base (`device_exists`). Solo importa
   * para una cuenta de empleado: si no es exactamente `true` (eliminado desde
   * "Dispositivos" o no se pudo confirmar), su sesión se cierra. A una sesión con
   * correo no le afecta.
   */
  deviceRegistered?: boolean;
}

export interface RouteDecision {
  redirect: string;
  /** Además de redirigir hay que cerrar la sesión y borrar sus cookies. */
  signOut?: boolean;
}

const samePath = (pathname: string, path: string) =>
  pathname === path || pathname.startsWith(`${path}/`);

/** Rutas que se pueden ver sin sesión. Todo lo demás exige sesión. */
function isPublic(pathname: string): boolean {
  return pathname === "/" || samePath(pathname, LOGIN_PATH) || samePath(pathname, REGISTER_PATH);
}

/** Devuelve a dónde redirigir (y si hay que cerrar la sesión), o `null` para dejar pasar. */
export function decideRoute(ctx: RouteContext): RouteDecision | null {
  const { pathname, hasUser, deviceOrgId } = ctx;
  const deviceLinked = deviceOrgId !== null;

  // Una cuenta de empleado solo vale en una caja vinculada a SU negocio. Sin cookie
  // de vinculación válida (falta, venció, firma mala) o con la de otro negocio, la
  // sesión se cierra: un token de empleado sacado de la caja no sirve en otro lado.
  // Tampoco vale en un equipo eliminado desde "Dispositivos" (firma válida, sin fila).
  if (hasUser && ctx.staffAccount) {
    const ownDevice =
      deviceLinked &&
      typeof ctx.staffOrgId === "string" &&
      ctx.staffOrgId === deviceOrgId &&
      ctx.deviceRegistered === true;
    if (!ownDevice) return { redirect: LOGIN_PATH, signOut: true };
  }

  if (samePath(pathname, PIN_PATH)) {
    // La pantalla de PIN solo existe en una computadora vinculada y sin sesión.
    if (hasUser) return { redirect: REGISTER_SCREEN_PATH };
    return deviceLinked ? null : { redirect: LOGIN_PATH };
  }

  if (hasUser) return null;

  // El reloj checador no tiene sesión: en una computadora vinculada se abre tal cual (su
  // acción exige otra vez la vinculación); sin vinculación no hay negocio del cual checar.
  if (samePath(pathname, CLOCK_PATH)) return deviceLinked ? null : { redirect: LOGIN_PATH };

  // Sin sesión. Computadora de caja vinculada y bloqueada: a la pantalla de PIN,
  // salvo el login y el registro (el dueño o gerente debe poder entrar con correo).
  if (deviceLinked) {
    return samePath(pathname, LOGIN_PATH) || samePath(pathname, REGISTER_PATH)
      ? null
      : { redirect: PIN_PATH };
  }
  return isPublic(pathname) ? null : { redirect: LOGIN_PATH };
}
