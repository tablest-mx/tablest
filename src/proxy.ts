import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { DEVICE_COOKIE, verifyDevice } from "@/lib/auth/device";
import { decideRoute } from "@/lib/auth/routing";
import { authCookieOptions } from "@/lib/supabase/cookie-options";
import { publicEnv } from "@/lib/supabase/env";

/**
 * Proxy (antes "middleware"): corre antes de cada página.
 *
 *  1. Refresca la cookie de sesión de Supabase (el token de acceso dura poco).
 *  2. Redirige temprano: sin sesión → /login; computadora de caja vinculada pero
 *     bloqueada → pantalla de PIN.
 *
 * NO es la barrera de seguridad: cada página y cada Server Action vuelve a comprobar
 * sesión y permisos, y los datos los protege el RLS. La sesión se confirma con el
 * servidor de Auth (`getUser`), no leyendo la cookie a ciegas.
 */
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  const { url, anonKey } = publicEnv();

  const supabase = createServerClient(url, anonKey, {
    cookieOptions: authCookieOptions(),
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list, headers) => {
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of list) {
          response.cookies.set(name, value, { ...options, ...authCookieOptions() });
        }
        // Una respuesta que fija cookies de sesión no debe quedar en ninguna caché.
        for (const [key, value] of Object.entries(headers ?? {})) response.headers.set(key, value);
      },
    },
  });

  const { data } = await supabase.auth.getUser();
  const target = decideRoute({
    pathname: request.nextUrl.pathname,
    hasUser: Boolean(data.user),
    deviceLinked: verifyDevice(request.cookies.get(DEVICE_COOKIE)?.value) !== null,
  });
  if (!target) return response;

  const redirect = NextResponse.redirect(new URL(target, request.url));
  // La redirección debe llevar las cookies de sesión refrescadas (o borradas).
  for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
  for (const name of ["cache-control", "expires", "pragma"]) {
    const value = response.headers.get(name);
    if (value) redirect.headers.set(name, value);
  }
  return redirect;
}

export const config = {
  // Todo menos los archivos estáticos de Next y las imágenes.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
