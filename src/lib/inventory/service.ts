import { fetchAllPages, PAGE_SIZE } from "../catalog/paging";
import { isBadInputCode } from "../db-error-codes";
import { changeBps } from "./price-change";
import type {
  CostingData,
  CostingGroup,
  CostingModifier,
  CostingProduct,
  CostingSection,
  CountInput,
  InvCtx,
  InvError,
  InvResult,
  InventorySettings,
  ItemRow,
  LevelsInput,
  PriceLogRow,
  PriceSource,
  ProductGroupLink,
  ProductTargetRow,
  PurchaseInput,
  PurchaseRow,
  QuoteInput,
  QuoteResult,
  RecipeData,
  RecipeInput,
  ReverseInput,
  SectionPriceRow,
  ShoppingRow,
  StockRow,
  TargetsInput,
  WasteInput,
  AppliesTo,
  BaseUnit,
  ItemInput,
  ItemKind,
} from "./types";
import { suggestedBuyMilli } from "./stock";
import { costPerBaseCcFromMilli, parseQty } from "./units";
import {
  MAX_COST_CC,
  MAX_STOCK_MILLI,
  parseCountInput,
  parseItemInput,
  parseLevelsInput,
  parsePurchaseInput,
  parseQtyOrZero,
  parseQuoteInput,
  parseRecipeInput,
  parseReverseInput,
  parseTargetsInput,
  parseWasteInput,
  uuidOf,
} from "./validate";

// Servicio de inventario (Etapa 1: costeo). SIN `server-only`: el seed (con un cliente de
// servicio) también lo usa. El cliente de `ctx.db` es el de la sesión de quien llama, así que el
// RLS (`inventory_access`) sigue decidiendo en cada lectura y escritura; aquí se valida la forma
// y los rangos ANTES de tocar la base y todo error sale como llave cerrada (nunca texto de la base).
//
// Las escrituras de datos maestros (insumos, recetas, metas) van directo por RLS con
// `inventory.manage`; la cotización de precio va por la RPC `inventory_quote_price`.

type Row = Record<string, unknown>;
type DbError = { code?: string; message?: string } | null | undefined;

const ok = <T>(data: T): InvResult<T> => ({ ok: true, data });
const fail = (error: InvError): { ok: false; error: InvError } => ({ ok: false, error });

/** Mensajes con los que las funciones de la base levantan sus errores (`raise exception`, P0001). */
const RPC_MESSAGES: Partial<Record<string, InvError>> = {
  invalid: "invalid",
  not_found: "not_found",
  conflict: "conflict",
  forbidden: "forbidden",
};

/**
 * Error de Postgres/PostgREST a llave cerrada; nunca se filtra el mensaje de la base (solo se
 * registra el código). `refAs`: qué significa 23503 (referencia mala al escribir = `invalid`).
 */
function dbFail(error: DbError, where: string, refAs: "invalid" | "conflict" = "invalid"): { ok: false; error: InvError } {
  const code = error?.code ?? "";
  switch (code) {
    case "42501":
      return fail("forbidden");
    case "23503":
      return fail(refAs);
    case "23505":
      return fail("conflict");
    case "23514":
    case "23502":
      return fail("invalid");
    case "PGRST116":
      return fail("not_found");
    case "P0001": {
      const mapped = RPC_MESSAGES[error?.message ?? ""];
      if (mapped) return fail(mapped);
      break;
    }
    default:
      if (isBadInputCode(code)) return fail("invalid");
  }
  console.error("inventario: error de base", where, code || "sin codigo");
  return fail("failed");
}

/** Todas las filas de una consulta por páginas; `page` debe traer un orden ESTABLE (único). */
async function readAll<T>(
  where: string,
  page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>,
): Promise<InvResult<T[]>> {
  const r = await fetchAllPages<T>(page as never);
  return r.ok ? ok(r.data) : dbFail((r.error ?? null) as DbError, where);
}

const bySort = <T extends { sort_order: number; id: string }>(a: T, b: T) =>
  a.sort_order - b.sort_order || (a.id < b.id ? -1 : 1);

// ------------------------------------------------------------------- insumos

type ItemDb = {
  id: string;
  name: string;
  base_unit: BaseUnit;
  purchase_label: string;
  purchase_factor: number;
  kind: ItemKind;
  yield_bps: number | null;
  active: boolean;
};
const ITEM_COLS = "id, name, base_unit, purchase_label, purchase_factor, kind, yield_bps, active";

type CostInfo = { lastCostCc: number; prevCostCc: number | null; quotedAt: string | null };

/**
 * Último costo de cada insumo en la sucursal y el de la cotización anterior (de la bitácora de
 * precios: se lee de la más reciente a la más antigua y se para al ver todos los insumos con costo).
 */
