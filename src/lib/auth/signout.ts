import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Cierre de sesión en el servidor de Auth, con red de seguridad para las cuentas
 * internas de empleado.
 *
 * `signOut` puede fallar (Auth caído, token ya vencido). Para un dueño o gerente con
 * correo basta con borrar las cookies de este navegador. Para un empleado NO: su
 * sesión solo debe existir en la caja, y si Auth no la revocó el token de refresco
 * seguiría vivo. Por eso, si el cierre global falla y se sabe de qué cuenta se trata,
 * el servidor borra sus sesiones directamente en la base (`revoke_staff_sessions`,
 * que solo toca cuentas internas: a una cuenta con correo no le hace nada).
 */

export interface StaffFallback {
  /** Cliente con clave de servicio, o cómo obtenerlo (solo se crea si hace falta). */
  admin: SupabaseClient | (() => SupabaseClient);
  userId: string;
}

/** Devuelve `true` si la sesión quedó revocada en el servidor (por Auth o por el respaldo). */
export async function closeAuthSession(
  supabase: SupabaseClient,
  scope: "global" | "local",
  staff?: StaffFallback,
): Promise<boolean> {
  try {
    const { error } = await supabase.auth.signOut({ scope });
    if (!error) return true;
    // No se calla: si Auth no revocó la sesión, el token de refresco sigue vivo en
    // el servidor aunque aquí se borren las cookies. Queda en el registro del servidor.
    console.error("Auth no cerró la sesión", { scope, code: error.code, status: error.status });
  } catch (e) {
    console.error("Auth no cerró la sesión", { scope, error: e instanceof Error ? e.message : "error" });
  }

  if (scope !== "global" || !staff?.userId) return false;
  try {
    const admin = typeof staff.admin === "function" ? staff.admin() : staff.admin;
    const { error } = await admin.rpc("revoke_staff_sessions", { p_user: staff.userId });
    if (error) {
      console.error("revoke_staff_sessions falló", { code: error.code });
      return false;
    }
    return true;
  } catch (e) {
    console.error("revoke_staff_sessions falló", { error: e instanceof Error ? e.message : "error" });
    return false;
  }
}
