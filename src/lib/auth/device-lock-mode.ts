/**
 * Qué monta `DeviceIdleLock` (separado para poder probarlo):
 *
 * - `idle`: bloqueo por inactividad normal (equipo vinculado y registrado).
 * - `now`: bloqueo que cierra la sesión de inmediato. Una sesión de empleado (PIN) solo
 *   vale en su caja; si el equipo se eliminó desde "Dispositivos" (o la firma ya no vale),
 *   la pantalla no puede quedarse abierta ni desatendida. El proxy ya la cierra en la
 *   siguiente petición; esto cubre la pantalla que ya estaba abierta.
 * - `none`: dueño o gerente con correo fuera de una caja vinculada (no depende del equipo).
 */
export type DeviceLockMode = "idle" | "now" | "none";

export function deviceLockMode(input: {
  registered: boolean;
  signed: boolean;
  staff: boolean;
  /** Pantalla de cocina del puesto `cook`: una tablet que debe quedar encendida y sin bloqueo. */
  keepAwake?: boolean;
}): DeviceLockMode {
  if (input.registered) return input.keepAwake ? "none" : "idle";
  if (input.staff) return "now";
  return "none";
}
