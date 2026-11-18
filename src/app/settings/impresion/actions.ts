"use server";

import { authorizeDeviceManager } from "@/lib/auth/link";
import { fail, type OrderResult } from "@/lib/orders/errors";
import { parsePrintConfig, savePrintConfig, type PrintConfig } from "@/lib/print/config";
import { createServerClient } from "@/lib/supabase/server";

/**
 * Guardar la configuración de impresión. Punto de entrada PÚBLICO: la entrada no es de fiar. Se
 * valida primero (sin tocar la base si está mal formada), luego se comprueba que quien llama es
 * dueño o gerente activo con correo de ESE negocio (una cuenta de empleado no puede), y la base
 * lo exige otra vez (`set_print_config`). Solo escribe esa fila; nada más cambia.
 */
export async function savePrintConfigAction(orgId: unknown, input: unknown): Promise<OrderResult<PrintConfig>> {
  try {
    if (typeof orgId !== "string" || !parsePrintConfig(input)) return fail("invalid");
    const db = await createServerClient();
    const allowed = await authorizeDeviceManager(db, orgId);
    if (!allowed.ok) return fail(allowed.error);
    return await savePrintConfig({ db, orgId: allowed.orgId }, input);
  } catch (e) {
    console.error("savePrintConfigAction falló", e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}
