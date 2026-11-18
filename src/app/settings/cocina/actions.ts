"use server";

import { authorizeDeviceManager } from "@/lib/auth/link";
import { parseKitchenMode, saveKitchenMode, type KitchenMode } from "@/lib/kitchen/config";
import { fail, type OrderResult } from "@/lib/orders/errors";
import { createServerClient } from "@/lib/supabase/server";

/**
 * Guardar la modalidad de la cocina (impresora o tablet). Punto de entrada PÚBLICO: la entrada no
 * es de fiar. Se valida primero (sin tocar la base si está mal formada), luego se comprueba que
 * quien llama es dueño o gerente activo con correo de ESE negocio (una cuenta de empleado no
 * puede), y la base lo exige otra vez (`set_kitchen_mode`). Solo escribe esa fila.
 */
export async function saveKitchenModeAction(orgId: unknown, mode: unknown): Promise<OrderResult<KitchenMode>> {
  try {
    if (typeof orgId !== "string" || !parseKitchenMode(mode)) return fail("invalid");
    const db = await createServerClient();
    const allowed = await authorizeDeviceManager(db, orgId);
    if (!allowed.ok) return fail(allowed.error);
    return await saveKitchenMode({ db, orgId: allowed.orgId }, mode);
  } catch (e) {
    console.error("saveKitchenModeAction falló", e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}
