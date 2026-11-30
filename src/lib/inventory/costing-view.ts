// Vista de costos y márgenes: arma, a partir de `CostingData`, una fila por platillo (producto ×
// guisado, con el precio de su sección), por guisado extra y por complemento, con costo exacto,
// margen y semáforo; y resume por (producto, sección) el guisado más caro y el promedio ponderado
// para sugerir precio. Puro y sin imports de servidor.
//
// Reglas (spec §4.4 y §4.7):
//  - El precio de un platillo con guisado sale de `section_prices` por (producto, grupo, sección);
//    el precio base (0 en esos platillos) NUNCA se usa. Sin precio ⇒ `priceCents: 0`, sin margen.
//  - El factor de porción por (producto, grupo) escala el guisado o el extra; los complementos y la
//    receta base no se escalan. Un reemplazo (producto × opción) sustituye el consumo de la opción
//    y no lleva factor (se suma como parte fija).
//  - Un insumo sin costo utilizable o una receta/opción sin consumo dejan la fila "incompleta":
//    sin costo, sin margen y sin semáforo (nunca un costo falso).
//  - Solo cuentan las líneas de receta `applies_to = 'all'`; las de "para llevar" o "comer aquí"
//    (desechables) no entran al costo de v1.
//  - No incluye promociones (3x2…): el margen es el de precio de lista.

import { comboCostCc, type ItemCost, type RecipeLine } from "./cost";
import { marginOf, netOfPriceCents, suggestPriceCents, trafficLight, type Light } from "./margin";
import type { CostingData, CostingGroup, CostingSection } from "./types";

export type GroupKind = "guisado" | "extra" | "complement" | "other";
export type RowKind = "dish" | "extra" | "complement";

export type CostRow = {
  productId: string;
  productName: string;
  kind: RowKind;
  sectionId: string | null;
  sectionName: string | null;
  /** Id de la opción (guisado, extra o complemento); null en productos sin opciones. */
  guisadoId: string | null;
  guisadoName: string | null;
  /** Precio con IVA incluido; 0 si no hay precio (no hay margen). */
  priceCents: number;
  /** Costo exacto en cc; null si la fila está incompleta. */
  costCc: number | null;
  incomplete: boolean;
  /** Insumos sin costo utilizable. */
  missingItemIds: string[];
  /** Falta receta del producto o consumo de la opción. */
  noRecipe: boolean;
  marginCents: number | null;
  costPctBps: number | null;
  light: Light;
  taxBps: number;
  /** Meta que se aplicó (la del producto o la general); null = sin meta. */
  targetBps: number | null;
  /** Todos los insumos que intervienen en la fila (para "platillos afectados"). */
  itemIds: string[];
};

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

/**
 * La base no distingue "Guisado", "Guisado extra" y "Complementos": se decide aquí. Primero por
 * nombre ("complement…" gana aunque diga "extra"; "guisado" + "extra" es extra; "guisado" es
 * guisado) y, sin pista, por estructura: con secciones y selección máxima 1 es guisado, con
 * secciones y más de 1 es extra, sin secciones es complemento.
 */
export function classifyGroup(group: CostingGroup, sections: readonly CostingSection[]): GroupKind {
  const name = norm(group.name);
  if (name.includes("complement")) return "complement";
  if (name.includes("guisado")) return name.includes("extra") ? "extra" : "guisado";
  const hasSections = sections.some((s) => s.groupId === group.id);
  if (hasSections) return group.maxSelect > 1 ? "extra" : "guisado";
  return "complement";
}

const BPS_ONE = 10000;

type Eval = { costCc: number | null; missing: string[]; noRecipe: boolean; itemIds: string[] };

