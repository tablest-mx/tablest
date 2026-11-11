import {
  cleanName,
  dbFail,
  fail,
  isCents,
  isUuid,
  nextOrder,
  ok,
  optText,
  readAll,
  type CatalogCtx,
  type CatalogResult,
} from "./service-core";
import type { Group, Modifier, Section } from "./service-options";
import { missingSectionPrices } from "./validate";

// Sin imports de servidor (ver service-core.ts).

export type Product = {
  id: string;
  category_id: string;
  tax_id: string;
  name: string;
  description: string | null;
  sat_product_key: string | null;
  sat_unit_key: string | null;
  base_price_cents: number;
  image_path: string | null;
  active: boolean;
  sort_order: number;
};
export type SectionPrice = { group_id: string; section_id: string; price_cents: number };
export type ProductGroup = Group & { sections: Section[]; modifiers: Modifier[] };
export type ProductDetail = Product & { groups: ProductGroup[]; section_prices: SectionPrice[] };

export type ProductInput = {
  categoryId: string;
  taxId: string;
  name: string;
  description?: string | null;
  satProductKey?: string | null;
  satUnitKey?: string | null;
  basePriceCents?: number;
  imagePath?: string | null;
};
export type ProductPatch = Partial<ProductInput>;
export type SectionPriceInput = { groupId: string; sectionId: string; priceCents: number };

const PRODUCT_COLS =
  "id, category_id, tax_id, name, description, sat_product_key, sat_unit_key, base_price_cents, image_path, active, sort_order";
const MAX_GROUPS = 100;
const MAX_PRICES = 1000;

const bySort = <T extends { sort_order: number; id: string }>(a: T, b: T) =>
  a.sort_order - b.sort_order || (a.id < b.id ? -1 : 1);

/** Texto opcional con tope de largo (los mismos límites que los CHECK de la base). */
function boundedText(v: unknown, max: number): string | null | undefined {
  const t = optText(v);
  if (t === undefined || t === null) return t;
  return t.length <= max ? t : undefined;
}

/**
 * Campos permitidos de un producto, ya limpios. `partial`: solo los presentes (undefined =
 * sin cambio). Devuelve null si algo es inválido. Lista blanca: nada más llega a la base.
 */
function productFields(input: ProductPatch, partial: boolean): Record<string, unknown> | null {
  if (!input || typeof input !== "object") return null;
  const set: Record<string, unknown> = {};
  const has = (k: keyof ProductInput) => (input as Record<string, unknown>)[k] !== undefined;

  if (has("name") || !partial) {
    const name = cleanName(input.name);
    if (name === null) return null;
    set.name = name;
  }
  if (has("categoryId") || !partial) {
    if (!isUuid(input.categoryId)) return null;
    set.category_id = input.categoryId;
  }
  if (has("taxId") || !partial) {
    if (!isUuid(input.taxId)) return null;
    set.tax_id = input.taxId;
  }
  if (has("description")) {
    const v = boundedText(input.description, 2000);
    if (v === undefined) return null;
    set.description = v;
  }
  if (has("satProductKey")) {
    const v = boundedText(input.satProductKey, 20);
    if (v === undefined) return null;
    set.sat_product_key = v;
  }
  if (has("satUnitKey")) {
    const v = boundedText(input.satUnitKey, 20);
    if (v === undefined) return null;
    set.sat_unit_key = v;
  }
  if (has("basePriceCents")) {
    if (!isCents(input.basePriceCents)) return null;
    set.base_price_cents = input.basePriceCents;
  }
  if (has("imagePath")) {
    const v = optText(input.imagePath);
    if (v === undefined) return null;
    set.image_path = v;
  }
  return set;
}

async function productExists(ctx: CatalogCtx, id: string): Promise<CatalogResult<null>> {
  const { data, error } = await ctx.db
    .from("products")
    .select("id")
    .eq("org_id", ctx.orgId)
    .eq("id", id);
  if (error) return dbFail(error, "products.exists");
  return (data ?? []).length === 0 ? fail("not_found") : ok(null);
}

// ------------------------------------------------------------------ lectura

