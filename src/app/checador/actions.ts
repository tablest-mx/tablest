"use server";

import { readDevice } from "@/lib/auth/session";
import { MAX_IMAGE_BYTES } from "@/lib/catalog/images";
import { punchAtDevice, type PunchResult } from "@/lib/clock/punch";
import { createAdminClient } from "@/lib/supabase/server";

/**
 * Acción del reloj checador (Bloque 4). Punto de entrada PÚBLICO y sin sesión de empleado:
 * el negocio y la sucursal salen SOLO de la cookie de vinculación firmada (`readDevice`), nunca
 * del formulario. Campos: `pin` (texto), `requestId` (UUID nuevo por intento distinto, el mismo
 * en el reintento), `photo` (archivo opcional de hasta 5 MB) y `declined` ("1" si la cámara se
 * negó o no hay). El PIN no se registra nunca; a la base solo llega su hash.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PIN_FIELD = 16;

type FileLike = { size: number; arrayBuffer: () => Promise<ArrayBuffer> };
const isFileLike = (v: unknown): v is FileLike =>
  typeof v === "object" && v !== null && typeof (v as FileLike).arrayBuffer === "function" &&
  typeof (v as FileLike).size === "number";

export async function punchAction(form: FormData): Promise<PunchResult> {
  try {
    if (!(form instanceof FormData)) return { ok: false, error: "invalid" };
    const pin = form.get("pin");
    const requestId = form.get("requestId");
    const rawPhoto = form.get("photo");
    const declined = form.get("declined");
    if (typeof pin !== "string" || pin.length > MAX_PIN_FIELD) return { ok: false, error: "invalid" };
    if (typeof requestId !== "string" || !UUID.test(requestId)) return { ok: false, error: "invalid" };
    if (declined !== null && declined !== "1" && declined !== "0") return { ok: false, error: "invalid" };

    let photo: Buffer | null = null;
    if (rawPhoto !== null && rawPhoto !== "") {
      // Debe ser un archivo; el tamaño se comprueba ANTES de leerlo.
      if (!isFileLike(rawPhoto) || rawPhoto.size > MAX_IMAGE_BYTES) return { ok: false, error: "invalid" };
      if (rawPhoto.size > 0) photo = Buffer.from(await rawPhoto.arrayBuffer());
    }

    const device = await readDevice();
    if (!device) return { ok: false, error: "no_device" };
    return await punchAtDevice(createAdminClient(), device, {
      pin,
      requestId,
      photo,
      photoDeclined: declined === "1",
    });
  } catch (e) {
    console.error("punchAction falló", e instanceof Error ? e.message : "error");
    return { ok: false, error: "failed" };
  }
}