export function buildCostRows(data: CostingData): CostRow[] {
  const costs = new Map<string, ItemCost>(data.items.map((i) => [i.id, { lastCostCc: i.lastCostCc, yieldBps: i.yieldBps }]));
  const kindOf = new Map<string, GroupKind>(data.groups.map((g) => [g.id, classifyGroup(g, data.sections)]));
  const sectionById = new Map(data.sections.map((s) => [s.id, s]));
  const prices = new Map(data.sectionPrices.map((p) => [`${p.productId}|${p.groupId}|${p.sectionId}`, p.priceCents]));
  const portions = new Map(data.recipes.portions.map((p) => [`${p.productId}|${p.groupId}`, p.factorBps]));
  const overrides = new Map<string, RecipeLine[]>();
  for (const o of data.recipes.overrides) {
    const k = `${o.productId}|${o.modifierId}`;
    (overrides.get(k) ?? overrides.set(k, []).get(k)!).push({ itemId: o.itemId, qtyMilli: o.qtyMilli });
  }
  const consumption = new Map<string, RecipeLine[]>();
  for (const c of data.recipes.consumption) {
    (consumption.get(c.modifierId) ?? consumption.set(c.modifierId, []).get(c.modifierId)!).push({ itemId: c.itemId, qtyMilli: c.qtyMilli });
  }
  const baseByProduct = new Map<string, RecipeLine[]>();
  for (const l of data.recipes.lines) {
    if (l.appliesTo !== "all") continue;
    (baseByProduct.get(l.productId) ?? baseByProduct.set(l.productId, []).get(l.productId)!).push({ itemId: l.itemId, qtyMilli: l.qtyMilli });
  }
  const targets = new Map(data.productTargets.map((t) => [t.productId, t.targetCostBps]));
  const groupsById = new Map(data.groups.map((g) => [g.id, g]));
  const activeMods = (groupId: string) =>
    data.modifiers
      .filter((m) => m.groupId === groupId && m.active)
      .sort((a, b) => {
        const sa = a.sectionId ? (sectionById.get(a.sectionId)?.sortOrder ?? 0) : 0;
        const sb = b.sectionId ? (sectionById.get(b.sectionId)?.sortOrder ?? 0) : 0;
        return sa - sb || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);
      });

  const evaluate = (
    base: RecipeLine[],
    parts: { guisado?: RecipeLine[]; extra?: RecipeLine[]; complemento?: RecipeLine[]; guisadoBps?: number; extraBps?: number },
    needs: { base: boolean; option: boolean },
  ): Eval => {
    const guisado = parts.guisado ?? [];
    const extras = parts.extra ? [parts.extra] : [];
    const complementos = parts.complemento ? [parts.complemento] : [];
    const all = [...base, ...guisado, ...extras.flat(), ...complementos.flat()];
    const r = comboCostCc(
      { base, guisado, extras, complementos, portion: { guisadoBps: parts.guisadoBps ?? BPS_ONE, extraBps: parts.extraBps ?? BPS_ONE } },
      costs,
    );
    const noRecipe = needs.base || needs.option;
    const incomplete = noRecipe || r.missing.length > 0;
    return { costCc: incomplete ? null : r.totalCc, missing: r.missing, noRecipe, itemIds: [...new Set(all.map((l) => l.itemId))] };
  };

  const rows: CostRow[] = [];
  const products = data.products.filter((p) => p.active).sort((a, b) => a.name.localeCompare(b.name));

  for (const p of products) {
    const baseLines = baseByProduct.get(p.id) ?? [];
    const target = targets.get(p.id) ?? data.settings.targetCostBps;
    const finish = (
      kind: RowKind,
      section: CostingSection | null,
      option: { id: string; name: string } | null,
      priceCents: number,
      ev: Eval,
    ): CostRow => {
      let marginCents: number | null = null;
      let costPctBps: number | null = null;
      let light: Light = "none";
      if (ev.costCc !== null && priceCents > 0 && netOfPriceCents(priceCents, p.taxBps) >= 1) {
        const m = marginOf(priceCents, p.taxBps, ev.costCc);
        marginCents = m.marginCents;
        costPctBps = m.costPctBps;
        light = trafficLight(m.costPctBps, target);
      }
      return {
        productId: p.id,
        productName: p.name,
        kind,
        sectionId: section?.id ?? null,
        sectionName: section?.name ?? null,
        guisadoId: option?.id ?? null,
        guisadoName: option?.name ?? null,
        priceCents,
        costCc: ev.costCc,
        incomplete: ev.costCc === null,
        missingItemIds: ev.missing,
        noRecipe: ev.noRecipe,
        marginCents,
        costPctBps,
        light,
        taxBps: p.taxBps,
        targetBps: target,
        itemIds: ev.itemIds,
      };
    };

    const links = data.productGroups
      .filter((l) => l.productId === p.id)
      .map((l) => groupsById.get(l.groupId))
      .filter((g): g is CostingGroup => !!g && g.active);
    const guisadoGroup = links.find((g) => kindOf.get(g.id) === "guisado");

    // Platillos: producto × guisado, o una sola fila si no hay guisados que elegir.
    const guisados = guisadoGroup ? activeMods(guisadoGroup.id) : [];
    if (guisadoGroup && guisados.length > 0) {
      const factor = portions.get(`${p.id}|${guisadoGroup.id}`) ?? BPS_ONE;
      for (const m of guisados) {
        const section = m.sectionId ? (sectionById.get(m.sectionId) ?? null) : null;
        const price = section ? (prices.get(`${p.id}|${guisadoGroup.id}|${section.id}`) ?? 0) : 0;
        const ov = overrides.get(`${p.id}|${m.id}`);
        const own = consumption.get(m.id) ?? [];
        const ev = evaluate(
          ov ? [...baseLines, ...ov] : baseLines,
          { guisado: ov ? [] : own, guisadoBps: factor },
          { base: baseLines.length === 0, option: !ov && own.length === 0 },
        );
        rows.push(finish("dish", section, m, price, ev));
      }
    } else {
      const ev = evaluate(baseLines, {}, { base: baseLines.length === 0, option: false });
      rows.push(finish("dish", null, null, p.basePriceCents > 0 ? p.basePriceCents : 0, ev));
    }

    // Extras y complementos: filas aparte con su costo y su precio.
    for (const g of links) {
      const kind = kindOf.get(g.id);
      if (kind !== "extra" && kind !== "complement") continue;
      const factor = portions.get(`${p.id}|${g.id}`) ?? BPS_ONE;
      for (const m of activeMods(g.id)) {
        const section = m.sectionId ? (sectionById.get(m.sectionId) ?? null) : null;
        const price = section ? (prices.get(`${p.id}|${g.id}|${section.id}`) ?? 0) : m.priceCents;
        const ov = overrides.get(`${p.id}|${m.id}`);
        const own = consumption.get(m.id) ?? [];
        const lines = ov ?? own;
        const scaled = kind === "extra" && !ov;
        const ev = evaluate(
          ov ?? [],
          kind === "extra"
            ? { extra: scaled ? own : undefined, extraBps: factor }
            : { complemento: ov ? undefined : own },
          { base: false, option: lines.length === 0 },
        );
        rows.push(finish(kind === "extra" ? "extra" : "complement", section, m, Math.max(price, 0), ev));
      }
    }
  }
  return rows;
}

