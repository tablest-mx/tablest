import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { isStaffAccount, staffOrgId } from "@/lib/auth/accounts";
import { DEVICE_COOKIE, verifyDevice } from "@/lib/auth/device";
import { decideRoute } from "@/lib/auth/routing";
import { closeAuthSession } from "@/lib/auth/signout";
import { authCookieOptions } from "@/lib/supabase/cookie-options";
import { publicEnv } from "@/lib/supabase/env";

/**
 * Proxy (antes "middleware"): corre antes de cada página.
 *
 *  1. Refresca la cookie de sesión de Supabase (el token de acceso dura poco).
 *  2. Redirige temprano: sin sesión → /login; computadora de caja vinculada pero
 *     bloqueada → pantalla de PIN.
 *  3. Cierra la sesión de una cuenta de empleado que no esté en una caja vinculada a
 *     su propio negocio.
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
  const device = verifyDevice(request.cookies.get(DEVICE_COOKIE)?.value);
  const decision = decideRoute({
    pathname: request.nextUrl.pathname,
    hasUser: Boolean(data.user),
    deviceOrgId: device?.orgId ?? null,
    staffAccount: isStaffAccount(data.user),
    staffOrgId: staffOrgId(data.user),
  });
  if (!decision) return response;

  if (decision.signOut) {
    // Si Auth no la cierra, el servidor revoca las sesiones de esa cuenta interna.
    const userId = data.user?.id;
    await closeAuthSession(
      supabase,
      "global",
      userId
        ? {
            userId,
            admin: () => {
              const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
              if (!key) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY");
              return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
            },
          }
        : undefined,
    );
  }

  const redirect = NextResponse.redirect(new URL(decision.redirect, request.url));
  // La redirección debe llevar las cookies de sesión refrescadas (o borradas).
  for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
  if (decision.signOut) {
    // Falle o no la llamada a Auth, este navegador se queda sin cookies de sesión.
    for (const { name } of request.cookies.getAll()) {
      if (name.startsWith("sb-")) redirect.cookies.set(name, "", { ...authCookieOptions(), maxAge: 0 });
    }
  }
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
