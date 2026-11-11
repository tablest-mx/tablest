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
  orgId: unknown,
  fn: (ctx: CatalogCtx) => Promise<CatalogResult<T>>,
): Promise<CatalogResult<T>> {
  try {
    if (orgId != null && typeof orgId !== "string") return fail("invalid");
    const ctx = await requireCatalogCtx(orgId ?? null);
    if (!ctx.ok) return ctx;
    const result = await fn(ctx.data);
    if (result.ok) revalidatePath("/catalog", "layout");
    return result;
  } catch (e) {
    console.error(`${label} falló`, e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}

/** `formData` lleva una sola entrada `file` (un File, no texto). */
const fileOf = (formData: unknown): unknown =>
  formData instanceof FormData ? formData.get("file") : null;

export async function setProductImage(productId: unknown, formData: unknown, orgId?: unknown) {
  return run("setProductImage", orgId, (ctx) => replaceImage(ctx, "product", productId, fileOf(formData)));
}

export async function setCategoryImage(categoryId: unknown, formData: unknown, orgId?: unknown) {
  return run("setCategoryImage", orgId, (ctx) =>
    replaceImage(ctx, "category", categoryId, fileOf(formData)),
  );
}

export async function removeProductImage(productId: unknown, orgId?: unknown) {
  return run("removeProductImage", orgId, (ctx) => removeImage(ctx, "product", productId));
}

export async function removeCategoryImage(categoryId: unknown, orgId?: unknown) {
  return run("removeCategoryImage", orgId, (ctx) => removeImage(ctx, "category", categoryId));
}