/** Costo en cc → centavos para mostrar (mitades hacia arriba). */
export const ccToCents = (cc: number): number => Math.floor((cc + 50) / 100);

/** "30" o "32,5" (% sobre el precio sin IVA) → bps 1..10000; null si no es un porcentaje válido. */
export function parsePercentToBps(text: string): number | null {
  const m = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
  return bps >= 1 && bps <= 10000 ? bps : null;
}

/** bps → "30" / "32.5" (sin el signo %), para llenar un campo. */
export function bpsToPercentText(bps: number): string {
  return String(bps / 100);
}

/** bps → "10.53 %" para mostrar. */
export function formatPct(bps: number, locale: "es" | "en"): string {
  const n = new Intl.NumberFormat(locale === "es" ? "es-MX" : "en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(bps / 100);
  return `${n} %`;
}

/** Filas (platillos, extras, complementos) que llevan un insumo: "platillos afectados" al subir su precio. */
export function rowsUsingItem(rows: readonly CostRow[], itemId: string): CostRow[] {
  return rows.filter((r) => r.itemIds.includes(itemId));
}

export type SectionSuggestion = {
  /** `${productId}:${sectionId}` */
  sectionKey: string;
  productId: string;
  productName: string;
  sectionId: string;
  sectionName: string | null;
  priceCents: number;
  /** Costo del guisado más caro (cc) y su nombre. */
  worstCostCc: number;
  worstGuisadoName: string | null;
  /** Costo promedio ponderado por ventas de 30 días (o promedio simple si no hay ventas). */
  weightedCostCc: number;
  usesSimpleAverage: boolean;
  /** Guisados con costo completo que ya no caben en la meta con el precio de hoy. */
  notFitting: string[];
  /** Guisados de la sección sin costo completo (no entran al cálculo). */
  incompleteCount: number;
  /** Precio sugerido (centavos con IVA, al peso hacia arriba) para cubrir al más caro; null sin meta. */
  suggestedPriceCents: number | null;
  /** Precio sugerido para el costo ponderado; null sin meta. */
  suggestedWeightedCents: number | null;
};

/**
 * Por (producto, sección): guisado más caro y promedio ponderado por ventas de 30 días (`sales30d`
 * por id de guisado; sin ventas en la sección ⇒ promedio simple), con precio sugerido para la meta.
 * Solo mira platillos con guisado y sección; nunca cambia precios.
 */
export function worstAndWeighted(rows: readonly CostRow[], sales30d: ReadonlyMap<string, number>): SectionSuggestion[] {
  const groups = new Map<string, CostRow[]>();
  for (const r of rows) {
    if (r.kind !== "dish" || r.sectionId === null || r.guisadoId === null) continue;
    const k = `${r.productId}:${r.sectionId}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
  }
  const out: SectionSuggestion[] = [];
  for (const [sectionKey, list] of groups) {
    const done = list.filter((r) => r.costCc !== null);
    if (done.length === 0) continue;
    const worst = done.reduce((a, b) => (b.costCc! > a.costCc! ? b : a));
    const weights = done.map((r) => Math.max(0, Math.floor(sales30d.get(r.guisadoId!) ?? 0)));
    const totalW = weights.reduce((a, b) => a + b, 0);
    const simple = totalW === 0;
    const w = simple ? done.map(() => 1) : weights;
    const den = BigInt(simple ? done.length : totalW);
    const num = done.reduce((acc, r, i) => acc + BigInt(r.costCc!) * BigInt(w[i]), BigInt(0));
    const weightedCostCc = Number((num * BigInt(2) + den) / (den * BigInt(2))); // mitades hacia arriba
    const first = list[0];
    const target = first.targetBps;
    const suggest = (cc: number) => (target !== null && cc >= 1 ? suggestPriceCents(cc, first.taxBps, target) : null);
    out.push({
      sectionKey,
      productId: first.productId,
      productName: first.productName,
      sectionId: first.sectionId!,
      sectionName: first.sectionName,
      priceCents: first.priceCents,
      worstCostCc: worst.costCc!,
      worstGuisadoName: worst.guisadoName,
      weightedCostCc,
      usesSimpleAverage: simple,
      notFitting: done.filter((r) => r.light === "amber" || r.light === "red").map((r) => r.guisadoName ?? ""),
      incompleteCount: list.length - done.length,
      suggestedPriceCents: suggest(worst.costCc!),
      suggestedWeightedCents: suggest(weightedCostCc),
    });
  }
  return out;
}