async function readCosts(ctx: InvCtx): Promise<InvResult<Map<string, CostInfo>>> {
  const out = new Map<string, CostInfo>();
  if (!ctx.branchId) return ok(out);
  const branchId = ctx.branchId;
  const costs = await readAll<{ item_id: string; last_cost_cc: number; updated_at: string | null }>("costs.list", (from, to) =>
    ctx.db
      .from("inventory_costs")
      .select("item_id, last_cost_cc, updated_at")
      .eq("org_id", ctx.orgId)
      .eq("branch_id", branchId)
      .order("item_id")
      .range(from, to),
  );
  if (!costs.ok) return costs;
  for (const c of costs.data) out.set(c.item_id, { lastCostCc: c.last_cost_cc, prevCostCc: null, quotedAt: c.updated_at ?? null });
  if (out.size === 0) return ok(out);

  const seen = new Set<string>();
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await ctx.db
      .from("inventory_price_log")
      .select("item_id, prev_cost_cc, created_at")
      .eq("org_id", ctx.orgId)
      .eq("branch_id", branchId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    if (error || !data) return dbFail(error, "prices.latest");
    for (const row of data as { item_id: string; prev_cost_cc: number | null }[]) {
      const cost = out.get(row.item_id);
      if (!cost || seen.has(row.item_id)) continue;
      seen.add(row.item_id);
      cost.prevCostCc = row.prev_cost_cc ?? null;
    }
    if (seen.size >= out.size || data.length < PAGE_SIZE) break;
  }
  return ok(out);
}

/** Insumos del negocio con su costo de hoy en la sucursal del contexto y la variación contra la cotización anterior. */
export async function listItems(ctx: InvCtx): Promise<InvResult<ItemRow[]>> {
  const [items, costs] = await Promise.all([
    readAll<ItemDb>("items.list", (from, to) =>
      ctx.db.from("inventory_items").select(ITEM_COLS).eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
    readCosts(ctx),
  ]);
  if (!items.ok) return items;
  if (!costs.ok) return costs;
  const rows: ItemRow[] = items.data.map((i) => {
    const c = costs.data.get(i.id);
    return {
      id: i.id,
      name: i.name,
      baseUnit: i.base_unit,
      purchaseLabel: i.purchase_label,
      purchaseFactor: i.purchase_factor,
      kind: i.kind,
      yieldBps: i.yield_bps ?? null,
      active: i.active,
      lastCostCc: c ? c.lastCostCc : null,
      prevCostCc: c ? c.prevCostCc : null,
      changedBps: c && c.prevCostCc !== null ? changeBps(c.prevCostCc, c.lastCostCc) : null,
      quotedAt: c ? c.quotedAt : null,
    };
  });
  rows.sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }) || (a.id < b.id ? -1 : 1));
  return ok(rows);
}

/** ¿El insumo ya tiene costo o está en alguna receta? Entonces su unidad base ya no se puede cambiar. */
async function itemInUse(ctx: InvCtx, itemId: string): Promise<InvResult<boolean>> {
  const tables = ["inventory_costs", "recipe_lines", "modifier_consumption", "modifier_product_override"];
  const results = await Promise.all(
    tables.map((table) => ctx.db.from(table).select("item_id").eq("org_id", ctx.orgId).eq("item_id", itemId).limit(1)),
  );
  for (const r of results) if (r.error) return dbFail(r.error, "items.in_use");
  return ok(results.some((r) => (r.data ?? []).length > 0));
}

/**
 * Alta o edición de un insumo (ver `ItemInput`). La unidad base no se cambia si el insumo ya tiene
 * costo o receta: el costo por unidad base perdería su sentido (conflict).
 */
export async function saveItem(ctx: InvCtx, input: ItemInput): Promise<InvResult<{ id: string }>> {
  const item = parseItemInput(input);
  if (!item) return fail("invalid");
  const fields = {
    name: item.name,
    base_unit: item.baseUnit,
    purchase_label: item.purchaseLabel,
    purchase_factor: item.purchaseFactor,
    kind: item.kind,
    yield_bps: item.yieldBps,
  };
  const insert = async (id: string): Promise<InvResult<{ id: string }>> => {
    const { error } = await ctx.db.from("inventory_items").insert({ id, org_id: ctx.orgId, ...fields });
    return error ? dbFail(error, "items.insert", "invalid") : ok({ id });
  };
  if (item.id === null) return insert(crypto.randomUUID());

  const id = item.id;
  const found = await ctx.db
    .from("inventory_items")
    .select("id, base_unit")
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .maybeSingle<{ id: string; base_unit: BaseUnit }>();
  if (found.error) return dbFail(found.error, "items.get");
  if (!found.data) return insert(id);
  if (found.data.base_unit !== item.baseUnit) {
    const used = await itemInUse(ctx, id);
    if (!used.ok) return used;
    if (used.data) return fail("conflict");
  }
  const { data, error } = await ctx.db
    .from("inventory_items")
    .update(fields)
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select("id");
  if (error) return dbFail(error, "items.update");
  // El insumo se acaba de leer y no se borra nunca: sin filas es que el RLS no dejó escribir.
  if (!data || data.length === 0) return fail("forbidden");
  return ok({ id });
}

export async function setItemActive(ctx: InvCtx, id: string, active: boolean): Promise<InvResult<null>> {
  const itemId = uuidOf(id);
  if (itemId === null || typeof active !== "boolean") return fail("invalid");
  const { data, error } = await ctx.db
    .from("inventory_items")
    .update({ active })
    .eq("org_id", ctx.orgId)
    .eq("id", itemId)
    .select("id");
  if (error) return dbFail(error, "items.active");
  if (!data || data.length === 0) return fail("not_found");
  return ok(null);
}

// ----------------------------------------------------------------- cotización

/**
 * Registra el precio de hoy de un insumo en la sucursal del contexto (cotización de mercado o
 * compra, sin crear compra). Convierte lo que costó la presentación a centésimas de centavo por
 * unidad base con enteros exactos y un solo redondeo, y llama a la RPC idempotente por `requestId`.
 */
