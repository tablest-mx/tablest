// Lógica pura de la pantalla de recetas (sin imports de servidor): rol de cada grupo, captura por
// olla, borradores de líneas, ayudante guisado → extra, porcentajes y reporte de huecos.
// Convenciones (spec §4.7): cantidades en milésimas de la unidad base, factores en bps.

import { MAX_QTY_MILLI } from "./validate";
import { formatQty, parseQty } from "./units";
import type {
  AppliesTo,
  BaseUnit,
  ConsumptionLineInput,
  CostingData,
  PortionInput,
  PortionRow,
  RecipeInput,
  RecipeLineInput,
} from "./types";

export type GroupRole = "guisado" | "extra" | "complemento";

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * La base no distingue "Guisado", "Guisado extra" y "Complementos"; se decide aquí:
 * 1. El nombre manda: "guisado" + "extra" ⇒ extra; solo "guisado" ⇒ guisado; "extra" a secas con
 *    secciones ⇒ extra (sin secciones es un grupo de complementos, p. ej. "Extras").
 * 2. Sin pista en el nombre, un grupo con secciones es guisado, salvo que sea opcional y de varias
 *    elecciones (min 0, max > 1), que se toma como extra. Lo demás son complementos.
 * Solo guisado y extra llevan factor de porción.
 */
export function groupRole(group: { name: string; minSelect: number; maxSelect: number }, hasSections: boolean): GroupRole {
  const n = plain(group.name);
  const guisado = n.includes("guisad");
  const extra = n.includes("extra");
  if (guisado && extra) return "extra";
  if (extra && hasSections) return "extra";
  if (guisado) return "guisado";
  if (hasSections) return group.minSelect === 0 && group.maxSelect > 1 ? "extra" : "guisado";
  return "complemento";
}

export const hasPortionFactor = (role: GroupRole) => role !== "complemento";

/** El ayudante "copiar de guisado a extra" deja el extra en la mitad. */
export const EXTRA_COPY_BPS = 5000;

const POT_PORTIONS = /^\d{1,5}$/;

/**
 * Captura por olla: `potText` son kg (g), litros (ml) o piezas (pza) de crudo que rinden
 * `portionsText` porciones. Devuelve la cantidad por porción en milésimas de la unidad base
 * (2 kg ÷ 25 = 80 g = 80000), con un solo redondeo (mitades hacia arriba), o null si algo es ≤ 0,
 * inválido o la porción sale en cero o mayor al tope.
 */
export function potToPortionMilli(potText: string, portionsText: string, unit: BaseUnit): number | null {
  const potMilli = parseQty(potText);
  if (potMilli === null || !POT_PORTIONS.test(portionsText.trim())) return null;
  const portions = Number(portionsText.trim());
  if (portions < 1) return null;
  const num = potMilli * (unit === "pza" ? 1 : 1000); // ≤ ~1e15: seguro
  const milli = Math.floor((num * 2 + portions) / (2 * portions));
  return milli >= 1 && milli <= MAX_QTY_MILLI ? milli : null;
}

export type LineDraft = {
  /** Llave estable de la fila en pantalla. */
  key: string;
  itemId: string;
  qtyText: string;
  appliesTo: AppliesTo;
  /** Captura por olla; null = cantidad directa. */
  pot: { potText: string; portionsText: string } | null;
};

/** Cantidad de una fila en milésimas, o null si no es válida. */
export function draftQty(d: LineDraft, unit: BaseUnit): number | null {
  const milli = d.pot ? potToPortionMilli(d.pot.potText, d.pot.portionsText, unit) : parseQty(d.qtyText);
  return milli !== null && milli >= 1 && milli <= MAX_QTY_MILLI ? milli : null;
}

const isBlank = (d: LineDraft) =>
  d.itemId === "" && (d.pot ? d.pot.potText.trim() === "" && d.pot.portionsText.trim() === "" : d.qtyText.trim() === "");

