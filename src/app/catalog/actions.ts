"use server";

import { revalidatePath } from "next/cache";
import { requireCatalogCtx } from "@/lib/catalog/context";
import {
  createCategory,
  createTable,
  createTax,
  fail,
  isCents,
  isUuid,
  listCategories,
  listTaxes,
  moveCategory,
  moveTable,
  setCategoryActive,
  setTableActive,
  updateCategory,
  updateTable,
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
  createPromotion,
  listPromotions,
  setPromotionActive,
  setPromotionTargets,
  updatePromotion,
  type TargetInput,
} from "@/lib/catalog/service-promotions";
import type { PromotionInput } from "@/lib/catalog/validate";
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
  orgId: unknown,
  fn: (ctx: CatalogCtx) => Promise<CatalogResult<T>>,
  write = true,
): Promise<CatalogResult<T>> {
  try {
    // `orgId` solo elige entre los negocios propios (lo valida resolveSessionContext).
    if (orgId != null && typeof orgId !== "string") return fail("invalid");
    const ctx = await requireCatalogCtx(orgId ?? null);
    if (!ctx.ok) return ctx;
    const result = await fn(ctx.data);
    if (write && result.ok) revalidatePath("/catalog", "layout");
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

export async function listCategoriesAction(orgId?: unknown) {
  return run("listCategoriesAction", orgId, (c) => listCategories(c), false);
}

export async function createCategoryAction(input: unknown, orgId?: unknown) {
  const i = obj(input);
  return run("createCategoryAction", orgId, (c) =>
    createCategory(c, { name: i.name as string }),
  );
}

export async function updateCategoryAction(id: unknown, patch: unknown, orgId?: unknown) {
  if (!isUuid(id)) return fail("invalid");
  const p = obj(patch);
  const clean: { name?: string } = {};
  if ("name" in p) clean.name = p.name as string;
  return run("updateCategoryAction", orgId, (c) => updateCategory(c, id, clean));
}

export async function moveCategoryAction(id: unknown, dir: unknown, orgId?: unknown) {
  const d = dirOf(dir);
  if (!isUuid(id) || !d) return fail("invalid");
  return run("moveCategoryAction", orgId, (c) => moveCategory(c, id, d));
}

export async function setCategoryActiveAction(id: unknown, active: unknown, orgId?: unknown) {
  if (!isUuid(id) || typeof active !== "boolean") return fail("invalid");
  return run("setCategoryActiveAction", orgId, (c) => setCategoryActive(c, id, active));
}

// ------------------------------------------------------------------ impuestos

export async function listTaxesAction(orgId?: unknown) {
  return run("listTaxesAction", orgId, (c) => listTaxes(c), false);
}

function taxOf(input: unknown) {
  const i = obj(input);
  return { name: i.name as string, rateBps: i.rateBps as number, kind: i.kind as "rate" | "exempt" };
}

export async function createTaxAction(input: unknown, orgId?: unknown) {
  const tax = taxOf(input);
  return run("createTaxAction", orgId, (c) => createTax(c, tax));
}

export async function updateTaxAction(id: unknown, input: unknown, orgId?: unknown) {
  if (!isUuid(id)) return fail("invalid");
  const tax = taxOf(input);
  return run("updateTaxAction", orgId, (c) => updateTax(c, id, tax));
}

// ------------------------------------------------------------ grupos y opciones

export async function listGroupsAction(orgId?: unknown) {
  return run("listGroupsAction", orgId, (c) => listGroups(c), false);
}

export async function createGroupAction(input: unknown, orgId?: unknown) {
  const i = obj(input);
  return run("createGroupAction", orgId, (c) =>
    createGroup(c, {
      name: i.name as string,
      minSelect: i.minSelect as number,
      maxSelect: i.maxSelect as number,
    }),
  );
}

export async function updateGroupAction(id: unknown, patch: unknown, orgId?: unknown) {
  if (!isUuid(id)) return fail("invalid");
  const p = obj(patch);
  const clean: { name?: string; minSelect?: number; maxSelect?: number; active?: boolean } = {};
  if ("name" in p) clean.name = p.name as string;
  if ("minSelect" in p) clean.minSelect = p.minSelect as number;
  if ("maxSelect" in p) clean.maxSelect = p.maxSelect as number;
  if ("active" in p) clean.active = p.active as boolean;
  return run("updateGroupAction", orgId, (c) => updateGroup(c, id, clean));
}

export async function createSectionAction(input: unknown, orgId?: unknown) {
  const i = obj(input);
  if (!isUuid(i.groupId)) return fail("invalid");
  const groupId = i.groupId;
  return run("createSectionAction", orgId, (c) => createSection(c, { groupId, name: i.name as string }));
}

export async function renameSectionAction(id: unknown, name: unknown, orgId?: unknown) {
  if (!isUuid(id) || typeof name !== "string") return fail("invalid");
  return run("renameSectionAction", orgId, (c) => renameSection(c, id, name));
}

export async function moveSectionAction(id: unknown, dir: unknown, orgId?: unknown) {
  const d = dirOf(dir);
  if (!isUuid(id) || !d) return fail("invalid");
  return run("moveSectionAction", orgId, (c) => moveSection(c, id, d));
}

export async function createModifierAction(input: unknown, orgId?: unknown) {
  const i = obj(input);
  if (!isUuid(i.groupId)) return fail("invalid");
  if (i.sectionId != null && !isUuid(i.sectionId)) return fail("invalid");
  const groupId = i.groupId;
  const sectionId = (i.sectionId ?? null) as string | null;
  return run("createModifierAction", orgId, (c) =>
    createModifier(c, {
      groupId,
      sectionId,
      name: i.name as string,
      priceCents: i.priceCents as number,
    }),
  );
}

export async function updateModifierAction(id: unknown, patch: unknown, orgId?: unknown) {
  if (!isUuid(id)) return fail("invalid");
  const p = obj(patch);
  const clean: { name?: string; priceCents?: number; sectionId?: string | null } = {};
  if ("name" in p) clean.name = p.name as string;
  if ("priceCents" in p) clean.priceCents = p.priceCents as number;
  if ("sectionId" in p) {
    if (p.sectionId !== null && !isUuid(p.sectionId)) return fail("invalid");
    clean.sectionId = p.sectionId as string | null;
  }
  return run("updateModifierAction", orgId, (c) => updateModifier(c, id, clean));
}

export async function setModifierActiveAction(id: unknown, active: unknown, orgId?: unknown) {
  if (!isUuid(id) || typeof active !== "boolean") return fail("invalid");
  return run("setModifierActiveAction", orgId, (c) => setModifierActive(c, id, active));
}

export async function moveModifierAction(id: unknown, dir: unknown, orgId?: unknown) {
  const d = dirOf(dir);
  if (!isUuid(id) || !d) return fail("invalid");
  return run("moveModifierAction", orgId, (c) => moveModifier(c, id, d));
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
  return p;
}

export async function listProductsAction(orgId?: unknown) {
  return run("listProductsAction", orgId, (c) => listProducts(c), false);
}

export async function getProductAction(id: unknown, orgId?: unknown) {
  if (!isUuid(id)) return fail("invalid");
  return run("getProductAction", orgId, (c) => getProduct(c, id), false);
}

export async function createProductAction(input: unknown, orgId?: unknown) {
  const i = obj(input);
  if (!isUuid(i.categoryId) || !isUuid(i.taxId)) return fail("invalid");
  const p = productOf(i);
  return run("createProductAction", orgId, (c) =>
    createProduct(c, { ...p, categoryId: i.categoryId as string, taxId: i.taxId as string, name: p.name as string }),
  );
}

export async function updateProductAction(id: unknown, patch: unknown, orgId?: unknown) {
  if (!isUuid(id)) return fail("invalid");
  const p = productOf(obj(patch));
  return run("updateProductAction", orgId, (c) => updateProduct(c, id, p));
}

export async function setProductActiveAction(id: unknown, active: unknown, orgId?: unknown) {
  if (!isUuid(id) || typeof active !== "boolean") return fail("invalid");
  return run("setProductActiveAction", orgId, (c) => setProductActive(c, id, active));
}

export async function setProductGroupsAction(productId: unknown, groupIds: unknown, orgId?: unknown) {
  if (
    !isUuid(productId) ||
    !Array.isArray(groupIds) ||
    groupIds.length > 100 ||
    !groupIds.every(isUuid)
  ) {
    return fail("invalid");
  }
  const ids = [...groupIds] as string[];
  return run("setProductGroupsAction", orgId, (c) => setProductGroups(c, productId, ids));
}

export async function setSectionPricesAction(productId: unknown, prices: unknown, orgId?: unknown) {
  if (!isUuid(productId) || !Array.isArray(prices) || prices.length > MAX_ITEMS) {
    return fail("invalid");
  }
  const clean: SectionPriceInput[] = [];
  for (const raw of prices) {
    const r = obj(raw);
    if (!isUuid(r.groupId) || !isUuid(r.sectionId) || !isCents(r.priceCents)) return fail("invalid");
    clean.push({ groupId: r.groupId, sectionId: r.sectionId, priceCents: r.priceCents });
  }
  return run("setSectionPricesAction", orgId, (c) => setSectionPrices(c, productId, clean));
}

export async function copySectionPricesAction(fromProductId: unknown, toProductId: unknown, orgId?: unknown) {
  if (!isUuid(fromProductId) || !isUuid(toProductId)) return fail("invalid");
  return run("copySectionPricesAction", orgId, (c) => copySectionPrices(c, fromProductId, toProductId));
}

// ----------------------------------------------------------------- promociones

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** Texto opcional del navegador: ausente o vacío es null; algo que no es texto es inválido (undefined). */
function textOrNull(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length > 1000) return undefined;
  return v.trim() === "" ? null : v.trim();
}

/** Campos de la regla, uno por uno y con su tipo. null = algo viene mal formado. */
function promotionPatchOf(i: Record<string, unknown>): Partial<PromotionInput> | null {
  const p: Partial<PromotionInput> = {};
  if ("name" in i) {
    if (typeof i.name !== "string" || i.name.length > 1000) return null;
    p.name = i.name;
  }
  if ("kind" in i) {
    if (i.kind !== "x_for_y" && i.kind !== "n_for_price") return null;
    p.kind = i.kind;
  }
  for (const k of ["buyQty", "payQty", "qty", "priceCents", "priority"] as const) {
    if (k in i && i[k] !== undefined && i[k] !== null) {
      if (!isNum(i[k])) return null;
      p[k] = i[k] as number;
    }
  }
  if ("daysOfWeek" in i) {
    if (!Array.isArray(i.daysOfWeek) || i.daysOfWeek.length > 7 || !i.daysOfWeek.every(isNum)) return null;
    p.daysOfWeek = [...i.daysOfWeek] as number[];
  }
  for (const k of ["timeFrom", "timeTo", "validFrom", "validTo"] as const) {
    if (k in i) {
      const v = textOrNull(i[k]);
      if (v === undefined) return null;
      p[k] = v;
    }
  }
  if ("combinable" in i) {
    if (typeof i.combinable !== "boolean") return null;
    p.combinable = i.combinable;
  }
  return p;
}

function targetsOf(v: unknown): TargetInput[] | null {
  if (!Array.isArray(v) || v.length > 200) return null;
  const out: TargetInput[] = [];
  for (const raw of v) {
    const t = obj(raw);
    if (!isUuid(t.productId)) return null;
    if (t.sectionId != null && !isUuid(t.sectionId)) return null;
    out.push({ productId: t.productId, sectionId: (t.sectionId ?? null) as string | null });
  }
  return out;
}

export async function listPromotionsAction(orgId?: unknown) {
  return run("listPromotionsAction", orgId, (c) => listPromotions(c), false);
}

export async function createPromotionAction(input: unknown, targets: unknown, orgId?: unknown) {
  const p = promotionPatchOf(obj(input));
  const t = targetsOf(targets);
  if (!p || !t) return fail("invalid");
  // daysOfWeek se exige explícito (la base no admite nulo); el servicio valida el resto.
  const full = { ...p, daysOfWeek: p.daysOfWeek ?? [] } as PromotionInput;
  return run("createPromotionAction", orgId, (c) => createPromotion(c, full, t));
}

export async function updatePromotionAction(id: unknown, patch: unknown, orgId?: unknown) {
  if (!isUuid(id)) return fail("invalid");
  const p = promotionPatchOf(obj(patch));
  if (!p) return fail("invalid");
  return run("updatePromotionAction", orgId, (c) => updatePromotion(c, id, p));
}

export async function setPromotionActiveAction(id: unknown, active: unknown, orgId?: unknown) {
  if (!isUuid(id) || typeof active !== "boolean") return fail("invalid");
  return run("setPromotionActiveAction", orgId, (c) => setPromotionActive(c, id, active));
}

export async function setPromotionTargetsAction(id: unknown, targets: unknown, orgId?: unknown) {
  const t = targetsOf(targets);
  if (!isUuid(id) || !t) return fail("invalid");
  return run("setPromotionTargetsAction", orgId, (c) => setPromotionTargets(c, id, t));
}

// ---------------------------------------------------------------------- mesas

// La sucursal es del negocio de la sesión: la base lo comprueba (clave foránea compuesta
// (org_id, branch_id) y RLS), así que una sucursal ajena no escribe nada.

export async function createTableAction(branchId: unknown, input: unknown, orgId?: unknown) {
  if (!isUuid(branchId)) return fail("invalid");
  const i = obj(input);
  if (typeof i.name !== "string") return fail("invalid");
  const name = i.name;
  return run("createTableAction", orgId, (c) => createTable(c, branchId, { name }));
}

export async function updateTableAction(branchId: unknown, id: unknown, patch: unknown, orgId?: unknown) {
  if (!isUuid(branchId) || !isUuid(id)) return fail("invalid");
  const p = obj(patch);
  if (typeof p.name !== "string") return fail("invalid");
  const name = p.name;
  return run("updateTableAction", orgId, (c) => updateTable(c, branchId, id, { name }));
}

export async function setTableActiveAction(branchId: unknown, id: unknown, active: unknown, orgId?: unknown) {
  if (!isUuid(branchId) || !isUuid(id) || typeof active !== "boolean") return fail("invalid");
  return run("setTableActiveAction", orgId, (c) => setTableActive(c, branchId, id, active));
}

export async function moveTableAction(branchId: unknown, id: unknown, dir: unknown, orgId?: unknown) {
  const d = dirOf(dir);
  if (!isUuid(branchId) || !isUuid(id) || !d) return fail("invalid");
  return run("moveTableAction", orgId, (c) => moveTable(c, branchId, id, d));
}