export async function listProducts(ctx: CatalogCtx): Promise<CatalogResult<Product[]>> {
  const r = await readAll<Product>("products.list", (from, to) =>
    ctx.db.from("products").select(PRODUCT_COLS).eq("org_id", ctx.orgId).order("id").range(from, to),
  );
  return r.ok ? ok(r.data.sort(bySort)) : r;
}

export async function getProduct(ctx: CatalogCtx, id: string): Promise<CatalogResult<ProductDetail>> {
  if (!isUuid(id)) return fail("invalid");
  const p = await ctx.db.from("products").select(PRODUCT_COLS).eq("org_id", ctx.orgId).eq("id", id);
  if (p.error) return dbFail(p.error, "products.get");
  const product = ((p.data ?? []) as Product[])[0];
  if (!product) return fail("not_found");

  const [links, prices] = await Promise.all([
    readAll<{ group_id: string; sort_order: number }>("products.get.links", (from, to) =>
      ctx.db
        .from("product_modifier_groups")
        .select("group_id, sort_order")
        .eq("org_id", ctx.orgId)
        .eq("product_id", id)
        .order("group_id")
        .range(from, to),
    ),
    readAll<SectionPrice>("products.get.prices", (from, to) =>
      ctx.db
        .from("section_prices")
        .select("group_id, section_id, price_cents")
        .eq("org_id", ctx.orgId)
        .eq("product_id", id)
        .order("section_id")
        .range(from, to),
    ),
  ]);
  if (!links.ok) return links;
  if (!prices.ok) return prices;
  const linkRows = links.data;
  const groupIds = linkRows.map((l) => l.group_id);

  let groups: ProductGroup[] = [];
  if (groupIds.length > 0) {
    const [g, s, m] = await Promise.all([
      readAll<Group>("products.get.groups", (from, to) =>
        ctx.db
          .from("modifier_groups")
          .select("id, name, min_select, max_select, sort_order, active")
          .eq("org_id", ctx.orgId)
          .in("id", groupIds)
          .order("id")
          .range(from, to),
      ),
      readAll<Section>("products.get.sections", (from, to) =>
        ctx.db
          .from("modifier_sections")
          .select("id, group_id, name, sort_order")
          .eq("org_id", ctx.orgId)
          .in("group_id", groupIds)
          .order("id")
          .range(from, to),
      ),
      readAll<Modifier>("products.get.modifiers", (from, to) =>
        ctx.db
          .from("modifiers")
          .select("id, group_id, section_id, name, price_cents, sort_order, active")
          .eq("org_id", ctx.orgId)
          .in("group_id", groupIds)
          .order("id")
          .range(from, to),
      ),
    ]);
    if (!g.ok) return g;
    if (!s.ok) return s;
    if (!m.ok) return m;
    const sections = s.data.sort(bySort);
    const modifiers = m.data.sort(bySort);
    const position = new Map(linkRows.map((l) => [l.group_id, l.sort_order]));
    groups = g.data
      .sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0) || bySort(a, b))
      .map((grp) => ({
        ...grp,
        sections: sections.filter((x) => x.group_id === grp.id),
        modifiers: modifiers.filter((x) => x.group_id === grp.id),
      }));
  }
  return ok({ ...product, groups, section_prices: prices.data });
}

// ----------------------------------------------------------------- escritura

export async function createProduct(
  ctx: CatalogCtx,
  input: ProductInput,
): Promise<CatalogResult<Product>> {
  const f = productFields(input, false);
  if (!f) return fail("invalid");
  const next = await nextOrder(ctx, "products", { category_id: f.category_id as string });
  if (!next.ok) return next;
  const { data, error } = await ctx.db
    .from("products")
    .insert({ org_id: ctx.orgId, ...f, sort_order: next.data })
    .select(PRODUCT_COLS)
    .single();
  if (error) return dbFail(error, "products.create");
  return ok(data as Product);
}

