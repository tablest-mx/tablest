import { IDLE_LOCK_MS } from "@/config/app";
import { readDevice } from "@/lib/auth/session";
import IdleLock from "./IdleLock";

/**
 * Activa el bloqueo por inactividad si esta computadora está vinculada como caja.
 * Va en toda página que exige sesión: en una computadora de caja ninguna pantalla
 * con sesión abierta debe quedarse desatendida, no solo la de ventas.
 */
export default async function DeviceIdleLock() {
  const device = await readDevice();
  return device ? <IdleLock timeoutMs={IDLE_LOCK_MS} /> : null;
}
