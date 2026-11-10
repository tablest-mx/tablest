/**
 * Opciones de las cookies de sesión de Supabase.
 *
 * `httpOnly`: el JavaScript de la página no puede leer el token. Toda la aplicación
 * habla con Supabase desde el servidor (Server Components, Server Actions y el
 * proxy), así que el navegador no necesita la sesión; con esto un script inyectado
 * no puede robarla ni usarla para llamar a la API de Auth como el empleado.
 * Consecuencia: un cliente de navegador (`createBrowserClient`) NO ve la sesión.
 */
export function authCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
  };
}
