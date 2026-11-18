"use server";

import { unlockStaff, type UnlockResult } from "@/lib/auth/pin-access";
import { readDevice, touchDevice } from "@/lib/auth/session";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";

/**
 * Entrada con PIN en la computadora de caja.
 *
 * - El negocio sale SOLO de la cookie de vinculación (firmada y verificada aquí, y con el
 *   equipo aún registrado: uno eliminado no acepta PIN); nada de lo que manda el navegador
 *   decide contra qué negocio se prueba el PIN.
 * - `membershipId` y `pin` vienen del navegador y no se confía en ellos: la base
 *   comprueba que la membresía sea de ese negocio, esté activa y no esté bloqueada.
 * - Solo con PIN correcto se abre la sesión del empleado (cookies httpOnly).
 * - Cualquier fallo interno responde `invalid`: no se filtran detalles.
 */
export async function unlockWithPin(membershipId: string, pin: string): Promise<UnlockResult> {
  const device = await readDevice();
  if (!device) return { ok: false, reason: "invalid" };

  try {
    const result = await unlockStaff(
      createAdminClient(),
      await createServerClient(),
      { orgId: device.orgId },
      typeof membershipId === "string" ? membershipId.slice(0, 64) : "",
      typeof pin === "string" ? pin.slice(0, 16) : "",
    );
    // Última vez en uso del equipo (la base lo limita a una vez cada 10 min). Nunca lanza.
    if (result.ok) await touchDevice(device.deviceId);
    return result;
  } catch (e) {
    console.error("unlockWithPin falló", e instanceof Error ? e.message : "error");
    return { ok: false, reason: "invalid" };
  }
}