export async function quotePrice(ctx: InvCtx, input: QuoteInput): Promise<InvResult<QuoteResult>> {
  const q = parseQuoteInput(input);
  if (!q || !ctx.branchId) return fail("invalid");
  const qtyMilli = parseQty(q.purchaseQty);
  if (qtyMilli === null) return fail("invalid");

  const item = await ctx.db
    .from("inventory_items")
    .select("id, purchase_factor")
    .eq("org_id", ctx.orgId)
    .eq("id", q.itemId)
    .maybeSingle<{ id: string; purchase_factor: number }>();
  if (item.error) return dbFail(item.error, "quote.item");
  if (!item.data) return fail("not_found");

  let costCc: number;
  try {
    costCc = costPerBaseCcFromMilli(q.purchaseCostCents, qtyMilli, item.data.purchase_factor);
  } catch {
    return fail("invalid");
  }
  if (costCc < 1 || costCc > MAX_COST_CC) return fail("invalid");

  const { data, error } = await ctx.db.rpc("inventory_quote_price", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_item: q.itemId,
    p_cost_cc: costCc,
    p_source: q.source,
    p_note: q.note,
    p_request_id: q.requestId,
  });
  if (error) return dbFail(error, "quote.rpc");
  const r = data as { cost_cc?: unknown; prev_cost_cc?: unknown; changed_bps?: unknown } | null;
  const int = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v);
  const optInt = (v: unknown) => v === undefined || v === null || int(v);
  if (!r || typeof r !== "object" || !int(r.cost_cc) || (r.cost_cc as number) < 1 || !optInt(r.prev_cost_cc) || !optInt(r.changed_bps)) {
    console.error("inventario: respuesta inesperada de la cotización");
    return fail("failed");
  }
  return ok({
    costCc: r.cost_cc as number,
    prevCostCc: (r.prev_cost_cc as number | null | undefined) ?? null,
    changedBps: (r.changed_bps as number | null | undefined) ?? null,
  });
}

const HISTORY_LIMIT = 200;

