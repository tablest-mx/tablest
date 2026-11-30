import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { isStaffAccount, staffOrgId } from "@/lib/auth/accounts";
import { DEVICE_COOKIE, verifyDevice } from "@/lib/auth/device";
import { kitchenAccessFor, readDeviceRegistered, readStaffRole } from "@/lib/auth/route-facts";
import { decideRoute, isKitchenPath } from "@/lib/auth/routing";
import { BRAND_PATH_HEADER } from "@/lib/branding/title";
import { closeAuthSession } from "@/lib/auth/signout";
import { authCookieOptions } from "@/lib/supabase/cookie-options";
import { publicEnv } from "@/lib/supabase/env";
import { buildCsp, CSP_HEADER } from "@/lib/security/headers";

/**
 * Proxy (antes "middleware"): corre antes de cada página.
 *
 *  1. Refresca la cookie de sesión de Supabase (el token de acceso dura poco).
 *  2. Redirige temprano: sin sesión → /login; computadora de caja vinculada pero
 *     bloqueada → pantalla de PIN.
 *  3. Cierra la sesión de una cuenta de empleado que no esté en una caja vinculada a
 *     su propio negocio, o cuyo equipo se eliminó desde "Dispositivos" (la firma de la
 *     cookie sigue valiendo, pero la fila ya no existe: se consulta `device_exists`).
 *
 * NO es la barrera de seguridad: cada página y cada Server Action vuelve a comprobar
 * sesión y permisos, y los datos los protege el RLS. La sesión se confirma con el
 * servidor de Auth (`getUser`), no leyendo la cookie a ciegas.
 */
/** Cliente con clave de servicio (solo servidor). Lanza si falta la clave. */
function adminClient(url: string): SupabaseClient {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function proxy(request: NextRequest) {
  // Content-Security-Policy con nonce nuevo por petición. Next lee el nonce de la CSP de la
  // petición para marcar sus scripts; la misma política sale en la respuesta (también en
  // redirecciones y 503). `request.headers` se muta en sitio, así que todas las
  // `NextResponse.next({ request })` de `handle` la conservan.
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildCsp({
    nonce,
    isDev: process.env.NODE_ENV !== "production",
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  });
  request.headers.set(CSP_HEADER, csp);
  const result = await handle(request);
  result.headers.set(CSP_HEADER, csp);
  return result;
}

async function handle(request: NextRequest): Promise<NextResponse> {
  // Ruta pedida para el título de la pestaña (layout raíz). Siempre se pisa: el cliente no la elige.
  request.headers.set(BRAND_PATH_HEADER, request.nextUrl.pathname);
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
  const staffAccount = isStaffAccount(data.user);
  const staffOrg = staffOrgId(data.user);
  // Solo para una sesión de empleado en la caja de su negocio: las demás no dependen de
  // que el equipo siga registrado ni de su puesto (y así no se consulta la base en cada
  // petición). El puesto decide qué ve (cocina: solo /cocina).
  const user = data.user;
  const [registeredRead, roleRead] =
    staffAccount && user && device && staffOrg && staffOrg === device.orgId
      ? await Promise.all([readDeviceRegistered(() => adminClient(url), device), readStaffRole(supabase, user.id, staffOrg)])
      : [undefined, undefined];
  // Un error de lectura (tras un reintento) no es "equipo eliminado" ni "sin puesto": la sesión
  // del empleado no se cierra por eso (ver `factsUnavailable` en decideRoute).
  const factsUnavailable = registeredRead === "error" || roleRead?.ok === false;
  const registered = typeof registeredRead === "boolean" ? registeredRead : undefined;
  const staffRole = roleRead?.ok ? roleRead.role : undefined;
  const pathname = request.nextUrl.pathname;
  // El permiso de cocina solo se consulta para /cocina (y no para el puesto de cocina, cuya
  // única pantalla es esa; la página vuelve a exigir el permiso).
  const kitchenAccess =
    data.user && isKitchenPath(pathname) && staffRole !== "cook"
      ? await kitchenAccessFor(supabase, device)
      : undefined;
  const decision = decideRoute({
    pathname,
    hasUser: Boolean(data.user),
    deviceOrgId: device?.orgId ?? null,
    staffAccount,
    staffOrgId: staffOrg,
    deviceRegistered: registered,
    staffRole,
    kitchenAccess,
    factsUnavailable,
  });
  if (!decision) return response;

  if (decision.unavailable) {
    // La base no respondió: sin redirigir ni cerrar la sesión (cerrarla es global). La pantalla de
    // cocina y la caja vuelven a pedir en unos segundos.
    const busy = new NextResponse(
      "Servicio no disponible por un momento. Vuelve a intentar. / Service temporarily unavailable. Please try again.",
      {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8", "retry-after": "5", "cache-control": "no-store" },
      },
    );
    for (const cookie of response.cookies.getAll()) busy.cookies.set(cookie);
    return busy;
  }

  if (decision.signOut) {
    // Si Auth no la cierra, el servidor revoca las sesiones de esa cuenta interna.
    const userId = data.user?.id;
    await closeAuthSession(
      supabase,
      "global",
      userId
        ? {
            userId,
            admin: () => adminClient(url),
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
  // Todo menos los archivos estáticos de Next, las imágenes y las tareas programadas
  // (`/api/cron/`: no tienen sesión; cada ruta exige su propio secreto `CRON_SECRET`).
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/cron/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
