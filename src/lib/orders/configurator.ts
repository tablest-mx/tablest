// Ayudantes puros del configurador de la cuenta (sin React ni servidor). Solo sirven para
// ayudar a quien captura y mostrar importes: el servidor (`add_item`) valida y calcula todo
// de nuevo con el catálogo vigente.
import { MissingSectionPriceError, type OptionRef } from "@/lib/catalog/pricing";
import { previewLine } from "./preview";
import type { MenuGroup, MenuProduct } from "./service";

type GroupRules = Pick<MenuGroup, "id" | "min_select" | "max_select"> & {
  modifiers: readonly { id: string }[];
};

export type SelectionErrors = Record<string, "min" | "max">;

/** Cuántas opciones de cada grupo hay elegidas: `min` si faltan, `max` si sobran. */
export function validateSelection(
  groups: readonly GroupRules[],
  selectedIds: Iterable<string>,
): { ok: boolean; errors: SelectionErrors } {
  const selected = new Set(selectedIds);
  const errors: SelectionErrors = {};
  for (const g of groups) {
    const count = g.modifiers.reduce((n, m) => (selected.has(m.id) ? n + 1 : n), 0);
    if (count < g.min_select) errors[g.id] = "min";
    else if (count > g.max_select) errors[g.id] = "max";
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

/**
 * Selección tras tocar una opción. Grupo de máximo 1: elegir otra reemplaza a la anterior y
 * volver a tocar la elegida la quita solo si el grupo es opcional. Grupo múltiple: agrega y
 * quita, sin pasar del máximo. Un id ajeno al grupo no cambia nada.
 */
export function toggleOption(
  group: GroupRules,
  selected: readonly string[],
  optionId: string,
): string[] {
  if (!group.modifiers.some((m) => m.id === optionId)) return [...selected];
  const own = new Set(group.modifiers.map((m) => m.id));
  const inGroup = selected.filter((id) => own.has(id));
  if (selected.includes(optionId)) {
    if (group.max_select === 1 && group.min_select >= 1) return [...selected];
    return selected.filter((id) => id !== optionId);
  }
  if (group.max_select === 1) return [...selected.filter((id) => !own.has(id)), optionId];
  if (inGroup.length >= group.max_select) return [...selected];
  return [...selected, optionId];
}

export type SelectionHint = {
  key: "exact" | "between" | "optional" | "optionalUpTo";
  values: Record<string, number>;
};

/**
 * Qué pide un grupo, como llave de `caja.account.hint.*` y sus valores (el texto vive en
 * es.json/en.json; la pantalla lo traduce con `t(hint.key, hint.values)`).
 */
export function groupSelectionHint(group: Pick<MenuGroup, "min_select" | "max_select">): SelectionHint {
  if (group.min_select === 0) {
    return group.max_select <= 1
      ? { key: "optional", values: {} }
      : { key: "optionalUpTo", values: { max: group.max_select } };
  }
  return group.min_select === group.max_select
    ? { key: "exact", values: { count: group.min_select } }
    : { key: "between", values: { min: group.min_select, max: group.max_select } };
}

/** Opciones con sección pero sin precio de esa sección para este producto: no se pueden elegir. */
export function disabledOptionIds(product: Pick<MenuProduct, "groups" | "section_prices">): Set<string> {
  const out = new Set<string>();
  for (const g of product.groups) {
    for (const m of g.modifiers) {
      if (m.section_id !== null && !Object.hasOwn(product.section_prices, m.section_id)) out.add(m.id);
    }
  }
  return out;
}

/**
 * Grupos obligatorios que no se pueden cumplir: piden más opciones de las que hay disponibles
 * (sin opciones activas, o todas sin precio de sección). El producto no se puede agregar.
 */
export function blockedGroupIds(product: Pick<MenuProduct, "groups" | "section_prices">): Set<string> {
  const disabled = disabledOptionIds(product);
  const out = new Set<string>();
  for (const g of product.groups) {
    const available = g.modifiers.filter((m) => !disabled.has(m.id)).length;
    if (g.min_select > available) out.add(g.id);
  }
  return out;
}

/** Las opciones elegidas como `OptionRef` para `previewLine`, en el orden de los grupos. */
export function selectedOptionRefs(
  product: Pick<MenuProduct, "groups">,
  selectedIds: Iterable<string>,
): OptionRef[] {
  const selected = new Set(selectedIds);
  const refs: OptionRef[] = [];
  for (const g of product.groups) {
    for (const m of g.modifiers) {
      if (selected.has(m.id)) refs.push({ sectionId: m.section_id, priceCents: m.price_cents });
    }
  }
  return refs;
}

type TotalsLine = { status: string; qty: number; line_total_cents: number; tax_cents: number };

/** Suma de las líneas activas. SOLO para mostrar: el total de la cuenta lo guarda la base. */
export function orderTotals(lines: readonly TotalsLine[]): {
  totalCents: number;
  taxCents: number;
  subtotalCents: number;
  itemCount: number;
} {
  let totalCents = 0;
  let taxCents = 0;
  let itemCount = 0;
  for (const l of lines) {
    if (l.status !== "active") continue;
    totalCents += l.line_total_cents;
    taxCents += l.tax_cents;
    itemCount += l.qty;
  }
  return { totalCents, taxCents, subtotalCents: totalCents - taxCents, itemCount };
}

/**
 * Precio "desde" de un producto cuyo precio base es 0 y cobra por sección: el mínimo de sus
 * precios por sección. Un producto con precio base propio (o sin precios por sección) no lo
 * necesita: devuelve null y se muestra su precio base.
 */
export function fromPriceCents(
  product: Pick<MenuProduct, "base_price_cents" | "section_prices"> & {
    groups?: readonly Pick<MenuGroup, "min_select" | "sections">[];
  },
): number | null {
  if (product.base_price_cents !== 0) return null;
  const prices = Object.values(product.section_prices);
  if (prices.length === 0) return null;
  // Con los grupos a la vista, el "desde" es lo que cuesta lo obligatorio: de cada grupo con
  // mínimo >= 1, su sección más barata por las opciones mínimas; los extras opcionales no cuentan.
  let required = 0;
  let found = false;
  for (const g of product.groups ?? []) {
    if (g.min_select < 1) continue;
    const own = g.sections
      .filter((s) => Object.hasOwn(product.section_prices, s.id))
      .map((s) => product.section_prices[s.id]);
    if (own.length === 0) continue;
    required += Math.min(...own) * g.min_select;
    found = true;
  }
  return found ? required : Math.min(...prices);
}

/**
 * Nombre del grupo de cada opción del menú vigente (modifier_id -> nombre del grupo). Solo para
 * mostrar: la línea guarda el nombre de la opción y de su sección, no el del grupo; una opción
 * que ya no está en el menú (desactivada) no aparece y se muestra sin grupo.
 */
export function modifierGroupNames(
  products: readonly Pick<MenuProduct, "groups">[],
): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of products) {
    for (const g of p.groups) {
      for (const m of g.modifiers) if (!out.has(m.id)) out.set(m.id, g.name);
    }
  }
  return out;
}