/** Últimas cotizaciones de un insumo en la sucursal del contexto, de la más reciente a la más antigua. */
export async function priceHistory(ctx: InvCtx, itemId: string): Promise<InvResult<PriceLogRow[]>> {
  const id = uuidOf(itemId);
  if (id === null) return fail("invalid");
  if (!ctx.branchId) return ok([]);
  const { data, error } = await ctx.db
    .from("inventory_price_log")
    .select("id, cost_cc, prev_cost_cc, source, note, created_by, created_at")
    .eq("org_id", ctx.orgId)
    .eq("branch_id", ctx.branchId)
    .eq("item_id", id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(HISTORY_LIMIT);
  if (error) return dbFail(error, "prices.history");
  const rows = (data ?? []) as {
    id: string;
    cost_cc: number;
    prev_cost_cc: number | null;
    source: PriceSource;
    note: string | null;
    created_by: string;
    created_at: string;
  }[];

  // Quién la capturó: si no se puede leer el nombre, el historial sale igual.
  const names = new Map<string, string>();
  const memberIds = [...new Set(rows.map((r) => r.created_by))];
  if (memberIds.length > 0) {
    const m = await ctx.db.from("memberships").select("id, display_name").eq("org_id", ctx.orgId).in("id", memberIds);
    if (!m.error) for (const row of (m.data ?? []) as { id: string; display_name: string }[]) names.set(row.id, row.display_name);
  }
  return ok(
    rows.map((r) => ({
      id: r.id,
      costCc: r.cost_cc,
      prevCostCc: r.prev_cost_cc ?? null,
      changedBps: r.prev_cost_cc == null ? null : changeBps(r.prev_cost_cc, r.cost_cc),
      source: r.source,
      note: r.note ?? null,
      createdAt: r.created_at,
      createdByName: names.get(r.created_by) ?? null,
    })),
  );
}

// ------------------------------------------------------------------- recetas

export async function loadRecipes(ctx: InvCtx): Promise<InvResult<RecipeData>> {
  const [lines, consumption, portions, overrides] = await Promise.all([
    readAll<{ product_id: string; item_id: string; qty_milli: number; applies_to: AppliesTo }>("recipes.lines", (from, to) =>
      ctx.db
        .from("recipe_lines")
        .select("product_id, item_id, qty_milli, applies_to")
        .eq("org_id", ctx.orgId)
        .order("product_id")
        .order("item_id")
        .order("applies_to")
        .range(from, to),
    ),
    readAll<{ modifier_id: string; item_id: string; qty_milli: number }>("recipes.consumption", (from, to) =>
      ctx.db
        .from("modifier_consumption")
        .select("modifier_id, item_id, qty_milli")
        .eq("org_id", ctx.orgId)
        .order("modifier_id")
        .order("item_id")
        .range(from, to),
    ),
    readAll<{ product_id: string; group_id: string; factor_bps: number }>("recipes.portions", (from, to) =>
      ctx.db
        .from("product_portion")
        .select("product_id, group_id, factor_bps")
        .eq("org_id", ctx.orgId)
        .order("product_id")
        .order("group_id")
        .range(from, to),
    ),
    readAll<{ product_id: string; modifier_id: string; item_id: string; qty_milli: number }>("recipes.overrides", (from, to) =>
      ctx.db
        .from("modifier_product_override")
        .select("product_id, modifier_id, item_id, qty_milli")
        .eq("org_id", ctx.orgId)
        .order("product_id")
        .order("modifier_id")
        .order("item_id")
        .range(from, to),
    ),
  ]);
  if (!lines.ok) return lines;
  if (!consumption.ok) return consumption;
  if (!portions.ok) return portions;
  if (!overrides.ok) return overrides;
  return ok({
    lines: lines.data.map((r) => ({ productId: r.product_id, itemId: r.item_id, qtyMilli: r.qty_milli, appliesTo: r.applies_to })),
    consumption: consumption.data.map((r) => ({ modifierId: r.modifier_id, itemId: r.item_id, qtyMilli: r.qty_milli })),
    portions: portions.data.map((r) => ({ productId: r.product_id, groupId: r.group_id, factorBps: r.factor_bps })),
    overrides: overrides.data.map((r) => ({
      productId: r.product_id,
      modifierId: r.modifier_id,
      itemId: r.item_id,
      qtyMilli: r.qty_milli,
    })),
  });
}

async function exists(ctx: InvCtx, table: string, id: string): Promise<InvResult<null>> {
  const { data, error } = await ctx.db.from(table).select("id").eq("org_id", ctx.orgId).eq("id", id).maybeSingle();
  if (error) return dbFail(error, `${table}.exists`);
  return data ? ok(null) : fail("not_found");
}

type Desired = { match: Record<string, string>; value: number };

/**
 * Deja las filas de `table` dentro de `scope` exactamente como `desired`, sin borrar antes de
 * saber que lo nuevo entra: primero las filas nuevas (de un golpe), luego los cambios de valor y al
 * final los borrados. Si la inserción falla (insumo ajeno, cantidad fuera de rango) la receta vieja
 * queda entera. Las tablas no admiten `upsert` (el permiso de UPDATE es solo de la columna de valor)
 * y PostgREST no tiene transacciones: un fallo a mitad de las actualizaciones o los borrados deja
 * una mezcla que se corrige al guardar de nuevo, nunca una receta vacía.
 *
 * `inCol`: la columna de la llave que varía entre filas (insumo o grupo); `eqCols`: las demás
 * columnas de la llave (`applies_to`); `valueCol`: la columna que se actualiza.
 */
async function replaceRows(
  ctx: InvCtx,
  table: string,
  scope: Record<string, string>,
  inCol: string,
  eqCols: string[],
  valueCol: string,
  desired: Desired[],
): Promise<InvResult<null>> {
  const keyCols = [inCol, ...eqCols];
  const keyOf = (m: Record<string, unknown>) => keyCols.map((c) => String(m[c])).join("|");

  const current = await readAll<Row>(`${table}.replace`, (from, to) => {
    let q = ctx.db.from(table).select([...keyCols, valueCol].join(", "));
    for (const [k, v] of Object.entries(scope)) q = q.eq(k, v);
    for (const c of keyCols) q = q.order(c);
    return q.range(from, to);
  });
  if (!current.ok) return current;
  const have = new Map(current.data.map((r) => [keyOf(r), r]));
  const want = new Map(desired.map((d) => [keyOf(d.match), d]));

  const toInsert = desired.filter((d) => !have.has(keyOf(d.match)));
  if (toInsert.length > 0) {
    const { error } = await ctx.db.from(table).insert(toInsert.map((d) => ({ ...scope, ...d.match, [valueCol]: d.value })));
    if (error) return dbFail(error, `${table}.insert`, "invalid");
  }

  for (const d of desired) {
    const row = have.get(keyOf(d.match));
    if (!row || row[valueCol] === d.value) continue;
    let q = ctx.db.from(table).update({ [valueCol]: d.value });
    for (const [k, v] of Object.entries({ ...scope, ...d.match })) q = q.eq(k, v);
    const { error } = await q;
    if (error) return dbFail(error, `${table}.update`);
  }

  // Borrados: un `delete` por cada combinación de las columnas `eqCols`, con todos sus insumos de un golpe.
  const removed = current.data.filter((r) => !want.has(keyOf(r)));
  const groups = new Map<string, { eq: Record<string, string>; ids: string[] }>();
  for (const r of removed) {
    const eq = Object.fromEntries(eqCols.map((c) => [c, String(r[c])]));
    const g = groups.get(JSON.stringify(eq)) ?? { eq, ids: [] };
    g.ids.push(String(r[inCol]));
    groups.set(JSON.stringify(eq), g);
  }
  for (const g of groups.values()) {
    let q = ctx.db.from(table).delete();
    for (const [k, v] of Object.entries({ ...scope, ...g.eq })) q = q.eq(k, v);
    const { error } = await q.in(inCol, g.ids);
    if (error) return dbFail(error, `${table}.delete`);
  }
  return ok(null);
}

/**
 * Reemplaza por completo las filas de un producto (receta base y, si se manda `portions`, sus
 * factores de porción), de una opción (su consumo) o de un reemplazo (producto × opción).
 * Un producto u opción que no es del negocio es `not_found`; un insumo o grupo ajeno, `invalid`.
 */
export async function saveRecipe(ctx: InvCtx, input: RecipeInput): Promise<InvResult<null>> {
  const r = parseRecipeInput(input);
  if (!r) return fail("invalid");

  if (r.scope === "product") {
    const product = await exists(ctx, "products", r.productId);
    if (!product.ok) return product;
    const scope = { org_id: ctx.orgId, product_id: r.productId };
    const lines = await replaceRows(
      ctx,
      "recipe_lines",
      scope,
      "item_id",
      ["applies_to"],
      "qty_milli",
      r.lines.map((l) => ({ match: { item_id: l.itemId, applies_to: l.appliesTo }, value: l.qtyMilli })),
    );
    if (!lines.ok || r.portions === undefined) return lines;
    return replaceRows(
      ctx,
      "product_portion",
      scope,
      "group_id",
      [],
      "factor_bps",
      r.portions.map((p) => ({ match: { group_id: p.groupId }, value: p.factorBps })),
    );
  }

  const modifier = await exists(ctx, "modifiers", r.modifierId);
  if (!modifier.ok) return modifier;
  const lines = r.lines.map((l) => ({ match: { item_id: l.itemId }, value: l.qtyMilli }));
  if (r.scope === "option") {
    return replaceRows(ctx, "modifier_consumption", { org_id: ctx.orgId, modifier_id: r.modifierId }, "item_id", [], "qty_milli", lines);
  }
  const product = await exists(ctx, "products", r.productId);
  if (!product.ok) return product;
  return replaceRows(
    ctx,
    "modifier_product_override",
    { org_id: ctx.orgId, product_id: r.productId, modifier_id: r.modifierId },
    "item_id",
    [],
    "qty_milli",
    lines,
  );
}

// ------------------------------------------------------------------- metas

/** Ajustes del negocio; sin fila: sin meta y alerta de alza de 10 %. */
export async function loadSettings(ctx: InvCtx): Promise<InvResult<InventorySettings>> {
  const { data, error } = await ctx.db
    .from("inventory_settings")
    .select("target_cost_bps, rise_alert_bps")
    .eq("org_id", ctx.orgId)
    .maybeSingle<{ target_cost_bps: number | null; rise_alert_bps: number }>();
  if (error) return dbFail(error, "settings.get");
  return ok({ targetCostBps: data?.target_cost_bps ?? null, riseAlertBps: data?.rise_alert_bps ?? 1000 });
}

/**
 * Guarda la meta general, el umbral de alza y las metas por producto (número la fija, null la
 * quita; los productos que no aparecen quedan igual). No hay `upsert` posible (UPDATE es por
 * columna), así que se lee y se inserta o actualiza; si dos guardados chocan al insertar (23505)
 * el segundo actualiza.
 */
export async function saveTargets(ctx: InvCtx, input: TargetsInput): Promise<InvResult<null>> {
  const t = parseTargetsInput(input);
  if (!t) return fail("invalid");

  const current = await ctx.db.from("inventory_settings").select("org_id").eq("org_id", ctx.orgId).maybeSingle();
  if (current.error) return dbFail(current.error, "settings.get");
  let needsUpdate = current.data !== null;
  if (!needsUpdate) {
    const { error } = await ctx.db
      .from("inventory_settings")
      .insert({ org_id: ctx.orgId, target_cost_bps: t.generalBps, rise_alert_bps: t.riseAlertBps });
    if (error) {
      if (error.code !== "23505") return dbFail(error, "settings.insert");
      needsUpdate = true;
    }
  }
  if (needsUpdate) {
    const { error } = await ctx.db
      .from("inventory_settings")
      .update({ target_cost_bps: t.generalBps, rise_alert_bps: t.riseAlertBps })
      .eq("org_id", ctx.orgId);
    if (error) return dbFail(error, "settings.update");
  }

  const entries = Object.entries(t.byProduct);
  if (entries.length === 0) return ok(null);
  const existing = await readAll<{ product_id: string; target_cost_bps: number }>("targets.list", (from, to) =>
    ctx.db
      .from("inventory_product_targets")
      .select("product_id, target_cost_bps")
      .eq("org_id", ctx.orgId)
      .order("product_id")
      .range(from, to),
  );
  if (!existing.ok) return existing;
  const have = new Map(existing.data.map((r) => [r.product_id, r.target_cost_bps]));

  const toInsert = entries.filter(([id, bps]) => bps !== null && !have.has(id));
  if (toInsert.length > 0) {
    const { error } = await ctx.db
      .from("inventory_product_targets")
      .insert(toInsert.map(([product_id, bps]) => ({ org_id: ctx.orgId, product_id, target_cost_bps: bps })));
    if (error) return dbFail(error, "targets.insert", "invalid");
  }
  for (const [id, bps] of entries) {
    if (bps === null || !have.has(id) || have.get(id) === bps) continue;
    const { error } = await ctx.db
      .from("inventory_product_targets")
      .update({ target_cost_bps: bps })
      .eq("org_id", ctx.orgId)
      .eq("product_id", id);
    if (error) return dbFail(error, "targets.update");
  }
  const toDelete = entries.filter(([id, bps]) => bps === null && have.has(id)).map(([id]) => id);
  if (toDelete.length > 0) {
    const { error } = await ctx.db.from("inventory_product_targets").delete().eq("org_id", ctx.orgId).in("product_id", toDelete);
    if (error) return dbFail(error, "targets.delete");
  }
  return ok(null);
}

// ------------------------------------------------------------ existencias (Etapa 2)
//
// Todo va por RPC `security definer` (el libro mayor no se escribe directo); la sesión de quien llama
// sigue decidiendo permisos. Firmas tomadas del plan de la Etapa 2 (migración 0054).

const MAX_BASE_MILLI = MAX_STOCK_MILLI;

/** Existencias de la sucursal del contexto con nombre y unidad del insumo, por nombre. */
export async function loadStock(ctx: InvCtx): Promise<InvResult<StockRow[]>> {
  if (!ctx.branchId) return ok([]);
  const [items, rpc] = await Promise.all([
    readAll<{ id: string; name: string; base_unit: BaseUnit }>("stock.items", (from, to) =>
      ctx.db.from("inventory_items").select("id, name, base_unit").eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
    ctx.db.rpc("inventory_stock", { p_org: ctx.orgId, p_branch: ctx.branchId }),
  ]);
  if (!items.ok) return items;
  if (rpc.error) return dbFail(rpc.error, "stock.rpc");
  const names = new Map(items.data.map((i) => [i.id, i]));
  const int = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v);
  const optInt = (v: unknown) => v === undefined || v === null || int(v);
  const raw = rpc.data;
  if (!Array.isArray(raw)) {
    console.error("inventario: respuesta inesperada de existencias");
    return fail("failed");
  }
  const rows: StockRow[] = [];
  for (const r of raw as Row[]) {
    if (
      typeof r?.item_id !== "string" ||
      !int(r.qty_milli) ||
      !optInt(r.avg_cost_cc) ||
      !optInt(r.last_cost_cc) ||
      !optInt(r.min_qty_milli) ||
      !optInt(r.par_qty_milli) ||
      !(r.value_cc === undefined || r.value_cc === null || (typeof r.value_cc === "number" && Number.isFinite(r.value_cc)))
    ) {
      console.error("inventario: respuesta inesperada de existencias");
      return fail("failed");
    }
    const item = names.get(r.item_id);
    if (!item) continue; // el insumo no es de este negocio o no se puede leer
    rows.push({
      itemId: r.item_id,
      name: item.name,
      baseUnit: item.base_unit,
      qtyMilli: r.qty_milli as number,
      avgCostCc: (r.avg_cost_cc as number | null | undefined) ?? null,
      lastCostCc: (r.last_cost_cc as number | null | undefined) ?? null,
      minQtyMilli: (r.min_qty_milli as number | null | undefined) ?? null,
      parQtyMilli: (r.par_qty_milli as number | null | undefined) ?? null,
      // `value_cc` es numeric con hasta 3 decimales (existencia × costo / 1000 exacto): se lee en cc enteras.
      valueCc: typeof r.value_cc === "number" ? Math.round(r.value_cc) : null,
      negative: r.negative === true,
      low: r.low === true,
    });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }) || (a.itemId < b.itemId ? -1 : 1));
  return ok(rows);
}

