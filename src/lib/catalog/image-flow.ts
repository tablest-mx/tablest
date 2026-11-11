import "server-only";
import { deleteCatalogImage, uploadProcessed } from "./image-storage";
import { ImageError, MAX_IMAGE_BYTES, processImage } from "./images";
import { setProductImagePath } from "./service-products";
import {
  fail,
  isUuid,
  ok,
  setCategoryImagePath,
  type CatalogCtx,
  type CatalogResult,
} from "./service-core";

type Setter = (
  ctx: CatalogCtx,
  id: string,
  path: string | null,
) => Promise<CatalogResult<{ previous: string | null }>>;

const setters: Record<"product" | "category", Setter> = {
  product: setProductImagePath,
  category: setCategoryImagePath,
};

/**
 * Cambia la foto: valida → procesa → sube → actualiza la fila → SOLO ENTONCES borra la anterior.
 * Si la imagen es inválida no se toca la fila ni se sube nada; si la fila no se puede actualizar
 * se borra el archivo nuevo (compensación). Un fallo nunca pierde el producto o la categoría.
 */
export async function replaceImage(
  ctx: CatalogCtx,
  kind: "product" | "category",
  id: unknown,
  file: unknown,
): Promise<CatalogResult<{ path: string }>> {
  if (!isUuid(id)) return fail("invalid");
  // Debe ser un archivo (no texto); el tamaño se comprueba ANTES de leerlo.
  if (typeof file !== "object" || file === null || typeof (file as File).arrayBuffer !== "function") {
    return fail("invalid");
  }
  const f = file as File;
  if (typeof f.size !== "number" || f.size <= 0 || f.size > MAX_IMAGE_BYTES) return fail("invalid");

  // Que exista en el negocio antes de gastar CPU en decodificar (la lectura va por RLS).
  const table = kind === "product" ? "products" : "categories";
  const exists = await ctx.db.from(table).select("id").eq("org_id", ctx.orgId).eq("id", id);
  if (exists.error) {
    console.error("catalogo: imagen, comprobación falló");
    return fail("failed");
  }
  if ((exists.data ?? []).length === 0) return fail("not_found");

  let webp: Buffer;
  try {
    webp = (await processImage(Buffer.from(await f.arrayBuffer()), f.type)).webp;
  } catch (e) {
    return e instanceof ImageError ? fail("invalid") : fail("failed");
  }

  const up = await uploadProcessed(ctx.orgId, webp);
  if (!up.ok) return up;

  const set = await setters[kind](ctx, id, up.data.path);
  if (!set.ok) {
    await deleteCatalogImage(ctx.orgId, up.data.path); // compensación
    return set;
  }
  if (set.data.previous && set.data.previous !== up.data.path) {
    await deleteCatalogImage(ctx.orgId, set.data.previous);
  }
  return ok({ path: up.data.path });
}

/** Quita la foto: primero la fila (image_path null), después el archivo. */
export async function removeImage(
  ctx: CatalogCtx,
  kind: "product" | "category",
  id: unknown,
): Promise<CatalogResult<null>> {
  if (!isUuid(id)) return fail("invalid");
  const set = await setters[kind](ctx, id, null);
  if (!set.ok) return set;
  await deleteCatalogImage(ctx.orgId, set.data.previous);
  return ok(null);
}
