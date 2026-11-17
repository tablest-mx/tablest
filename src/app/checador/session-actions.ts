"use server";

import { redirect } from "next/navigation";
import { lockThisDevice } from "@/lib/auth/lock";

/**
 * "Cerrar sesión y abrir el checador": el checador no convive con una sesión abierta (se queda
 * desatendido en la tableta). Cierra la sesión igual que el bloqueo de la caja (`lockAction`)
 * y vuelve a `/checador`, que ya sin sesión muestra el teclado.
 */
export async function closeSessionForClockAction(): Promise<void> {
  await lockThisDevice();
  redirect("/checador");
}