export async function updateProduct(
  ctx: CatalogCtx,
  id: string,
  patch: ProductPatch,
): Promise<CatalogResult<Product>> {
  if (!isUuid(id)) return fail("invalid");
  const set = productFields(patch, true);
  if (!set || Object.keys(set).length === 0) return fail("invalid");
  const { data, error } = await ctx.db
    .from("products")
    .update(set)
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select(PRODUCT_COLS);
  if (error) return dbFail(error, "products.update");
  if (!data || data.length === 0) return fail("not_found");
  return ok(data[0] as Product);
}

/** Ids de los grupos que ofrece el producto, por orden. */
async function attachedGroupIds(ctx: CatalogCtx, productId: string): Promise<CatalogResult<string[]>> {
  const r = await readAll<{ group_id: string; sort_order: number }>("products.groups", (from, to) =>
    ctx.db
      .from("product_modifier_groups")
      .select("group_id, sort_order")
      .eq("org_id", ctx.orgId)
      .eq("product_id", productId)
      .order("group_id")
      .range(from, to),
  );
  if (!r.ok) return r;
  const rows = r.data;
  return ok(rows.sort((a, b) => a.sort_order - b.sort_order).map((r) => r.group_id));
}

/** Secciones de los grupos del producto que no tienen precio (vacío = completo). */
async function missingFor(ctx: CatalogCtx, id: string): Promise<CatalogResult<string[]>> {
  const groups = await attachedGroupIds(ctx, id);
  if (!groups.ok) return groups;
  if (groups.data.length === 0) return ok([]);
  const [s, p] = await Promise.all([
    readAll<{ id: string; sort_order: number }>("products.missing.sections", (from, to) =>
      ctx.db
        .from("modifier_sections")
        .select("id, group_id, sort_order")
        .eq("org_id", ctx.orgId)
        .in("group_id", groups.data)
        .order("id")
        .range(from, to),
    ),
    readAll<{ section_id: string }>("products.missing.prices", (from, to) =>
      ctx.db
        .from("section_prices")
        .select("section_id")
        .eq("org_id", ctx.orgId)
        .eq("product_id", id)
        .order("section_id")
        .range(from, to),
    ),
  ]);
  if (!s.ok) return s;
  if (!p.ok) return p;
  const required = s.data.sort(bySort).map((x) => x.id);
  const priced = p.data.map((x) => x.section_id);
  return ok(missingSectionPrices(required, priced));
}

export async function setProductActive(
  ctx: CatalogCtx,
  id: string,
  active: boolean,
): Promise<CatalogResult<Product>> {
  if (!isUuid(id) || typeof active !== "boolean") return fail("invalid");
  const exists = await productExists(ctx, id);
  if (!exists.ok) return exists;

  if (active) {
    const missing = await missingFor(ctx, id);
    if (!missing.ok) return missing;
    if (missing.data.length > 0) return { ok: false, error: "invalid", missing: missing.data };
  }

  const { data, error } = await ctx.db
    .from("products")
    .update({ active })
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select(PRODUCT_COLS);
  if (error) return dbFail(error, "products.active");
  // El producto existe (se leyó arriba): cero filas escritas = el RLS no dejó escribir.
  if (!data || data.length === 0) return fail("forbidden");
  return ok(data[0] as Product);
}

/**
 * Reemplaza el conjunto de grupos del producto; el orden es el del arreglo. Quitar un
 * grupo borra los precios de sus secciones para este producto (cascada de la base).
 * Orden de escrituras: primero altas, luego bajas, luego reordenar; si falla una alta no
 * se pierde nada. No es atómico entre pasos (pantalla de administración).
 */
