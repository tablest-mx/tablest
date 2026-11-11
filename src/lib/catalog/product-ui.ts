import { parsePesosToCents } from "./money";

// Lógica pura de las pantallas de productos (sin imports de servidor: la usa el cliente).

export type GridSection = { id: string; group_id: string; name: string; sort_order: number };
export type GridPrice = { group_id?: string; section_id: string; price_cents: number };
/** Fila de la cuadrícula: `cents` es el precio guardado (null = sin precio); `text` lo que se escribe, en pesos. */
export type GridRow = { groupId: string; sectionId: string; name: string; cents: number | null; text: string };

/** Una fila por sección, en el orden de `sort_order`; sin precio guardado: `cents` null y texto vacío. */
export function buildPriceGrid(sections: GridSection[], prices: GridPrice[]): GridRow[] {
  const bySection = new Map(prices.map((p) => [p.section_id, p.price_cents]));
  return [...sections]
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
    .map((s) => {
      const cents = bySection.get(s.id) ?? null;
      return {
        groupId: s.group_id,
        sectionId: s.id,
        name: s.name,
        cents,
        text: cents === null ? "" : (cents / 100).toFixed(2),
      };
    });
}

export type GridPayload =
  | { ok: true; prices: { groupId: string; sectionId: string; priceCents: number }[] }
  | { ok: false; invalid: string[] };

/**
 * Celdas → payload de `setSectionPrices`. Una celda vacía significa "sin precio" y no se envía;
 * una celda con texto que no sea un monto válido en pesos rechaza todo (`invalid` = ids de sección).
 */
export function gridToPayload(rows: GridRow[]): GridPayload {
  const prices: { groupId: string; sectionId: string; priceCents: number }[] = [];
  const invalid: string[] = [];
  for (const r of rows) {
    if (r.text.trim() === "") continue;
    const cents = parsePesosToCents(r.text);
    if (cents === null) invalid.push(r.sectionId);
    else prices.push({ groupId: r.groupId, sectionId: r.sectionId, priceCents: cents });
  }
  return invalid.length > 0 ? { ok: false, invalid } : { ok: true, prices };
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** Búsqueda por nombre, sin importar mayúsculas ni acentos. Vacío = todos. */
export function filterProducts<T extends { name: string }>(products: T[], query: string): T[] {
  const q = fold(query);
  return q === "" ? products : products.filter((p) => fold(p.name).includes(q));
}

/** Agrupa por categoría en el orden dado; las categorías sin productos se omiten. */
export function groupByCategory<T extends { categoryId: string }, C extends { id: string }>(
  products: T[],
  categories: C[],
): { category: C; products: T[] }[] {
  return categories
    .map((category) => ({ category, products: products.filter((p) => p.categoryId === category.id) }))
    .filter((g) => g.products.length > 0);
}

export type PriceLabel =
  | { kind: "fixed"; cents: number }
  | { kind: "range"; min: number; max: number }
  | { kind: "none" };

/**
 * Precio para la lista: base + suma, por cada grupo OBLIGATORIO con secciones, de su precio mínimo
 * (y máximo). `requiredGroups` trae los precios por sección de cada uno de esos grupos; los grupos
 * opcionales (añadidos, complementos) no entran. Un grupo obligatorio sin precios no deja calcular:
 * "none" (la lista muestra "—"), salvo que no haya grupos obligatorios (queda el base si es > 0).
 */
export function priceLabel(baseCents: number, requiredGroups: number[][]): PriceLabel {
  if (requiredGroups.length === 0) return baseCents > 0 ? { kind: "fixed", cents: baseCents } : { kind: "none" };
  if (requiredGroups.some((g) => g.length === 0)) return { kind: "none" };
  const min = baseCents + requiredGroups.reduce((n, g) => n + Math.min(...g), 0);
  const max = baseCents + requiredGroups.reduce((n, g) => n + Math.max(...g), 0);
  return min === max ? { kind: "fixed", cents: min } : { kind: "range", min, max };
}

/**
 * Precios por sección de los grupos obligatorios (min_select >= 1) con secciones que tiene el producto.
 * `prices` son los precios del producto por grupo.
 */
export function requiredGroupPrices(
  attachedGroupIds: string[],
  minSelect: Record<string, number>,
  sectionedGroups: ReadonlySet<string>,
  prices: { group_id: string; price_cents: number }[],
): number[][] {
  return attachedGroupIds
    .filter((g) => (minSelect[g] ?? 0) >= 1 && sectionedGroups.has(g))
    .map((g) => prices.filter((p) => p.group_id === g).map((p) => p.price_cents));
}

/** Productos desde los que tiene sentido copiar precios: otros que tienen grupos con secciones. */
export function copySourceProducts<T extends { id: string; hasSections: boolean }>(products: T[], currentId: string): T[] {
  return products.filter((p) => p.id !== currentId && p.hasSections);
}

/** El aviso de "desactivado" deja de valer en cuanto el producto vuelve a estar activo. */
export function noticeForActive<N>(notice: N | null, active: boolean): N | null {
  return active ? null : notice;
}

/** Ids de sección sin precio que trae el fallo de activar un producto (vacío si no hay). */
export function missingOf(res: object): string[] {
  const m = (res as { missing?: unknown }).missing;
  return Array.isArray(m) ? m.filter((x): x is string => typeof x === "string") : [];
}

/** Qué aviso mostrar tras guardar los grupos: "deactivated" si el producto activo se desactivó solo. */
export function groupsNotice(r: { groupIds: string[]; deactivated: boolean }): "saved" | "deactivated" {
  return r.deactivated ? "deactivated" : "saved";
}

/** Nombres de sección para mostrar; lo desconocido usa `fallback` (nunca un id crudo). */
export function sectionLabels(ids: string[], names: Record<string, string>, fallback: string): string[] {
  return ids.map((id) => names[id] ?? fallback);
}

export { fetchAllPages } from "./paging";
