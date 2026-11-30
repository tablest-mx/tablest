"use server";

import { revalidatePath } from "next/cache";
import { requireInventoryCtx } from "@/lib/inventory/context";
import {
  listItems,
  loadCostingData,
  loadRecipes,
  loadSettings,
  loadShoppingList,
  loadStock,
  priceHistory,
  quotePrice,
  recordCount,
  recordPurchase,
  recordWaste,
  reverseItem,
  saveItem,
  saveRecipe,
  saveTargets,
  setConsume,
  setItemActive,
  setLevels,
} from "@/lib/inventory/service";
import type { InvCtx, InvResult } from "@/lib/inventory/types";
import {
  parseCountInput,
  parseItemInput,
  parseLevelsInput,
  parsePurchaseInput,
  parseQuoteInput,
  parseRecipeInput,
  parseReverseInput,
  parseTargetsInput,
  parseWasteInput,
  uuidOf,
} from "@/lib/inventory/validate";

/**
 * Acciones de servidor de inventario. Son puntos de entrada PÚBLICOS: todo argumento es no
 * confiable. Cada una valida la FORMA de lo que recibe (y devuelve `invalid`) ANTES de pedir el
 * contexto; después `requireInventoryCtx` exige `inventory.view` (leer) o `inventory.manage`
 * (escribir) y una cuenta con correo, y el servicio vuelve a validar rangos. El negocio sale de la
 * sesión, nunca de los argumentos: `orgId` solo elige entre los negocios propios y `branchId`
 * entre las sucursales del negocio. Devuelven llaves de error cerradas, nunca texto de la base.
 * Tras escribir se revalida `/inventario` completo.
 */

const fail = (error: "invalid" | "failed") => ({ ok: false as const, error });

async function run<T>(
  label: string,
  scope: { orgId: unknown; branchId: unknown },
  write: boolean,
  fn: (ctx: InvCtx) => Promise<InvResult<T>>,
): Promise<InvResult<T>> {
  try {
    const orgId = scope.orgId ?? null;
    const branchId = scope.branchId ?? null;
    if ((orgId !== null && typeof orgId !== "string") || (branchId !== null && typeof branchId !== "string")) {
      return fail("invalid");
    }
    const ctx = await requireInventoryCtx({ orgId, branchId, write });
    if (!ctx.ok) return ctx;
    const result = await fn(ctx.data);
    if (write && result.ok) revalidatePath("/inventario", "layout");
    return result;
  } catch (e) {
    console.error(`${label} falló`, e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}

// ------------------------------------------------------------------- lecturas

export async function listItemsAction(orgId?: unknown, branchId?: unknown) {
  return run("listItemsAction", { orgId, branchId }, false, (c) => listItems(c));
}

export async function priceHistoryAction(itemId: unknown, orgId?: unknown, branchId?: unknown) {
  const id = uuidOf(itemId);
  if (id === null) return fail("invalid");
  return run("priceHistoryAction", { orgId, branchId }, false, (c) => priceHistory(c, id));
}

export async function loadSettingsAction(orgId?: unknown, branchId?: unknown) {
  return run("loadSettingsAction", { orgId, branchId }, false, (c) => loadSettings(c));
}

export async function loadRecipesAction(orgId?: unknown, branchId?: unknown) {
  return run("loadRecipesAction", { orgId, branchId }, false, (c) => loadRecipes(c));
}

export async function loadCostingDataAction(orgId?: unknown, branchId?: unknown) {
  return run("loadCostingDataAction", { orgId, branchId }, false, (c) => loadCostingData(c));
}

// ------------------------------------------------------------------ escrituras

export async function saveItemAction(input: unknown, orgId?: unknown, branchId?: unknown) {
  const item = parseItemInput(input);
  if (!item) return fail("invalid");
  return run("saveItemAction", { orgId, branchId }, true, (c) => saveItem(c, item));
}

export async function setItemActiveAction(id: unknown, active: unknown, orgId?: unknown, branchId?: unknown) {
  const itemId = uuidOf(id);
  if (itemId === null || typeof active !== "boolean") return fail("invalid");
  return run("setItemActiveAction", { orgId, branchId }, true, (c) => setItemActive(c, itemId, active));
}

export async function quotePriceAction(input: unknown, orgId?: unknown, branchId?: unknown) {
  const quote = parseQuoteInput(input);
  if (!quote) return fail("invalid");
  return run("quotePriceAction", { orgId, branchId }, true, (c) => quotePrice(c, quote));
}

export async function saveRecipeAction(input: unknown, orgId?: unknown, branchId?: unknown) {
  const recipe = parseRecipeInput(input);
  if (!recipe) return fail("invalid");
  return run("saveRecipeAction", { orgId, branchId }, true, (c) => saveRecipe(c, recipe));
}

// ------------------------------------------------------------- existencias

export async function loadStockAction(orgId?: unknown, branchId?: unknown) {
  return run("loadStockAction", { orgId, branchId }, false, (c) => loadStock(c));
}

export async function loadShoppingListAction(orgId?: unknown, branchId?: unknown) {
  return run("loadShoppingListAction", { orgId, branchId }, false, (c) => loadShoppingList(c));
}

export async function recordPurchaseAction(input: unknown, orgId?: unknown, branchId?: unknown) {
  const purchase = parsePurchaseInput(input);
  if (!purchase) return fail("invalid");
  return run("recordPurchaseAction", { orgId, branchId }, true, (c) => recordPurchase(c, purchase));
}

export async function recordWasteAction(input: unknown, orgId?: unknown, branchId?: unknown) {
  const waste = parseWasteInput(input);
  if (!waste) return fail("invalid");
  return run("recordWasteAction", { orgId, branchId }, true, (c) => recordWaste(c, waste));
}

export async function recordCountAction(input: unknown, orgId?: unknown, branchId?: unknown) {
  const count = parseCountInput(input);
  if (!count) return fail("invalid");
  return run("recordCountAction", { orgId, branchId }, true, (c) => recordCount(c, count));
}

export async function setLevelsAction(input: unknown, orgId?: unknown, branchId?: unknown) {
  const levels = parseLevelsInput(input);
  if (!levels) return fail("invalid");
  return run("setLevelsAction", { orgId, branchId }, true, (c) => setLevels(c, levels));
}

export async function setConsumeAction(enabled: unknown, orgId?: unknown, branchId?: unknown) {
  if (typeof enabled !== "boolean") return fail("invalid");
  return run("setConsumeAction", { orgId, branchId }, true, (c) => setConsume(c, enabled));
}

export async function reverseItemAction(input: unknown, orgId?: unknown, branchId?: unknown) {
  const reverse = parseReverseInput(input);
  if (!reverse) return fail("invalid");
  return run("reverseItemAction", { orgId, branchId }, true, (c) => reverseItem(c, reverse));
}

export async function saveTargetsAction(input: unknown, orgId?: unknown, branchId?: unknown) {
  const targets = parseTargetsInput(input);
  if (!targets) return fail("invalid");
  return run("saveTargetsAction", { orgId, branchId }, true, (c) => saveTargets(c, targets));
}
