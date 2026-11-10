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
    if (error) console.error("signOut falló", { code: error.code });
  } catch {
    console.error("signOut falló");
  }
  const store = await cookies();
  for (const c of store.getAll()) {
    if (c.name.startsWith("sb-") && c.value) store.delete(c.name);
  }
}
