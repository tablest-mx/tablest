// Validación de la forma y de los rangos de lo que llega al servicio de inventario. Puro y sin
// imports de servidor: lo usan el servicio (siempre) y las acciones (antes del contexto).
// Reflejan los CHECK de la migración 0053. Todo `parse*` recibe algo no confiable (`unknown`) y
// devuelve un objeto NUEVO con solo las llaves conocidas y los valores normalizados (uuid en
// minúsculas, textos recortados), o null si algo no cuadra.

import { validateName } from "../catalog/validate";
import { WASTE_REASONS, type WasteReason } from "./stock";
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

// ------------------------------------------------------------ existencias (Etapa 2)

export const MAX_PURCHASE_LINES = 100;
const MAX_REASON = 200;
const MAX_REFERENCE = 60;
const MAX_SUPPLIER = 80;

/** Cantidad en milésimas que admite el cero ("0", "0.0"): un conteo de 0 es válido. null si no cuadra. */
export function parseQtyOrZero(v: unknown): number | null {
  if (typeof v !== "string") return null;
  if (/^0(?:[.,]0{1,3})?$/.test(v.trim())) return 0;
  return parseQty(v);
}

/** Tope de una cantidad de existencias en milésimas (el de `parseQty`: 999 999 999.999 unidades). */
export const MAX_STOCK_MILLI = 999_999_999_999;

/** Texto opcional: vacío o ausente = null; no-texto o largo/con control = undefined (inválido). */
function optText(v: unknown, max: number): string | null | undefined {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  if (t === "") return null;
  return t.length <= max && !/\p{Cc}/u.test(t) ? t : undefined;
}

export type CleanPurchase = {
  supplier: string | null;
  reference: string | null;
  lines: { itemId: string; purchaseQty: string; totalCostCents: number }[];
  requestId: string;
};

export function parsePurchaseInput(v: unknown): CleanPurchase | null {
  if (!isPlain(v)) return null;
  const requestId = uuidOf(v.requestId);
  const supplier = optText(v.supplier, MAX_SUPPLIER);
  const reference = optText(v.reference, MAX_REFERENCE);
  if (requestId === null || supplier === undefined || reference === undefined) return null;
  if (!Array.isArray(v.lines) || v.lines.length < 1 || v.lines.length > MAX_PURCHASE_LINES) return null;
  const seen = new Set<string>();
  const lines: CleanPurchase["lines"] = [];
  for (const raw of v.lines) {
    if (!isPlain(raw)) return null;
    const itemId = uuidOf(raw.itemId);
    if (itemId === null || seen.has(itemId)) return null;
    if (typeof raw.purchaseQty !== "string" || parseQty(raw.purchaseQty) === null) return null;
    if (!intIn(raw.totalCostCents, 1, Number.MAX_SAFE_INTEGER)) return null;
    seen.add(itemId);
    lines.push({ itemId, purchaseQty: raw.purchaseQty.trim(), totalCostCents: raw.totalCostCents });
  }
  return { supplier, reference, lines, requestId };
}

export type CleanWaste = { itemId: string; qty: string; reason: WasteReason; note: string | null; requestId: string };

export function parseWasteInput(v: unknown): CleanWaste | null {
  if (!isPlain(v)) return null;
  const itemId = uuidOf(v.itemId);
  const requestId = uuidOf(v.requestId);
  const note = optText(v.note, MAX_NOTE);
  if (itemId === null || requestId === null || note === undefined) return null;
  if (typeof v.qty !== "string" || parseQty(v.qty) === null) return null;
  if (!WASTE_REASONS.includes(v.reason as WasteReason)) return null;
  return { itemId, qty: v.qty.trim(), reason: v.reason as WasteReason, note, requestId };
}

export type CleanCount = { lines: { itemId: string; countedQty: string }[]; requestId: string };

export function parseCountInput(v: unknown): CleanCount | null {
  if (!isPlain(v)) return null;
  const requestId = uuidOf(v.requestId);
  if (requestId === null) return null;
  if (!Array.isArray(v.lines) || v.lines.length < 1 || v.lines.length > MAX_PURCHASE_LINES * 10) return null;
  const seen = new Set<string>();
  const lines: CleanCount["lines"] = [];
  for (const raw of v.lines) {
    if (!isPlain(raw)) return null;
    const itemId = uuidOf(raw.itemId);
    if (itemId === null || seen.has(itemId) || parseQtyOrZero(raw.countedQty) === null) return null;
    seen.add(itemId);
    lines.push({ itemId, countedQty: (raw.countedQty as string).trim() });
  }
  return { lines, requestId };
}

export type CleanLevels = { itemId: string; minQty: string | null; parQty: string | null };

export function parseLevelsInput(v: unknown): CleanLevels | null {
  if (!isPlain(v)) return null;
  const itemId = uuidOf(v.itemId);
  if (itemId === null) return null;
  const level = (x: unknown): string | null | undefined => {
    if (x === undefined || x === null) return null;
    return parseQtyOrZero(x) === null ? undefined : (x as string).trim();
  };
  const minQty = level(v.minQty);
  const parQty = level(v.parQty);
  if (minQty === undefined || parQty === undefined) return null;
  const minMilli = minQty === null ? null : parseQtyOrZero(minQty);
  const parMilli = parQty === null ? null : parseQtyOrZero(parQty);
  if (minMilli !== null && parMilli !== null && parMilli < minMilli) return null; // el par no baja del mínimo
  return { itemId, minQty, parQty };
}

export type CleanReverse = { orderItemId: string; reason: string; requestId: string };

export function parseReverseInput(v: unknown): CleanReverse | null {
  if (!isPlain(v)) return null;
  const orderItemId = uuidOf(v.orderItemId);
  const requestId = uuidOf(v.requestId);
  const reason = shortText(v.reason, MAX_REASON);
  if (orderItemId === null || requestId === null || reason === null) return null;
  return { orderItemId, reason, requestId };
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
