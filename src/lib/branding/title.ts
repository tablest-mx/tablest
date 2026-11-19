import { pageTitle } from "./names";

// Título de la pestaña (Personalización, revisión G3). Puro: lo usan el layout raíz, el proxy y
// las pruebas. Solo las pantallas del negocio consultan el nombre comercial; las rutas públicas,
// la pantalla de PIN y los tickets llevan el título de la plataforma sin tocar la base.

/** Cabecera con la ruta pedida; la fija SIEMPRE el proxy (pisa cualquier valor del cliente). */
export const BRAND_PATH_HEADER = "x-ts-pathname";

/** Rutas (y sus subrutas) cuyo título es siempre el de la plataforma. */
const FIXED_TITLE_PATHS = ["/login", "/register", "/caja/unlock", "/imprimir", "/dev"];

/**
 * ¿El título de esta ruta lleva el nombre del restaurante? No en `/`, login, registro, PIN,
 * tickets ni páginas de desarrollo. Sin ruta (cabecera ausente): sí, como antes.
 */
export function titleUsesBusinessName(pathname: string | null | undefined): boolean {
  if (typeof pathname !== "string" || pathname === "") return true;
  if (pathname === "/") return false;
  return !FIXED_TITLE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Título para la ruta: llama a `loadName` solo si hace falta; un fallo deja el de la plataforma. */
export async function resolveTitle(
  pathname: string | null | undefined,
  loadName: () => Promise<string | null>,
): Promise<string> {
  if (!titleUsesBusinessName(pathname)) return pageTitle(null);
  try {
    return pageTitle(await loadName());
  } catch {
    return pageTitle(null);
  }
}
