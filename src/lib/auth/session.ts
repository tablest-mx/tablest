import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/server";
import { DEVICE_COOKIE, verifyDevice, type DeviceLink } from "./device";
import { closeAuthSession } from "./signout";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * ¿Sigue existiendo ese equipo, de ese negocio y esa sucursal? Una consulta por llave
 * primaria (`device_exists`, solo servidor). Solo `true` exacto cuenta; cualquier error
 * o respuesta rara es `false` (no vinculado). Nunca lanza.
 *
 * `cache` de React la memoriza por petición y por argumentos exactos: una página que
 * llama varias veces a `readDevice` hace una sola consulta. Fuera de una petición de
 * React (pruebas, scripts) no memoriza nada.
 */
const deviceExists = cache(async (deviceId: string, orgId: string, branchId: string): Promise<boolean> => {
  try {
    const { data, error } = await createAdminClient().rpc("device_exists", {
      p_device: deviceId,
      p_org: orgId,
      p_branch: branchId,
    });
    if (error) {
      console.error("device_exists falló", { code: error.code });
      return false;
    }
    return data === true;
  } catch (e) {
    console.error("device_exists falló", e instanceof Error ? e.message : "error");
    return false;
  }
});

/**
 * Vinculación de esta computadora: la cookie debe traer una firma válida (v2) Y el
 * equipo debe seguir registrado en la base para ese negocio y sucursal. Un equipo
 * eliminado desde "Dispositivos", una cookie v1, alterada o vencida, o una falla al
 * consultar la base dan `null`: la computadora se trata como no vinculada (no se
 * abre acceso). Nunca lanza.
 */
export async function readDevice(): Promise<DeviceLink | null> {
  try {
    const store = await cookies();
    const link = verifyDevice(store.get(DEVICE_COOKIE)?.value);
    if (!link) return null;
    return (await deviceExists(link.deviceId, link.orgId, link.branchId)) ? link : null;
  } catch {
    return null;
  }
}

/**
 * Anota la última vez en uso del equipo (la base lo limita a una vez cada 10 minutos).
 * Es informativo: nunca lanza ni detiene a quien la llama.
 */
export async function touchDevice(deviceId: string): Promise<void> {
  try {
    if (typeof deviceId !== "string" || !UUID.test(deviceId)) return;
    const { error } = await createAdminClient().rpc("touch_device", { p_device: deviceId });
    if (error) console.error("touch_device falló", { code: error.code });
  } catch (e) {
    console.error("touch_device falló", e instanceof Error ? e.message : "error");
  }
}

/**
 * Cierra la sesión en el servidor de Auth y en este navegador.
 *
 * - `global`: revoca todas las sesiones del usuario (cuentas internas de empleado:
 *   solo deben estar abiertas en la caja).
 * - `local`: revoca solo esta sesión (dueño o gerente con correo: no se le cierra la
 *   sesión que tenga en otro dispositivo).
 * Pase lo que pase con la llamada a Auth, las cookies de sesión de este navegador se
 * borran: la caja no puede quedarse abierta porque falló una llamada de red.
 *
 * `staffUserId`: id de la cuenta cuando es una cuenta interna de empleado. Si el
 * cierre global falla en Auth, el servidor revoca sus sesiones directamente en la
 * base (ver `closeAuthSession`): el token de refresco de un empleado no sobrevive a
 * un bloqueo solo porque Auth no respondió.
 */
export async function endSession(
  supabase: SupabaseClient,
  scope: "global" | "local",
  staffUserId?: string,
): Promise<void> {
  await closeAuthSession(
    supabase,
    scope,
    staffUserId ? { admin: createAdminClient, userId: staffUserId } : undefined,
  );
  const store = await cookies();
  for (const c of store.getAll()) {
    if (c.name.startsWith("sb-") && c.value) store.delete(c.name);
  }
}
