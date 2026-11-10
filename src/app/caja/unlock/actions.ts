"use server";

import { attemptPin, openStaffSession, type UnlockResult } from "@/lib/auth/pin-access";
import { endSession, readDevice } from "@/lib/auth/session";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";

/**
 * Entrada con PIN en la computadora de caja.
 *
 * - El negocio sale SOLO de la cookie de vinculación (firmada y verificada aquí);
 *   nada de lo que manda el navegador decide contra qué negocio se prueba el PIN.
 * - `membershipId` y `pin` vienen del navegador y no se confía en ellos: la base
 *   comprueba que la membresía sea de ese negocio, esté activa y no esté bloqueada.
 * - Solo con PIN correcto se abre la sesión del empleado (cookies httpOnly).
 * - Cualquier fallo interno responde `invalid`: no se filtran detalles.
 */
export async function unlockWithPin(membershipId: string, pin: string): Promise<UnlockResult> {
  const device = await readDevice();
  if (!device) return { ok: false, reason: "invalid" };

  try {
    const admin = createAdminClient();
    const attempt = await attemptPin(admin, {
      orgId: device.orgId,
      membershipId: typeof membershipId === "string" ? membershipId.slice(0, 64) : "",
      pin: typeof pin === "string" ? pin.slice(0, 16) : "",
    });
    if (attempt.status !== "ok") return { ok: false, reason: attempt.status };

    const supabase = await createServerClient();
    // Si quedaba otra sesión en este navegador, se cierra antes de abrir la nueva.
    const { data: current } = await supabase.auth.getUser();
    if (current.user) await endSession(supabase, "local");
    await openStaffSession(admin, supabase, attempt.userId);
    return { ok: true };
  } catch (e) {
    console.error("unlockWithPin falló", e instanceof Error ? e.message : "error");
    return { ok: false, reason: "invalid" };
  }
}