/**
 * Borradores → líneas para guardar. Las filas totalmente vacías se omiten; una fila con insumo y
 * sin cantidad válida (>0), sin insumo, o repetida (mismo insumo y `appliesTo`) es inválida y se
 * devuelve su llave.
 */
export function draftToLines(
  drafts: LineDraft[],
  units: ReadonlyMap<string, BaseUnit>,
): { ok: true; lines: RecipeLineInput[] } | { ok: false; invalid: string[] } {
  const invalid = new Set<string>();
  const lines: RecipeLineInput[] = [];
  const keysBySig = new Map<string, string[]>();
  for (const d of drafts) {
    if (isBlank(d)) continue;
    const unit = units.get(d.itemId);
    const qty = unit ? draftQty(d, unit) : null;
    if (qty === null) {
      invalid.add(d.key);
      continue;
    }
    const sig = `${d.itemId}|${d.appliesTo}`;
    keysBySig.set(sig, [...(keysBySig.get(sig) ?? []), d.key]);
    lines.push({ itemId: d.itemId, qtyMilli: qty, appliesTo: d.appliesTo });
  }
  for (const keys of keysBySig.values()) if (keys.length > 1) keys.forEach((k) => invalid.add(k));
  if (invalid.size > 0) return { ok: false, invalid: drafts.filter((d) => invalid.has(d.key)).map((d) => d.key) };
  return { ok: true, lines };
}

/** Copia con las cantidades multiplicadas por `bps` (half-up, mínimo 1). No toca la lista original. */
export function scaleLines(lines: readonly ConsumptionLineInput[], bps: number): ConsumptionLineInput[] {
  return lines.map((l) => ({
    itemId: l.itemId,
    qtyMilli: Math.max(1, Math.floor((l.qtyMilli * bps * 2 + 10000) / 20000)),
  }));
}

const PERCENT = /^(\d{1,4})(?:[.,](\d{1,2}))?$/;

/** "150" → 15000 bps. Acepta 10 % a 1000 % (el rango que acepta la base); null si no cuadra. */
export function parsePercentBps(text: string): number | null {
  const m = PERCENT.exec(text.trim());
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bps >= 1000 && bps <= 100000 ? bps : null;
}

/** 15000 → "150", 7550 → "75.5". */
export const percentText = (bps: number): string => String(bps / 100);

export type RecipeGapsData = {
  products: { id: string; name: string }[];
  options: { id: string; name: string; groupId: string; groupName: string; role: GroupRole }[];
};

type GapInput = Pick<CostingData, "products" | "groups" | "sections" | "modifiers" | "productGroups" | "recipes">;

/** Rol de cada grupo del menú (por id). */
export function groupRoles(data: Pick<GapInput, "groups" | "sections">): Map<string, GroupRole> {
  const withSections = new Set(data.sections.map((s) => s.groupId));
  return new Map(data.groups.map((g) => [g.id, groupRole(g, withSections.has(g.id))]));
}

/**
 * Huecos: productos activos sin ninguna línea de receta y opciones activas (de grupos activos que
 * algún producto activo usa) sin consumo. Esas ventas no descuentan nada hasta que se capturen.
 */
export function buildGaps(data: GapInput): RecipeGapsData {
  const roles = groupRoles(data);
  const withRecipe = new Set(data.recipes.lines.map((l) => l.productId));
  const withConsumption = new Set(data.recipes.consumption.map((c) => c.modifierId));
  const activeProducts = new Set(data.products.filter((p) => p.active).map((p) => p.id));
  const used = new Set(data.productGroups.filter((l) => activeProducts.has(l.productId)).map((l) => l.groupId));
  const groups = new Map(data.groups.filter((g) => g.active && used.has(g.id)).map((g) => [g.id, g]));
  const products = data.products.filter((p) => p.active && !withRecipe.has(p.id)).map((p) => ({ id: p.id, name: p.name }));
  const options = data.modifiers
    .filter((m) => m.active && groups.has(m.groupId) && !withConsumption.has(m.id))
    .map((m) => ({
      id: m.id,
      name: m.name,
      groupId: m.groupId,
      groupName: groups.get(m.groupId)!.name,
      role: roles.get(m.groupId) ?? "complemento",
    }));
  return { products, options };
}