/** Nombre accesible del botón de una opción: "Espinacas, +$25.00" (o "Espinacas, no disponible"). */
export function optionAriaLabel(name: string, price: string | null, unavailable: string | null): string {
  return [name, unavailable ?? price].filter(Boolean).join(", ");
}

/**
 * Las opciones de una línea en un orden lógico para mostrarlas: primero los grupos obligatorios
 * (`min_select` >= 1: "Guisado"), luego los opcionales ("Guisado extra", "Complementos"), cada
 * grupo en el orden del catálogo del producto y dentro de él las opciones en su orden. La base
 * guarda las opciones de la línea sin posición (salen por id), así que el orden se rehace del
 * menú vigente. Una opción que el menú ya no ofrece va al final, en su orden original. No muta
 * la lista recibida.
 */
export function sortLineModifiers<T extends { modifier_id: string }>(
  modifiers: readonly T[],
  product: Pick<MenuProduct, "groups"> | null | undefined,
): T[] {
  const rank = new Map<string, number>();
  if (product) {
    const groups = product.groups.map((g, i) => ({ g, i }));
    groups.sort((a, b) => {
      const ra = a.g.min_select >= 1 ? 0 : 1;
      const rb = b.g.min_select >= 1 ? 0 : 1;
      return ra - rb || a.i - b.i;
    });
    let n = 0;
    for (const { g } of groups) for (const m of g.modifiers) if (!rank.has(m.id)) rank.set(m.id, n++);
  }
  return modifiers
    .map((m, i) => ({ m, i }))
    .sort((a, b) => {
      const ra = rank.get(a.m.modifier_id) ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b.m.modifier_id) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb || a.i - b.i;
    })
    .map(({ m }) => m);
}

/**
 * Las opciones elegidas que el producto sigue ofreciendo, en el orden elegido. El menú pudo
 * cambiar con el configurador abierto: un id que ya no está en `product.groups` no se manda
 * (la base lo rechazaría con `invalid` y el cajero no sabría por qué).
 */
export function presentSelection(
  product: Pick<MenuProduct, "groups">,
  selected: readonly string[],
): string[] {
  const offered = new Set(product.groups.flatMap((g) => g.modifiers.map((m) => m.id)));
  return selected.filter((id) => offered.has(id));
}

/**
 * Precio en vivo del configurador (solo vista previa; la base recalcula). null si una opción
 * elegida con sección no tiene precio para este producto (el menú cambió con el configurador
 * abierto): no se puede calcular, pero la pantalla no se rompe. Cualquier otro error sí sube.
 */
export function previewPriceCents(
  product: Pick<MenuProduct, "base_price_cents" | "section_prices" | "groups">,
  selected: readonly string[],
  qty: number,
): number | null {
  try {
    return previewLine(
      { baseCents: product.base_price_cents, sectionPrices: product.section_prices },
      selectedOptionRefs(product, selected),
      qty,
    );
  } catch (e) {
    if (e instanceof MissingSectionPriceError) return null;
    throw e;
  }
}
