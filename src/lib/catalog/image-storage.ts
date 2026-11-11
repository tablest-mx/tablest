import "server-only";
import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/server";
import { isCatalogImagePath } from "./image-url";
import { processImage } from "./images";
import { fail, isUuid, ok, type CatalogResult } from "./service-core";

export { catalogImageUrl } from "./image-url";

const BUCKET = "catalog";

/**
 * Procesa (de nuevo, por si el llamador no lo hizo) y sube a `catalog/<orgId>/<uuid>.webp`
 * con la clave de servicio. Devuelve la ruta RELATIVA que se guarda en la base.
 * Solo el servidor escribe en el bucket: no hay políticas para `authenticated`.
 */
export async function uploadCatalogImage(
  orgId: string,
  file: Buffer,
  mime: string,
): Promise<CatalogResult<{ path: string }>> {
  if (!isUuid(orgId)) return fail("invalid");
  let webp: Buffer;
  try {
    webp = (await processImage(file, mime)).webp;
  } catch {
    return fail("invalid");
  }
  return uploadProcessed(orgId, webp);
}

/** Sube un WebP ya procesado (lo que devuelve `processImage`). */
export async function uploadProcessed(
  orgId: string,
  webp: Buffer,
): Promise<CatalogResult<{ path: string }>> {
  if (!isUuid(orgId)) return fail("invalid");
  const path = `${orgId.toLowerCase()}/${randomUUID().toLowerCase()}.webp`;
  try {
    const { error } = await createAdminClient()
      .storage.from(BUCKET)
      .upload(path, webp, { contentType: "image/webp", upsert: false });
    if (error) {
      console.error("catalogo: subida de imagen falló");
      return fail("failed");
    }
    return ok({ path });
  } catch {
    console.error("catalogo: subida de imagen falló");
    return fail("failed");
  }
}

/**
 * Borra una imagen. Solo si la ruta tiene la forma `<uuid>/<uuid>.webp` Y está en la carpeta
 * del negocio dado; cualquier otra ruta se ignora. Nunca lanza (un archivo huérfano no debe
 * romper la operación del usuario).
 */
export async function deleteCatalogImage(orgId: string, path: string | null): Promise<void> {
  if (!path || !isUuid(orgId) || !isCatalogImagePath(path)) return;
  if (!path.startsWith(`${orgId.toLowerCase()}/`)) return;
  try {
    const { error } = await createAdminClient().storage.from(BUCKET).remove([path]);
    if (error) console.error("catalogo: borrado de imagen falló");
  } catch {
    console.error("catalogo: borrado de imagen falló");
  }
}
