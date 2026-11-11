"use server";

import { revalidatePath } from "next/cache";
import { requireCatalogCtx } from "@/lib/catalog/context";
import {
  createCategory,
  createTax,
  fail,
  isCents,
  isUuid,
  listCategories,
  listTaxes,
  moveCategory,
  setCategoryActive,
  updateCategory,
  updateTax,
  type CatalogCtx,
  type CatalogResult,
} from "@/lib/catalog/service-core";
import {
  createGroup,
  createModifier,
  createSection,
  listGroups,
  moveModifier,
  moveSection,
  renameSection,
  setModifierActive,
  updateGroup,
  updateModifier,
} from "@/lib/catalog/service-options";
import {
  copySectionPrices,
  createProduct,
  getProduct,
  listProducts,
  setProductActive,
  setProductGroups,
  setSectionPrices,
  updateProduct,
  type ProductPatch,
  type SectionPriceInput,
} from "@/lib/catalog/service-products";

/**
 * Acciones de servidor del catálogo. Son puntos de entrada PÚBLICOS: todo argumento es
 * no confiable. Cada una exige `catalog.manage` (requireCatalogCtx) ANTES de tocar nada;
 * el negocio sale de la sesión, nunca de los argumentos. Los ids se validan como UUID y
 * lo demás lo vuelve a validar el servicio. Devuelven resultados simples y serializables.
 */

