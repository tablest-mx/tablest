"use server";

import { redirect } from "next/navigation";
import { lockThisDevice } from "@/lib/auth/lock";

/**
 * Bloquea la caja: la usan el bloqueo por inactividad y el botón "cambiar usuario".
 *
 * No es una cortina sobre la pantalla: CIERRA la sesión en el servidor de Auth
 * (revoca los tokens) y borra las cookies (`lockThisDevice`). Para volver a operar hay
 * que teclear un PIN. La caja sigue vinculada y vuelve a la pantalla de PIN.
 */
export async function lockAction(): Promise<void> {
  const { linked } = await lockThisDevice();
  redirect(linked ? "/caja/unlock" : "/login");
}
