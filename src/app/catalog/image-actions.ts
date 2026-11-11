"use server";

import { revalidatePath } from "next/cache";
import { requireCatalogCtx } from "@/lib/catalog/context";
import { removeImage, replaceImage } from "@/lib/catalog/image-flow";
import { fail, type CatalogCtx, type CatalogResult } from "@/lib/catalog/service-core";

/**
 * Acciones de imágenes del catálogo. Puntos de entrada PÚBLICOS: `catalog.manage` primero
 * (el negocio sale de la sesión), id y archivo se validan de nuevo en `image-flow`.
 */

async function run<T>(
  label: string,
  fn: (ctx: CatalogCtx) => Promise<CatalogResult<T>>,
): Promise<CatalogResult<T>> {
  try {
    const ctx = await requireCatalogCtx();
    if (!ctx.ok) return ctx;
    const result = await fn(ctx.data);
    if (result.ok) revalidatePath("/catalog");
    return result;
  } catch (e) {
    console.error(`${label} falló`, e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}

/** `formData` lleva una sola entrada `file` (un File, no texto). */
const fileOf = (formData: unknown): unknown =>
  formData instanceof FormData ? formData.get("file") : null;

export async function setProductImage(productId: unknown, formData: unknown) {
  return run("setProductImage", (ctx) => replaceImage(ctx, "product", productId, fileOf(formData)));
}

export async function setCategoryImage(categoryId: unknown, formData: unknown) {
  return run("setCategoryImage", (ctx) =>
    replaceImage(ctx, "category", categoryId, fileOf(formData)),
  );
}

export async function removeProductImage(productId: unknown) {
  return run("removeProductImage", (ctx) => removeImage(ctx, "product", productId));
}

export async function removeCategoryImage(categoryId: unknown) {
  return run("removeCategoryImage", (ctx) => removeImage(ctx, "category", categoryId));
}
