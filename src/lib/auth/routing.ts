/**
 * Decisión de rutas del proxy, separada para poder probarla.
 *
 * Es solo la primera barrera (redirige temprano): cada página y cada Server Action
 * vuelve a comprobar la sesión y los permisos por su cuenta, y los datos los protege
 * el RLS de la base.
 */

import { isStaffRole } from "./roles";

export const LOGIN_PATH = "/login";
export const REGISTER_PATH = "/register";
export const PIN_PATH = "/caja/unlock";
export const REGISTER_SCREEN_PATH = "/caja";
/** Reloj checador (Bloque 4): no usa sesión de empleado, solo la caja vinculada. */
export const CLOCK_PATH = "/checador";
/** Pantalla de cocina: la única del puesto `cook`. */
export const KITCHEN_PATH = "/cocina";
/** Reportes de ventas: solo dueño y gerente con correo (la página y la base vuelven a exigir `reports.view`). */
export const REPORTS_PATH = "/reportes";
/** Inventario (insumos, recetas, costos y márgenes): solo dueño y gerente con correo (la página y la base vuelven a exigir `inventory.view`). */
export const INVENTORY_PATH = "/inventario";
/** Inicio de una sesión con correo (dueño, gerente). */
export const HOME_PATH = "/dashboard";

/** Pantalla de inicio de un empleado con PIN según su puesto: cocina a /cocina, los demás a la caja. */
export function kitchenHome(role: string | null | undefined): string {
  return role === "cook" ? KITCHEN_PATH : REGISTER_SCREEN_PATH;
}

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
   * "Dispositivos"), su sesión se cierra; si la base no respondió, ver `factsUnavailable`. A una sesión con
   * correo no le afecta.
   */
  deviceRegistered?: boolean;
  /**
   * Puesto de la cuenta interna de empleado en su negocio, leído de la base (membresía
   * activa). Solo importa para una cuenta de empleado: si no es un puesto con PIN conocido
   * (se desactivó, cambió a gerente), su sesión se cierra; si no se pudo leer, `factsUnavailable`.
   */
  staffRole?: string | null;
  /**
   * La sesión tiene `kitchen.manage` en su negocio actual (`has_permission`). El proxy solo
   * lo consulta para /cocina; si no es exactamente `true`, /cocina no se abre (salvo al
   * puesto de cocina, cuya única pantalla es esa: la página vuelve a exigir el permiso).
   */
  kitchenAccess?: boolean;
  /**
   * No se pudo LEER el puesto o el registro del equipo (error de red o de base tras reintentar),
   * que es distinto de "no hay membresía activa" o "equipo eliminado". Solo importa para una cuenta
   * de empleado en la caja de su negocio: su sesión NO se cierra (cerrarla es global y dejaría la
   * tablet sin cocinero por un tropiezo de red); se responde "no disponible" y se reintenta.
   */
  factsUnavailable?: boolean;
}

export type RouteDecision =
  | {
      redirect: string;
      /** Además de redirigir hay que cerrar la sesión y borrar sus cookies. */
      signOut?: boolean;
      unavailable?: undefined;
    }
  /** No se pudo confirmar lo necesario: responder "no disponible" sin redirigir ni cerrar nada. */
  | { unavailable: true; redirect?: undefined; signOut?: undefined };

const samePath = (pathname: string, path: string) =>
  pathname === path || pathname.startsWith(`${path}/`);

/** Secciones que una cuenta interna de empleado (PIN) nunca abre. */
const EMAIL_ONLY_PATHS: readonly string[] = [REPORTS_PATH, INVENTORY_PATH];

/** ¿Es la pantalla de cocina (o una subruta)? */
export const isKitchenPath = (pathname: string) => samePath(pathname, KITCHEN_PATH);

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
    const ownOrgDevice = deviceLinked && typeof ctx.staffOrgId === "string" && ctx.staffOrgId === deviceOrgId;
    if (!ownOrgDevice) return { redirect: LOGIN_PATH, signOut: true };
    // La base no respondió (puesto o equipo): ni se deja pasar ni se cierra la sesión.
    if (ctx.factsUnavailable) return { unavailable: true };
    if (ctx.deviceRegistered !== true) return { redirect: LOGIN_PATH, signOut: true };
    // Sin un puesto con PIN confirmado en la base no se sabe qué puede ver: fuera.
    if (!isStaffRole(ctx.staffRole)) {
      return { redirect: LOGIN_PATH, signOut: true };
    }
    // El cocinero solo tiene una pantalla: cualquier otra ruta (también el checador, la
    // pantalla de PIN, el login) lo devuelve a /cocina.
    if (ctx.staffRole === "cook") {
      return samePath(pathname, KITCHEN_PATH) ? null : { redirect: KITCHEN_PATH };
    }
  }

  // /cocina con sesión: solo con el permiso de cocina en el negocio actual. Sin él, a su
  // inicio (empleado con PIN: la caja; cuenta con correo: el panel).
  if (hasUser && samePath(pathname, KITCHEN_PATH) && ctx.kitchenAccess !== true) {
    return { redirect: ctx.staffAccount ? kitchenHome(ctx.staffRole) : HOME_PATH };
  }

  // /reportes e /inventario son solo de cuentas con correo: un empleado con PIN (cajero, mesero) vuelve a su inicio.
  if (hasUser && ctx.staffAccount && EMAIL_ONLY_PATHS.some((path) => samePath(pathname, path))) {
    return { redirect: kitchenHome(ctx.staffRole) };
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
