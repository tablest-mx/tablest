import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { createAdminClient } from "@/lib/supabase/server";
import { DEVICE_COOKIE, verifyDevice, type DeviceLink } from "./device";
import { closeAuthSession } from "./signout";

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
 *
 * `staffUserId`: id de la cuenta cuando es una cuenta interna de empleado. Si el
 * cierre global falla en Auth, el servidor revoca sus sesiones directamente en la
 * base (ver `closeAuthSession`): el token de refresco de un empleado no sobrevive a
 * un bloqueo solo porque Auth no respondió.
 */
export async function endSession(
  supabase: SupabaseClient,
  scope: "global" | "local",
  staffUserId?: string,
): Promise<void> {
  await closeAuthSession(
    supabase,
    scope,
    staffUserId ? { admin: createAdminClient, userId: staffUserId } : undefined,
  );
  const store = await cookies();
  for (const c of store.getAll()) {
    if (c.name.startsWith("sb-") && c.value) store.delete(c.name);
  }
}
