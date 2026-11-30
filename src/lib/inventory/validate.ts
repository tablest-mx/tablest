// Validación de la forma y de los rangos de lo que llega al servicio de inventario. Puro y sin
// imports de servidor: lo usan el servicio (siempre) y las acciones (antes del contexto).
// Reflejan los CHECK de la migración 0053. Todo `parse*` recibe algo no confiable (`unknown`) y
// devuelve un objeto NUEVO con solo las llaves conocidas y los valores normalizados (uuid en
// minúsculas, textos recortados), o null si algo no cuadra.

import { validateName } from "../catalog/validate";
import { parseQty } from "./units";
import type {
  AppliesTo,
  BaseUnit,
  ConsumptionLineInput,
  ItemInput,
  ItemKind,
  PortionInput,
  PriceSource,
  QuoteInput,
  RecipeInput,
  RecipeLineInput,
  TargetsInput,
} from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_RECIPE_LINES = 200;
const MAX_PORTIONS = 100;
const MAX_TARGET_PRODUCTS = 5000;
export const MAX_QTY_MILLI = 1_000_000_000;
export const MAX_COST_CC = 1_000_000_000_000;
const MAX_FACTOR = 1_000_000;
const MAX_NOTE = 200;
const MAX_LABEL = 60;

const BASE_UNITS: readonly BaseUnit[] = ["g", "ml", "pza"];
const KINDS: readonly ItemKind[] = ["raw", "prepared"];
const SOURCES: readonly PriceSource[] = ["quote", "purchase"];
const APPLIES: readonly AppliesTo[] = ["all", "dine_in", "takeout"];

export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
/** uuid en minúsculas, o null si no es uno. */
export const uuidOf = (v: unknown): string | null => (isUuid(v) ? v.toLowerCase() : null);

const isPlain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const intIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;

/** Texto corto recortado (1..max) sin caracteres de control; null si no cuadra. */
function shortText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= 1 && t.length <= max && !/\p{Cc}/u.test(t) ? t : null;
}

/** Nota opcional: vacía = null; undefined = inválida (no es texto ni null). */
function parseNote(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  if (t === "") return null;
  return t.length <= MAX_NOTE && !/\p{Cc}/u.test(t) ? t : undefined;
}

export type CleanItem = {
  id: string | null;
  name: string;
  baseUnit: BaseUnit;
  purchaseLabel: string;
  purchaseFactor: number;
  kind: ItemKind;
  yieldBps: number | null;
};

export function parseItemInput(v: unknown): CleanItem | null {
  if (!isPlain(v)) return null;
  const i = v as Partial<Record<keyof ItemInput, unknown>>;
  let id: string | null = null;
  if (i.id !== undefined && i.id !== null) {
    id = uuidOf(i.id);
    if (id === null) return null;
  }
  const name = typeof i.name === "string" ? validateName(i.name) : null;
  const purchaseLabel = shortText(i.purchaseLabel, MAX_LABEL);
  if (name === null || purchaseLabel === null) return null;
  if (!BASE_UNITS.includes(i.baseUnit as BaseUnit)) return null;
  if (!intIn(i.purchaseFactor, 1, MAX_FACTOR)) return null;
  const kind = i.kind === undefined ? "raw" : i.kind;
  if (!KINDS.includes(kind as ItemKind)) return null;
  const yieldBps = i.yieldBps === undefined ? null : i.yieldBps;
  if (yieldBps !== null && !intIn(yieldBps, 1, 100000)) return null;
  return {
    id,
    name,
    baseUnit: i.baseUnit as BaseUnit,
    purchaseLabel,
    purchaseFactor: i.purchaseFactor,
    kind: kind as ItemKind,
    yieldBps,
  };
}

export type CleanQuote = Omit<QuoteInput, "note"> & { note: string | null };