/** Líneas guardadas → borradores (cantidades en g/ml/pza normales: 400 → "0.4"). */
export function linesToDrafts(lines: readonly { itemId: string; qtyMilli: number; appliesTo?: AppliesTo }[]): LineDraft[] {
  return lines.map((l) => ({
    key: `${l.itemId}|${l.appliesTo ?? "all"}`,
    itemId: l.itemId,
    qtyText: formatQty(l.qtyMilli),
    appliesTo: l.appliesTo ?? "all",
    pot: null,
  }));
}

type Units = ReadonlyMap<string, BaseUnit>;
type Built<T> = { ok: true; input: T } | { ok: false; invalidLines: string[]; invalidPortions: string[] };

/** Consumo de una opción: un solo renglón por insumo (la base no distingue mesa/llevar aquí). */
function consumptionLines(
  drafts: LineDraft[],
  units: Units,
): { ok: true; lines: ConsumptionLineInput[] } | { ok: false; invalid: string[] } {
  const r = draftToLines(drafts, units);
  if (!r.ok) return r;
  const count = new Map<string, number>();
  for (const l of r.lines) count.set(l.itemId, (count.get(l.itemId) ?? 0) + 1);
  const dup = drafts.filter((d) => !isBlank(d) && (count.get(d.itemId) ?? 0) > 1).map((d) => d.key);
  if (dup.length > 0) return { ok: false, invalid: dup };
  return { ok: true, lines: r.lines.map(({ itemId, qtyMilli }) => ({ itemId, qtyMilli })) };
}

export function buildOptionSave(modifierId: string, drafts: LineDraft[], units: Units): Built<Extract<RecipeInput, { scope: "option" }>> {
  const r = consumptionLines(drafts, units);
  return r.ok ? { ok: true, input: { scope: "option", modifierId, lines: r.lines } } : { ok: false, invalidLines: r.invalid, invalidPortions: [] };
}

export function buildOverrideSave(
  productId: string,
  modifierId: string,
  drafts: LineDraft[],
  units: Units,
): Built<Extract<RecipeInput, { scope: "override" }>> {
  const r = consumptionLines(drafts, units);
  return r.ok
    ? { ok: true, input: { scope: "override", productId, modifierId, lines: r.lines } }
    : { ok: false, invalidLines: r.invalid, invalidPortions: [] };
}

/**
 * Receta de un producto: líneas base + factores de porción. `portionTexts` son los grupos que la
 * pantalla edita (en %); el 100 % no se guarda (es el valor por omisión). `keep` son los factores
 * ya guardados de grupos que la pantalla no muestra: se conservan tal cual.
 */
export function buildProductSave(args: {
  productId: string;
  drafts: LineDraft[];
  units: Units;
  portionTexts: { groupId: string; text: string }[];
  keep: readonly PortionRow[];
}): Built<Extract<RecipeInput, { scope: "product" }>> {
  const lines = draftToLines(args.drafts, args.units);
  const portions: PortionInput[] = args.keep.map((p) => ({ groupId: p.groupId, factorBps: p.factorBps }));
  const invalidPortions: string[] = [];
  for (const p of args.portionTexts) {
    const text = p.text.trim();
    const bps = text === "" ? 10000 : parsePercentBps(text);
    if (bps === null) invalidPortions.push(p.groupId);
    else if (bps !== 10000) portions.push({ groupId: p.groupId, factorBps: bps });
  }
  if (!lines.ok || invalidPortions.length > 0) {
    return { ok: false, invalidLines: lines.ok ? [] : lines.invalid, invalidPortions };
  }
  return { ok: true, input: { scope: "product", productId: args.productId, lines: lines.lines, portions } };
}