export async function setProductGroups(
  ctx: CatalogCtx,
  productId: string,
  groupIds: string[],
): Promise<CatalogResult<{ groupIds: string[]; deactivated: boolean }>> {
  if (
    !isUuid(productId) ||
    !Array.isArray(groupIds) ||
    groupIds.length > MAX_GROUPS ||
    !groupIds.every(isUuid) ||
    new Set(groupIds).size !== groupIds.length
  ) {
    return fail("invalid");
  }
  const exists = await productExists(ctx, productId);
  if (!exists.ok) return exists;
  const cur = await attachedGroupIds(ctx, productId);
  if (!cur.ok) return cur;
  const have = new Set(cur.data);
  const want = new Set(groupIds);

  const added = groupIds
    .map((group_id, sort_order) => ({ group_id, sort_order }))
    .filter((r) => !have.has(r.group_id));
  if (added.length > 0) {
    const ins = await ctx.db
      .from("product_modifier_groups")
      .insert(added.map((r) => ({ org_id: ctx.orgId, product_id: productId, ...r })));
    if (ins.error) return dbFail(ins.error, "products.groups.insert");
  }

  const removed = cur.data.filter((g) => !want.has(g));
  if (removed.length > 0) {
    const del = await ctx.db
      .from("product_modifier_groups")
      .delete()
      .eq("org_id", ctx.orgId)
      .eq("product_id", productId)
      .in("group_id", removed)
      .select("group_id");
    if (del.error) return dbFail(del.error, "products.groups.delete");
    // Cero filas borradas sin error: el RLS no dejó escribir (o ya no existían).
    if ((del.data ?? []).length !== removed.length) return fail("forbidden");
  }

  for (let pos = 0; pos < groupIds.length; pos++) {
    if (!have.has(groupIds[pos])) continue; // las nuevas ya entraron con su posición
    const up = await ctx.db
      .from("product_modifier_groups")
      .update({ sort_order: pos })
      .eq("org_id", ctx.orgId)
      .eq("product_id", productId)
      .eq("group_id", groupIds[pos])
      .select("group_id");
    if (up.error) return dbFail(up.error, "products.groups.order");
    if (!up.data || up.data.length === 0) return fail("forbidden");
  }

  // Un producto vendible nunca queda con un precio indefinido: si se ligó un grupo con
  // secciones sin precio y el producto estaba activo, se desactiva y se avisa.
  let deactivated = false;
  if (added.length > 0) {
    const missing = await missingFor(ctx, productId);
    if (!missing.ok) return missing;
    if (missing.data.length > 0) {
      const off = await ctx.db
        .from("products")
        .update({ active: false })
        .eq("org_id", ctx.orgId)
        .eq("id", productId)
        .eq("active", true)
        .select("id");
      if (off.error) return dbFail(off.error, "products.groups.deactivate");
      deactivated = (off.data ?? []).length > 0;
    }
  }
  return ok({ groupIds, deactivated });
}

/** Inserta o actualiza precios ya validados (el UPSERT necesitaría UPDATE sobre las llaves). */
async function writePrices(
  ctx: CatalogCtx,
  productId: string,
  rows: SectionPriceInput[],
): Promise<CatalogResult<null>> {
  if (rows.length === 0) return ok(null);
  const cur = await ctx.db
    .from("section_prices")
    .select("section_id")
    .eq("org_id", ctx.orgId)
    .eq("product_id", productId);
  if (cur.error) return dbFail(cur.error, "prices.read");
  const existing = new Set(((cur.data ?? []) as { section_id: string }[]).map((r) => r.section_id));

  const fresh = rows.filter((r) => !existing.has(r.sectionId));
  if (fresh.length > 0) {
    const ins = await ctx.db.from("section_prices").insert(
      fresh.map((r) => ({
        org_id: ctx.orgId,
        product_id: productId,
        group_id: r.groupId,
        section_id: r.sectionId,
        price_cents: r.priceCents,
      })),
    );
    if (ins.error) return dbFail(ins.error, "prices.insert");
  }
  for (const r of rows.filter((x) => existing.has(x.sectionId))) {
    const up = await ctx.db
      .from("section_prices")
      .update({ price_cents: r.priceCents })
      .eq("org_id", ctx.orgId)
      .eq("product_id", productId)
      .eq("section_id", r.sectionId)
      .select("section_id");
    if (up.error) return dbFail(up.error, "prices.update");
    // Sin filas: el grupo se desligó entre la lectura y la escritura (o el RLS no dejó).
    if (!up.data || up.data.length === 0) return fail("not_found");
  }
  return ok(null);
}