/** Forma y rangos de una cotización; la conversión a cc necesita el factor del insumo y se hace en el servicio. */
export function parseQuoteInput(v: unknown): CleanQuote | null {
  if (!isPlain(v)) return null;
  const itemId = uuidOf(v.itemId);
  const requestId = uuidOf(v.requestId);
  if (itemId === null || requestId === null) return null;
  if (typeof v.purchaseCostCents !== "number" || !Number.isSafeInteger(v.purchaseCostCents) || v.purchaseCostCents < 1) {
    return null;
  }
  if (typeof v.purchaseQty !== "string" || parseQty(v.purchaseQty) === null) return null;
  if (!SOURCES.includes(v.source as PriceSource)) return null;
  const note = parseNote(v.note);
  if (note === undefined) return null;
  return {
    itemId,
    purchaseCostCents: v.purchaseCostCents,
    purchaseQty: v.purchaseQty,
    source: v.source as PriceSource,
    note,
    requestId,
  };
}

function parseLines<T extends { itemId: string; qtyMilli: number }>(
  v: unknown,
  withApplies: boolean,
): T[] | null {
  if (!Array.isArray(v) || v.length > MAX_RECIPE_LINES) return null;
  const seen = new Set<string>();
  const out: T[] = [];
  for (const raw of v) {
    if (!isPlain(raw)) return null;
    const itemId = uuidOf(raw.itemId);
    if (itemId === null || !intIn(raw.qtyMilli, 1, MAX_QTY_MILLI)) return null;
    let appliesTo: AppliesTo = "all";
    if (withApplies) {
      if (!APPLIES.includes(raw.appliesTo as AppliesTo)) return null;
      appliesTo = raw.appliesTo as AppliesTo;
    }
    const key = `${itemId}|${appliesTo}`;
    if (seen.has(key)) return null; // llave primaria: un insumo por (opción) o por (insumo, applies_to)
    seen.add(key);
    out.push((withApplies ? { itemId, qtyMilli: raw.qtyMilli, appliesTo } : { itemId, qtyMilli: raw.qtyMilli }) as T);
  }
  return out;
}

function parsePortions(v: unknown): PortionInput[] | null {
  if (!Array.isArray(v) || v.length > MAX_PORTIONS) return null;
  const seen = new Set<string>();
  const out: PortionInput[] = [];
  for (const raw of v) {
    if (!isPlain(raw)) return null;
    const groupId = uuidOf(raw.groupId);
    if (groupId === null || !intIn(raw.factorBps, 1000, 100000) || seen.has(groupId)) return null;
    seen.add(groupId);
    out.push({ groupId, factorBps: raw.factorBps });
  }
  return out;
}

export function parseRecipeInput(v: unknown): RecipeInput | null {
  if (!isPlain(v)) return null;
  if (v.scope === "product") {
    const productId = uuidOf(v.productId);
    const lines = parseLines<RecipeLineInput>(v.lines, true);
    if (productId === null || lines === null) return null;
    if (v.portions === undefined) return { scope: "product", productId, lines };
    const portions = parsePortions(v.portions);
    return portions === null ? null : { scope: "product", productId, lines, portions };
  }
  if (v.scope === "option") {
    const modifierId = uuidOf(v.modifierId);
    const lines = parseLines<ConsumptionLineInput>(v.lines, false);
    return modifierId === null || lines === null ? null : { scope: "option", modifierId, lines };
  }
  if (v.scope === "override") {
    const productId = uuidOf(v.productId);
    const modifierId = uuidOf(v.modifierId);
    const lines = parseLines<ConsumptionLineInput>(v.lines, false);
    if (productId === null || modifierId === null || lines === null) return null;
    return { scope: "override", productId, modifierId, lines };
  }
  return null;
}

export function parseTargetsInput(v: unknown): TargetsInput | null {
  if (!isPlain(v)) return null;
  const generalBps = v.generalBps === undefined ? null : v.generalBps;
  if (generalBps !== null && !intIn(generalBps, 1, 10000)) return null;
  if (!intIn(v.riseAlertBps, 1, 10000)) return null;
  if (!isPlain(v.byProduct)) return null;
  const entries = Object.entries(v.byProduct);
  if (entries.length > MAX_TARGET_PRODUCTS) return null;
  const byProduct: Record<string, number | null> = {};
  for (const [key, value] of entries) {
    const id = uuidOf(key);
    if (id === null || (value !== null && !intIn(value, 1, 10000))) return null;
    byProduct[id] = value;
  }
  return { generalBps, riseAlertBps: v.riseAlertBps, byProduct };
}
