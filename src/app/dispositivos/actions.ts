"use server";

import { removeDevice, renameDevice } from "@/lib/auth/devices";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";

/**
 * Acciones de /dispositivos. Puntos de entrada públicos: lo que llega del cliente no se da
 * por bueno; `renameDevice`/`removeDevice` comprueban en el servidor que quien llama es
 * dueño o gerente activo con correo de ese negocio y limitan todo a ese negocio.
 */
export type DeviceActionResult =
  | { ok: true }
  | { ok: false; error: "invalid" | "not_found" | "forbidden" | "failed" };

export async function renameDeviceAction(
  orgId: string,
  id: string,
  name: string,
): Promise<DeviceActionResult> {
  try {
    const res = await renameDevice(await createServerClient(), String(orgId), String(id), String(name));
    return res === "ok" ? { ok: true } : { ok: false, error: res };
  } catch (e) {
    console.error("renombrar equipo falló", e instanceof Error ? e.message : "error");
    return { ok: false, error: "failed" };
  }
}

export async function removeDeviceAction(orgId: string, id: string): Promise<DeviceActionResult> {
  try {
    const res = await removeDevice(await createServerClient(), createAdminClient(), String(orgId), String(id));
    return res === "ok" ? { ok: true } : { ok: false, error: res };
  } catch (e) {
    console.error("eliminar equipo falló", e instanceof Error ? e.message : "error");
    return { ok: false, error: "failed" };
  }
}
