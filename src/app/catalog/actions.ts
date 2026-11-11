"use server";

import { revalidatePath } from "next/cache";
import { requireCatalogCtx } from "@/lib/catalog/context";
import {
  createCategory,
  createTax,
  fail,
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