/**
 * Compra de mercancía en una sola llamada (varios renglones). La cantidad llega en presentaciones
 * ("2" kg) y se convierte a milésimas de unidad base con el factor del insumo; el costo va en
 * centavos totales del renglón. La RPC calcula el promedio ponderado y la bitácora de precios.
 * Idempotente por `requestId` (mismo id y datos = mismo resultado; otros datos = conflict).
 */
export async function recordPurchase(ctx: InvCtx, input: PurchaseInput): Promise<InvResult<{ purchaseId: string }>> {
  const p = parsePurchaseInput(input);
  if (!p || !ctx.branchId) return fail("invalid");
  const ids = p.lines.map((l) => l.itemId);
  const found = await ctx.db.from("inventory_items").select("id, purchase_factor").eq("org_id", ctx.orgId).in("id", ids);
  if (found.error) return dbFail(found.error, "purchase.items");
  const factors = new Map(((found.data ?? []) as { id: string; purchase_factor: number }[]).map((i) => [i.id, i.purchase_factor]));
  const lines: { item_id: string; qty_milli: number; cost_cents: number }[] = [];
  let missing = false;
  for (const l of p.lines) {
    const factor = factors.get(l.itemId);
    if (factor === undefined) {
      // Insumo que no se ve (ajeno, inexistente o sin permiso de lectura): la RPC decide si es forbidden
      // o not_found; este renglón nunca se escribe porque el insumo no existe para quien llama.
      missing = true;
      lines.push({ item_id: l.itemId, qty_milli: 1, cost_cents: l.totalCostCents });
      continue;
    }
    const presentationMilli = parseQty(l.purchaseQty);
    if (presentationMilli === null) return fail("invalid");
    const qtyMilli = presentationMilli * factor;
    if (!Number.isSafeInteger(qtyMilli) || qtyMilli < 1 || qtyMilli > MAX_BASE_MILLI) return fail("invalid");
    lines.push({ item_id: l.itemId, qty_milli: qtyMilli, cost_cents: l.totalCostCents });
  }
  const { data, error } = await ctx.db.rpc("inventory_record_purchase", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_supplier: p.supplier,
    p_reference: p.reference,
    p_lines: lines,
    p_request_id: p.requestId,
  });
  if (error) return dbFail(error, "purchase.rpc");
  if (missing) return fail("not_found");
  const purchaseId = (data as { purchase_id?: unknown } | null)?.purchase_id;
  if (typeof purchaseId !== "string") {
    console.error("inventario: respuesta inesperada de la compra");
    return fail("failed");
  }
  return ok({ purchaseId });
}

