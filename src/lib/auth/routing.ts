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

export interface RouteContext {
  pathname: string;
  /** Hay una sesión válida (confirmada con el servidor de Auth). */
  hasUser: boolean;
  /** La computadora trae una cookie de vinculación con firma válida. */
  deviceLinked: boolean;
}

const samePath = (pathname: string, path: string) =>
  pathname === path || pathname.startsWith(`${path}/`);

/** Rutas que se pueden ver sin sesión. Todo lo demás exige sesión. */
function isPublic(pathname: string): boolean {
  return pathname === "/" || samePath(pathname, LOGIN_PATH) || samePath(pathname, REGISTER_PATH);
}

/** Devuelve la ruta a la que hay que redirigir, o `null` para dejar pasar. */
export function decideRoute(ctx: RouteContext): string | null {
  const { pathname, hasUser, deviceLinked } = ctx;

  if (samePath(pathname, PIN_PATH)) {
    // La pantalla de PIN solo existe en una computadora vinculada y sin sesión.
    if (hasUser) return REGISTER_SCREEN_PATH;
    return deviceLinked ? null : LOGIN_PATH;
  }

  if (hasUser) return null;

  // Sin sesión. Computadora de caja vinculada y bloqueada: a la pantalla de PIN,
  // salvo el login y el registro (el dueño o gerente debe poder entrar con correo).
  if (deviceLinked) {
    return samePath(pathname, LOGIN_PATH) || samePath(pathname, REGISTER_PATH) ? null : PIN_PATH;
  }
  return isPublic(pathname) ? null : LOGIN_PATH;
}
