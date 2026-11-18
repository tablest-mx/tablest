import { IDLE_LOCK_MS, KITCHEN_IDLE_LOCK_MS } from "@/config/app";

/**
 * Qué monta `DeviceIdleLock` (separado para poder probarlo):
 *
 * - `idle`: bloqueo por inactividad normal (equipo vinculado y registrado).
 * - `long`: pantalla de cocina del puesto `cook` en su equipo registrado. La tablet debe poder
 *   quedar encendida durante el servicio, pero una sesión de empleado nunca queda abierta para
 *   siempre: se bloquea tras `KITCHEN_IDLE_LOCK_MS` (10 h) sin tocarla. El cocinero también
 *   puede bloquear a mano con el botón "Bloquear" de /cocina.
 * - `now`: bloqueo que cierra la sesión de inmediato. Una sesión de empleado (PIN) solo
 *   vale en su caja; si el equipo se eliminó desde "Dispositivos" (o la firma ya no vale),
 *   la pantalla no puede quedarse abierta ni desatendida. El proxy ya la cierra en la
 *   siguiente petición; esto cubre la pantalla que ya estaba abierta.
 * - `none`: dueño o gerente con correo fuera de una caja vinculada (no depende del equipo).
 */
export type DeviceLockMode = "idle" | "long" | "now" | "none";

export function deviceLockMode(input: {
  registered: boolean;
  signed: boolean;
  staff: boolean;
  /** Pantalla de cocina del puesto `cook`: una tablet que debe quedar encendida (inactividad larga). */
  keepAwake?: boolean;
}): DeviceLockMode {
  if (input.registered) return input.keepAwake ? "long" : "idle";
  if (input.staff) return "now";
  return "none";
}

/** Milisegundos sin actividad tras los que `IdleLock` bloquea; `null` si no se monta. */
export function idleTimeoutFor(mode: DeviceLockMode): number | null {
  switch (mode) {
    case "idle":
      return IDLE_LOCK_MS;
    case "long":
      return KITCHEN_IDLE_LOCK_MS;
    case "now":
      return 0;
    default:
      return null;
  }
}