/** Últimas compras de la sucursal del contexto (20, la más reciente primero); la RLS decide qué se ve. */
export async function listPurchases(ctx: InvCtx): Promise<InvResult<PurchaseRow[]>> {
  if (!ctx.branchId) return ok([]);
  const { data, error } = await ctx.db
    .from("inventory_purchases")
    .select("id, supplier, reference, total_cents, created_at")
    .eq("org_id", ctx.orgId)
    .eq("branch_id", ctx.branchId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(20);
  if (error || !data) return dbFail(error, "purchase.list");
  const rows: PurchaseRow[] = [];
  for (const r of data as Row[]) {
    if (typeof r.id !== "string" || typeof r.created_at !== "string" || !Number.isSafeInteger(r.total_cents)) {
      console.error("inventario: respuesta inesperada de compras");
      return fail("failed");
    }
    rows.push({
      id: r.id,
      supplier: typeof r.supplier === "string" ? r.supplier : null,
      reference: typeof r.reference === "string" ? r.reference : null,
      totalCents: r.total_cents as number,
      createdAt: r.created_at,
    });
  }
  return ok(rows);
}

/** Merma de un insumo (cantidad en unidad base) con motivo de cocina. */
export async function recordWaste(ctx: InvCtx, input: WasteInput): Promise<InvResult<null>> {
  const w = parseWasteInput(input);
  if (!w || !ctx.branchId) return fail("invalid");
  const qtyMilli = parseQty(w.qty);
  if (qtyMilli === null || qtyMilli > MAX_BASE_MILLI) return fail("invalid");
  const { error } = await ctx.db.rpc("inventory_record_waste", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_item: w.itemId,
    p_qty_milli: qtyMilli,
    p_reason: w.reason,
    p_note: w.note,
    p_request_id: w.requestId,
  });
  return error ? dbFail(error, "waste.rpc") : ok(null);
}