async function run<T>(
  label: string,
  fn: (ctx: CatalogCtx) => Promise<CatalogResult<T>>,
  write = true,
): Promise<CatalogResult<T>> {
  try {
    const ctx = await requireCatalogCtx();
    if (!ctx.ok) return ctx;
    const result = await fn(ctx.data);
    if (write && result.ok) revalidatePath("/catalog");
    return result;
  } catch (e) {
    console.error(`${label} falló`, e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}

const dirOf = (v: unknown): "up" | "down" | null => (v === "up" || v === "down" ? v : null);
const obj = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

// ---------------------------------------------------------------- categorías

export async function listCategoriesAction() {
  return run("listCategoriesAction", (c) => listCategories(c), false);
}

export async function createCategoryAction(input: unknown) {
  const i = obj(input);
  return run("createCategoryAction", (c) =>
    createCategory(c, { name: i.name as string, imagePath: i.imagePath as string | null }),
  );
}

export async function updateCategoryAction(id: unknown, patch: unknown) {
  if (!isUuid(id)) return fail("invalid");
  const p = obj(patch);
  const clean: { name?: string; imagePath?: string | null } = {};
  if ("name" in p) clean.name = p.name as string;
  if ("imagePath" in p) clean.imagePath = p.imagePath as string | null;
  return run("updateCategoryAction", (c) => updateCategory(c, id, clean));
}

export async function moveCategoryAction(id: unknown, dir: unknown) {
  const d = dirOf(dir);
  if (!isUuid(id) || !d) return fail("invalid");
  return run("moveCategoryAction", (c) => moveCategory(c, id, d));
}

export async function setCategoryActiveAction(id: unknown, active: unknown) {
  if (!isUuid(id) || typeof active !== "boolean") return fail("invalid");
  return run("setCategoryActiveAction", (c) => setCategoryActive(c, id, active));
}

// ------------------------------------------------------------------ impuestos

export async function listTaxesAction() {
  return run("listTaxesAction", (c) => listTaxes(c), false);
}

function taxOf(input: unknown) {
  const i = obj(input);
  return { name: i.name as string, rateBps: i.rateBps as number, kind: i.kind as "rate" | "exempt" };
}

export async function createTaxAction(input: unknown) {
  const tax = taxOf(input);
  return run("createTaxAction", (c) => createTax(c, tax));
}

export async function updateTaxAction(id: unknown, input: unknown) {
  if (!isUuid(id)) return fail("invalid");
  const tax = taxOf(input);
  return run("updateTaxAction", (c) => updateTax(c, id, tax));
}

// ------------------------------------------------------------ grupos y opciones

export async function listGroupsAction() {
  return run("listGroupsAction", (c) => listGroups(c), false);
}

export async function createGroupAction(input: unknown) {
  const i = obj(input);
  return run("createGroupAction", (c) =>
    createGroup(c, {
      name: i.name as string,
      minSelect: i.minSelect as number,
      maxSelect: i.maxSelect as number,
    }),
  );
}

export async function updateGroupAction(id: unknown, patch: unknown) {
  if (!isUuid(id)) return fail("invalid");
  const p = obj(patch);
  const clean: { name?: string; minSelect?: number; maxSelect?: number; active?: boolean } = {};
  if ("name" in p) clean.name = p.name as string;
  if ("minSelect" in p) clean.minSelect = p.minSelect as number;
  if ("maxSelect" in p) clean.maxSelect = p.maxSelect as number;
  if ("active" in p) clean.active = p.active as boolean;
  return run("updateGroupAction", (c) => updateGroup(c, id, clean));
}

export async function createSectionAction(input: unknown) {
  const i = obj(input);
  if (!isUuid(i.groupId)) return fail("invalid");
  const groupId = i.groupId;
  return run("createSectionAction", (c) => createSection(c, { groupId, name: i.name as string }));
}

export async function renameSectionAction(id: unknown, name: unknown) {
  if (!isUuid(id) || typeof name !== "string") return fail("invalid");
  return run("renameSectionAction", (c) => renameSection(c, id, name));
}

export async function moveSectionAction(id: unknown, dir: unknown) {
  const d = dirOf(dir);
  if (!isUuid(id) || !d) return fail("invalid");
  return run("moveSectionAction", (c) => moveSection(c, id, d));
}

export async function createModifierAction(input: unknown) {
  const i = obj(input);
  if (!isUuid(i.groupId)) return fail("invalid");
  if (i.sectionId != null && !isUuid(i.sectionId)) return fail("invalid");
  const groupId = i.groupId;
  const sectionId = (i.sectionId ?? null) as string | null;
  return run("createModifierAction", (c) =>
    createModifier(c, {
      groupId,
      sectionId,
      name: i.name as string,
      priceCents: i.priceCents as number,
    }),
  );
}

export async function updateModifierAction(id: unknown, patch: unknown) {
  if (!isUuid(id)) return fail("invalid");
  const p = obj(patch);
  const clean: { name?: string; priceCents?: number; sectionId?: string | null } = {};
  if ("name" in p) clean.name = p.name as string;
  if ("priceCents" in p) clean.priceCents = p.priceCents as number;
  if ("sectionId" in p) {
    if (p.sectionId !== null && !isUuid(p.sectionId)) return fail("invalid");
    clean.sectionId = p.sectionId as string | null;
  }
  return run("updateModifierAction", (c) => updateModifier(c, id, clean));
}

export async function setModifierActiveAction(id: unknown, active: unknown) {
  if (!isUuid(id) || typeof active !== "boolean") return fail("invalid");
  return run("setModifierActiveAction", (c) => setModifierActive(c, id, active));
}

export async function moveModifierAction(id: unknown, dir: unknown) {
  const d = dirOf(dir);
  if (!isUuid(id) || !d) return fail("invalid");
  return run("moveModifierAction", (c) => moveModifier(c, id, d));
}

// ------------------------------------------------------------------ productos

const MAX_ITEMS = 1000;

/** Campos permitidos de un producto, tomados uno por uno (nunca el objeto entero). */
function productOf(i: Record<string, unknown>): ProductPatch {
  const p: ProductPatch = {};
  if ("categoryId" in i) p.categoryId = i.categoryId as string;
  if ("taxId" in i) p.taxId = i.taxId as string;
  if ("name" in i) p.name = i.name as string;
  if ("description" in i) p.description = i.description as string | null;
  if ("satProductKey" in i) p.satProductKey = i.satProductKey as string | null;
  if ("satUnitKey" in i) p.satUnitKey = i.satUnitKey as string | null;
  if ("basePriceCents" in i) p.basePriceCents = i.basePriceCents as number;
  if ("imagePath" in i) p.imagePath = i.imagePath as string | null;
  return p;
}

export async function listProductsAction() {
  return run("listProductsAction", (c) => listProducts(c), false);
}

export async function getProductAction(id: unknown) {
  if (!isUuid(id)) return fail("invalid");
  return run("getProductAction", (c) => getProduct(c, id), false);
}

export async function createProductAction(input: unknown) {
  const i = obj(input);
  if (!isUuid(i.categoryId) || !isUuid(i.taxId)) return fail("invalid");
  const p = productOf(i);
  return run("createProductAction", (c) =>
    createProduct(c, { ...p, categoryId: i.categoryId as string, taxId: i.taxId as string, name: p.name as string }),
  );
}

export async function updateProductAction(id: unknown, patch: unknown) {
  if (!isUuid(id)) return fail("invalid");
  const p = productOf(obj(patch));
  return run("updateProductAction", (c) => updateProduct(c, id, p));
}

export async function setProductActiveAction(id: unknown, active: unknown) {
  if (!isUuid(id) || typeof active !== "boolean") return fail("invalid");
  return run("setProductActiveAction", (c) => setProductActive(c, id, active));
}

export async function setProductGroupsAction(productId: unknown, groupIds: unknown) {
  if (
    !isUuid(productId) ||
    !Array.isArray(groupIds) ||
    groupIds.length > 100 ||
    !groupIds.every(isUuid)
  ) {
    return fail("invalid");
  }
  const ids = [...groupIds] as string[];
  return run("setProductGroupsAction", (c) => setProductGroups(c, productId, ids));
}

export async function setSectionPricesAction(productId: unknown, prices: unknown) {
  if (!isUuid(productId) || !Array.isArray(prices) || prices.length > MAX_ITEMS) {
    return fail("invalid");
  }
  const clean: SectionPriceInput[] = [];
  for (const raw of prices) {
    const r = obj(raw);
    if (!isUuid(r.groupId) || !isUuid(r.sectionId) || !isCents(r.priceCents)) return fail("invalid");
    clean.push({ groupId: r.groupId, sectionId: r.sectionId, priceCents: r.priceCents });
  }
  return run("setSectionPricesAction", (c) => setSectionPrices(c, productId, clean));
}

export async function copySectionPricesAction(fromProductId: unknown, toProductId: unknown) {
  if (!isUuid(fromProductId) || !isUuid(toProductId)) return fail("invalid");
  return run("copySectionPricesAction", (c) => copySectionPrices(c, fromProductId, toProductId));
}
