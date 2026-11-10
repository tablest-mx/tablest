import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { DEVICE_COOKIE, verifyDevice, type DeviceLink } from "./device";

/** Vinculación de esta computadora, solo si la cookie trae una firma válida. */
export async function readDevice(): Promise<DeviceLink | null> {
  const store = await cookies();
  return verifyDevice(store.get(DEVICE_COOKIE)?.value);
}

/**
 * Cierra la sesión en el servidor de Auth y en este navegador.
 *
 * - `global`: revoca todas las sesiones del usuario (cuentas internas de empleado:
 *   solo deben estar abiertas en la caja).
 * - `local`: revoca solo esta sesión (dueño o gerente con correo: no se le cierra la
 *   sesión que tenga en otro dispositivo).
 * Pase lo que pase con la llamada a Auth, las cookies de sesión de este navegador se
 * borran: la caja no puede quedarse abierta porque falló una llamada de red.
 */
export async function endSession(supabase: SupabaseClient, scope: "global" | "local"): Promise<void> {
  try {
    const { error } = await supabase.auth.signOut({ scope });
    // No se calla: si Auth no revocó la sesión, el token de refresco sigue vivo en
    // el servidor aunque aquí se borren las cookies. Queda en el registro del servidor.
    if (error) console.error("endSession: Auth no cerró la sesión", { scope, code: error.code, status: error.status });
  } catch (e) {
    console.error("endSession: Auth no cerró la sesión", { scope, error: e instanceof Error ? e.message : "error" });
  }
  const store = await cookies();
  for (const c of store.getAll()) {
    if (c.name.startsWith("sb-") && c.value) store.delete(c.name);
  }
}