/** Conteo físico: cada línea fija la existencia contada (puede ser 0). */
export async function recordCount(ctx: InvCtx, input: CountInput): Promise<InvResult<null>> {
  const c = parseCountInput(input);
  if (!c || !ctx.branchId) return fail("invalid");
  const lines = c.lines.map((l) => ({ item_id: l.itemId, counted_qty_milli: parseQtyOrZero(l.countedQty) as number }));
  const { error } = await ctx.db.rpc("inventory_record_count", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_lines: lines,
    p_request_id: c.requestId,
  });
  return error ? dbFail(error, "count.rpc") : ok(null);
}

/** Mínimo y par de un insumo en la sucursal (null quita el nivel). */
export async function setLevels(ctx: InvCtx, input: LevelsInput): Promise<InvResult<null>> {
  const l = parseLevelsInput(input);
  if (!l || !ctx.branchId) return fail("invalid");
  const { error } = await ctx.db.rpc("inventory_set_levels", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_item: l.itemId,
    p_min_milli: l.minQty === null ? null : parseQtyOrZero(l.minQty),
    p_par_milli: l.parQty === null ? null : parseQtyOrZero(l.parQty),
  });
  return error ? dbFail(error, "levels.rpc") : ok(null);
}

/** Activa o apaga el descuento por venta de la sucursal. */
export async function setConsume(ctx: InvCtx, enabled: boolean): Promise<InvResult<null>> {
  if (typeof enabled !== "boolean" || !ctx.branchId) return fail("invalid");
  const { error } = await ctx.db.rpc("inventory_set_consume", { p_org: ctx.orgId, p_branch: ctx.branchId, p_enabled: enabled });
  return error ? dbFail(error, "consume.rpc") : ok(null);
}

/** Reverso manual de lo descontado por una línea anulada (una vez por línea; el segundo intento es conflict). */
export async function reverseItem(ctx: InvCtx, input: ReverseInput): Promise<InvResult<null>> {
  const r = parseReverseInput(input);
  if (!r) return fail("invalid");
  const { error } = await ctx.db.rpc("inventory_reverse_item", {
    p_org: ctx.orgId,
    p_order_item: r.orderItemId,
    p_reason: r.reason,
    p_request_id: r.requestId,
  });
  return error ? dbFail(error, "reverse.rpc") : ok(null);
}

/** Lista de compras sugerida: par − existencia de lo que está en o bajo el mínimo. */
export async function loadShoppingList(ctx: InvCtx): Promise<InvResult<ShoppingRow[]>> {
  const stock = await loadStock(ctx);
  if (!stock.ok) return stock;
  const rows: ShoppingRow[] = [];
  for (const s of stock.data) {
    const buyMilli = suggestedBuyMilli(s.qtyMilli, s.minQtyMilli, s.parQtyMilli);
    if (buyMilli > 0) rows.push({ itemId: s.itemId, name: s.name, buyMilli, unitLabel: s.baseUnit });
  }
  return ok(rows);
}

// ------------------------------------------------------------ datos del costeo

/**
 * Todo lo que necesita la pantalla de costos y márgenes: productos con su IVA, grupos, secciones y
 * opciones del catálogo, precios por sección, insumos con su costo de hoy en la sucursal del
 * contexto, recetas, ajustes y metas por producto. Si una lectura falla, falla todo (no se
 * muestra un costo a medias).
 */
