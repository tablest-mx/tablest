import { cookies } from "next/headers";
import { isStaffAccount } from "@/lib/auth/accounts";
import { DEVICE_COOKIE, verifyDevice } from "@/lib/auth/device";
import { deviceLockMode, idleTimeoutFor } from "@/lib/auth/device-lock-mode";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import IdleLock from "./IdleLock";

/**
 * Activa el bloqueo por inactividad si esta computadora está vinculada como caja.
 * Va en toda página que exige sesión: en una computadora de caja ninguna pantalla
 * con sesión abierta debe quedarse desatendida, no solo la de ventas.
 *
 * Si la sesión es de empleado (PIN) y el equipo ya no está registrado (se eliminó desde
 * "Dispositivos"), el bloqueo se monta igual y cierra la sesión de inmediato
 * (`lockAction` → `endSession` global → /login). El proxy ya la cierra en la siguiente
 * petición; esto cubre una pantalla que ya estaba abierta. Un dueño o gerente con correo
 * no depende del equipo y no se toca.
 *
 * `keepAwake` (solo la pantalla de cocina del puesto `cook`): inactividad LARGA (10 h,
 * `KITCHEN_IDLE_LOCK_MS`) mientras el equipo siga registrado, porque la tablet debe poder quedar
 * encendida durante el servicio; el cierre inmediato por equipo eliminado se conserva.
 */
export default async function DeviceIdleLock({ keepAwake = false }: { keepAwake?: boolean } = {}) {
  const device = await readDevice();
  let staff = false;
  let signed = device !== null;
  if (!device) {
    try {
      const supabase = await createServerClient();
      const { data } = await supabase.auth.getUser();
      staff = isStaffAccount(data.user);
      if (staff) signed = verifyDevice((await cookies()).get(DEVICE_COOKIE)?.value) !== null;
    } catch {
      // Sin poder confirmar la sesión no se decide nada aquí: el proxy y cada página la exigen.
    }
  }
  const timeoutMs = idleTimeoutFor(deviceLockMode({ registered: device !== null, signed, staff, keepAwake }));
  if (timeoutMs === null) return null;
  return <IdleLock timeoutMs={timeoutMs} />;
}
