"use server";

import { staffHome, unlockStaff, type PinFailure } from "@/lib/auth/pin-access";
import { readDevice, touchDevice } from "@/lib/auth/session";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";

/** Resultado de la entrada con PIN; `home` es la pantalla del puesto (cocina: /cocina). */
export type UnlockActionResult = { ok: true; home: string } | { ok: false; reason: PinFailure };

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
 * - `home` es solo a dónde ir: el proxy vuelve a decidir por puesto en cada petición.
 */
export async function unlockWithPin(membershipId: string, pin: string): Promise<UnlockActionResult> {
  const device = await readDevice();
  if (!device) return { ok: false, reason: "invalid" };

  try {
    const id = typeof membershipId === "string" ? membershipId.slice(0, 64) : "";
    const admin = createAdminClient();
    const result = await unlockStaff(
      admin,
      await createServerClient(),
      { orgId: device.orgId },
      id,
      typeof pin === "string" ? pin.slice(0, 16) : "",
    );
    if (!result.ok) return result;
    // Última vez en uso del equipo (la base lo limita a una vez cada 10 min). Nunca lanza.
    await touchDevice(device.deviceId);
    return { ok: true, home: await staffHome(admin, device.orgId, id) };
  } catch (e) {
    console.error("unlockWithPin falló", e instanceof Error ? e.message : "error");
    return { ok: false, reason: "invalid" };
  }
}