export async function setSectionPrices(
  ctx: CatalogCtx,
  productId: string,
  prices: SectionPriceInput[],
): Promise<CatalogResult<null>> {
  if (!isUuid(productId) || !Array.isArray(prices) || prices.length > MAX_PRICES) {
    return fail("invalid");
  }
  const seen = new Set<string>();
  for (const p of prices) {
    if (!p || !isUuid(p.groupId) || !isUuid(p.sectionId) || !isCents(p.priceCents)) {
      return fail("invalid");
    }
    if (seen.has(p.sectionId)) return fail("invalid");
    seen.add(p.sectionId);
  }
  const exists = await productExists(ctx, productId);
  if (!exists.ok) return exists;
  if (prices.length === 0) return ok(null);

  // Cada (grupo, sección) debe ser de un grupo que el producto ofrece. La base lo exige
  // con claves compuestas; aquí se comprueba antes para no escribir a medias.
  const groups = await attachedGroupIds(ctx, productId);
  if (!groups.ok) return groups;
  const attached = new Set(groups.data);
  if (!prices.every((p) => attached.has(p.groupId))) return fail("invalid");
  const s = await ctx.db
    .from("modifier_sections")
    .select("id, group_id")
    .eq("org_id", ctx.orgId)
    .in("id", [...seen]);
  if (s.error) return dbFail(s.error, "prices.sections");
  const owner = new Map(((s.data ?? []) as { id: string; group_id: string }[]).map((r) => [r.id, r.group_id]));
  if (!prices.every((p) => owner.get(p.sectionId) === p.groupId)) return fail("invalid");

  return writePrices(ctx, productId, prices);
}

/**
 * Copia los precios de sección de un producto a otro, solo de los grupos que AMBOS
 * ofrecen. Sobrescribe los del destino en esas secciones. Devuelve cuántos copió.
 */
export async function copySectionPrices(
  ctx: CatalogCtx,
  fromProductId: string,
  toProductId: string,
): Promise<CatalogResult<number>> {
  if (!isUuid(fromProductId) || !isUuid(toProductId) || fromProductId === toProductId) {
    return fail("invalid");
  }
  for (const id of [fromProductId, toProductId]) {
    const e = await productExists(ctx, id);
    if (!e.ok) return e;
  }
  const [from, to] = await Promise.all([
    attachedGroupIds(ctx, fromProductId),
    attachedGroupIds(ctx, toProductId),
  ]);
  if (!from.ok) return from;
  if (!to.ok) return to;
  const target = new Set(to.data);
  const shared = from.data.filter((g) => target.has(g));
  if (shared.length === 0) return ok(0);

  const read = await readAll<SectionPrice>("prices.copy.read", (from, to) =>
    ctx.db
      .from("section_prices")
      .select("group_id, section_id, price_cents")
      .eq("org_id", ctx.orgId)
      .eq("product_id", fromProductId)
      .in("group_id", shared)
      .order("section_id")
      .range(from, to),
  );
  if (!read.ok) return read;
  const rows = read.data.map((r) => ({
    groupId: r.group_id,
    sectionId: r.section_id,
    priceCents: r.price_cents,
  }));
  const written = await writePrices(ctx, toProductId, rows);
  if (!written.ok) return written;
  return ok(rows.length);
}

/** Igual que `setCategoryImagePath`, para productos: devuelve la ruta anterior. */
export async function setProductImagePath(
  ctx: CatalogCtx,
  id: string,
  path: string | null,
): Promise<CatalogResult<{ previous: string | null }>> {
  if (!isUuid(id)) return fail("invalid");
  const image = optText(path);
  if (image === undefined) return fail("invalid");
  const cur = await ctx.db
    .from("products")
    .select("image_path")
    .eq("org_id", ctx.orgId)
    .eq("id", id);
  if (cur.error) return dbFail(cur.error, "products.imageGet");
  const row = ((cur.data ?? []) as { image_path: string | null }[])[0];
  if (!row) return fail("not_found");
  const { data, error } = await ctx.db
    .from("products")
    .update({ image_path: image })
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select("id");
  if (error) return dbFail(error, "products.imageSet");
  if (!data || data.length === 0) return fail("not_found");
  return ok({ previous: row.image_path });
}
