"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isStaffAccount } from "@/lib/auth/accounts";
import { endSession, readDevice } from "@/lib/auth/session";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";

/** Anota el bloqueo en la bitácora del negocio de la caja. Nunca interrumpe el bloqueo. */
async function logLock(orgId: string, userId: string): Promise<void> {
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("memberships")
      .select("id")
      .eq("org_id", orgId)
      .eq("user_id", userId)
      .maybeSingle<{ id: string }>();
    if (!data) return;
    const { error } = await admin
      .from("access_log")
      .insert({ org_id: orgId, membership_id: data.id, event: "session_locked" });
    if (error) console.error("access_log falló", { code: error.code });
  } catch {
    console.error("access_log falló");
  }
}

/**
 * Bloquea la caja: la usan el bloqueo por inactividad y el botón "cambiar usuario".
 *
 * No es una cortina sobre la pantalla: CIERRA la sesión en el servidor de Auth
 * (revoca los tokens) y borra las cookies. Para volver a operar hay que teclear un
 * PIN. La sesión de una cuenta interna de empleado se cierra en todos lados; la de
 * un dueño o gerente con correo, solo en esta computadora.
 */
export async function lockAction(): Promise<void> {
  const device = await readDevice();
  try {
    const supabase = await createServerClient();
    const { data } = await supabase.auth.getUser();
    if (data.user) {
      if (device) await logLock(device.orgId, data.user.id);
      const staff = isStaffAccount(data.user);
      await endSession(supabase, staff ? "global" : "local", staff ? data.user.id : undefined);
    }
  } catch (e) {
    console.error("lockAction: fallo al cerrar la sesión", e instanceof Error ? e.message : "error");
  } finally {
    // Pase lo que pase arriba (Auth caído, sesión ya inválida), este navegador se
    // queda sin cookies de sesión. La cookie de vinculación NO se toca: la caja
    // sigue vinculada y vuelve a la pantalla de PIN.
    const store = await cookies();
    for (const c of store.getAll()) {
      if (c.name.startsWith("sb-") && c.value) store.delete(c.name);
    }
  }
  redirect(device ? "/caja/unlock" : "/login");
}
