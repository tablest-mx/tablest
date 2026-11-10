import "server-only";
import { createClient } from "@supabase/supabase-js";

/**
 * Reautenticación: ¿esa es la contraseña actual de esa cuenta?
 *
 * Se comprueba con un inicio de sesión real contra Auth en un cliente AISLADO: sin
 * cookies ni almacenamiento, así que no toca ni sustituye la sesión del navegador de
 * quien lo pide. La sesión que ese inicio crea se cierra en el acto (solo esa).
 * Nunca lanza: ante cualquier fallo (contraseña incorrecta, límite de intentos de
 * Auth, red) la respuesta es `false`.
 */
export async function verifyAccountPassword(
  url: string,
  anonKey: string,
  email: string,
  password: string,
): Promise<boolean> {
  if (typeof email !== "string" || !email) return false;
  if (typeof password !== "string" || !password || password.length > 1024) return false;
  try {
    const isolated = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data, error } = await isolated.auth.signInWithPassword({ email, password });
    if (error || !data.session || !data.user) return false;
    const same = (data.user.email ?? "").toLowerCase() === email.toLowerCase();
    try {
      await isolated.auth.signOut({ scope: "local" });
    } catch {
      // La sesión de comprobación caduca sola; no afecta al resultado.
    }
    return same;
  } catch {
    return false;
  }
}