export async function loadCostingData(ctx: InvCtx): Promise<InvResult<CostingData>> {
  const [products, taxes, groups, sections, modifiers, links, prices, targets, items, recipes, settings] = await Promise.all([
    readAll<{
      id: string;
      category_id: string;
      tax_id: string;
      name: string;
      base_price_cents: number;
      active: boolean;
      sort_order: number;
    }>("costing.products", (from, to) =>
      ctx.db
        .from("products")
        .select("id, category_id, tax_id, name, base_price_cents, active, sort_order")
        .eq("org_id", ctx.orgId)
        .order("id")
        .range(from, to),
    ),
    readAll<{ id: string; rate_bps: number }>("costing.taxes", (from, to) =>
      ctx.db.from("taxes").select("id, rate_bps").eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
    readAll<{ id: string; name: string; min_select: number; max_select: number; sort_order: number; active: boolean }>(
      "costing.groups",
      (from, to) =>
        ctx.db
          .from("modifier_groups")
          .select("id, name, min_select, max_select, sort_order, active")
          .eq("org_id", ctx.orgId)
          .order("id")
          .range(from, to),
    ),
    readAll<{ id: string; group_id: string; name: string; sort_order: number }>("costing.sections", (from, to) =>
      ctx.db.from("modifier_sections").select("id, group_id, name, sort_order").eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
    readAll<{
      id: string;
      group_id: string;
      section_id: string | null;
      name: string;
      price_cents: number;
      sort_order: number;
      active: boolean;
    }>("costing.modifiers", (from, to) =>
      ctx.db
        .from("modifiers")
        .select("id, group_id, section_id, name, price_cents, sort_order, active")
        .eq("org_id", ctx.orgId)
        .order("id")
        .range(from, to),
    ),
    readAll<{ product_id: string; group_id: string; sort_order: number }>("costing.links", (from, to) =>
      ctx.db
        .from("product_modifier_groups")
        .select("product_id, group_id, sort_order")
        .eq("org_id", ctx.orgId)
        .order("product_id")
        .order("group_id")
        .range(from, to),
    ),
    readAll<{ product_id: string; group_id: string; section_id: string; price_cents: number }>("costing.prices", (from, to) =>
      ctx.db
        .from("section_prices")
        .select("product_id, group_id, section_id, price_cents")
        .eq("org_id", ctx.orgId)
        .order("product_id")
        .order("section_id")
        .range(from, to),
    ),
    readAll<{ product_id: string; target_cost_bps: number }>("costing.targets", (from, to) =>
      ctx.db
        .from("inventory_product_targets")
        .select("product_id, target_cost_bps")
        .eq("org_id", ctx.orgId)
        .order("product_id")
        .range(from, to),
    ),
    listItems(ctx),
    loadRecipes(ctx),
    loadSettings(ctx),
  ]);
  if (!products.ok) return products;
  if (!taxes.ok) return taxes;
  if (!groups.ok) return groups;
  if (!sections.ok) return sections;
  if (!modifiers.ok) return modifiers;
  if (!links.ok) return links;
  if (!prices.ok) return prices;
  if (!targets.ok) return targets;
  if (!items.ok) return items;
  if (!recipes.ok) return recipes;
  if (!settings.ok) return settings;

  const taxBps = new Map(taxes.data.map((t) => [t.id, t.rate_bps]));
  const sortedProducts: CostingProduct[] = [...products.data].sort(bySort).map((p) => ({
    id: p.id,
    name: p.name,
    categoryId: p.category_id,
    active: p.active,
    basePriceCents: p.base_price_cents,
    taxBps: taxBps.get(p.tax_id) ?? 0,
  }));
  const sortedGroups: CostingGroup[] = [...groups.data].sort(bySort).map((g) => ({
    id: g.id,
    name: g.name,
    minSelect: g.min_select,
    maxSelect: g.max_select,
    sortOrder: g.sort_order,
    active: g.active,
  }));
  const sortedSections: CostingSection[] = [...sections.data].sort(bySort).map((s) => ({
    id: s.id,
    groupId: s.group_id,
    name: s.name,
    sortOrder: s.sort_order,
  }));
  const sortedModifiers: CostingModifier[] = [...modifiers.data].sort(bySort).map((m) => ({
    id: m.id,
    groupId: m.group_id,
    sectionId: m.section_id ?? null,
    name: m.name,
    priceCents: m.price_cents,
    sortOrder: m.sort_order,
    active: m.active,
  }));
  const productGroups: ProductGroupLink[] = links.data.map((l) => ({
    productId: l.product_id,
    groupId: l.group_id,
    sortOrder: l.sort_order,
  }));
  const sectionPrices: SectionPriceRow[] = prices.data.map((p) => ({
    productId: p.product_id,
    groupId: p.group_id,
    sectionId: p.section_id,
    priceCents: p.price_cents,
  }));
  const productTargets: ProductTargetRow[] = targets.data.map((t) => ({
    productId: t.product_id,
    targetCostBps: t.target_cost_bps,
  }));

  return ok({
    products: sortedProducts,
    groups: sortedGroups,
    sections: sortedSections,
    modifiers: sortedModifiers,
    productGroups,
    sectionPrices,
    items: items.data,
    recipes: recipes.data,
    settings: settings.data,
    productTargets,
  });
}
