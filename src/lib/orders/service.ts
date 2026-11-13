import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPages } from "@/lib/catalog/paging";
import { fail, mapRpcError, ok, type OrderResult } from "./errors";

// Sin imports de servidor: un script o una prueba pueden usar estas funciones con cualquier
// cliente. Las escrituras llaman SOLO a las funciones de la base (los clientes no tienen
// privilegio de escribir en las tablas); las lecturas dependen del RLS (miembros activos).

export type OrderCtx = { db: SupabaseClient; orgId: string; branchId: string };

// ------------------------------------------------------------------ tipos de resultado

export type ShiftOpened = { shift_id: string };
export type CashMovementAdded = { movement_id: string };
/** Una fila del reparto de propinas congelado al cerrar; `membership_id` nulo = área sin presentes. */
export type ShiftTipShare = {
  area_id: string;
  area_name: string;
  share_bps: number;
  membership_id: string | null;
  amount_cents: number;
};
/** Resultado de `close_shift`: esperado, contado y diferencia por forma de pago, propinas y su reparto. */
export type ShiftClosed = {
  shift_id: string;
  expected_cash_cents: number;
  counted_cash_cents: number;
  difference_cents: number;
  expected_card_cents: number;
  counted_card_cents: number;
  difference_card_cents: number;
  expected_transfer_cents: number;
  counted_transfer_cents: number;
  difference_transfer_cents: number;
  tips_cents: number;
  tip_shares: ShiftTipShare[];
};
/** `existing`: ya había una cuenta abierta en esa mesa y se devuelve esa misma. */
export type OrderOpened = {
  order_id: string;
  version: number;
  table_id: string | null;
  takeout_number: number | null;
  existing: boolean;
};
/** Resultado de agregar, editar, quitar o anular una línea: nueva versión y totales. */
export type LineChange = {
  item_id: string;
  version: number;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
};
export type KitchenTicket = {
  round: number;
  version: number;
  sent_at: string;
  items: {
    item_id: string;
    name: string;
    qty: number;
    note: string | null;
    modifiers: { name: string; section_name: string | null }[];
  }[];
};
export type OrderCancelled = {
  order_id: string;
  version: number;
  status: "cancelled";
  voided_items: number;
};

export type DiningTable = { id: string; name: string; sort_order: number };
export type CashMovement = {
  id: string;
  kind: "in" | "out";
  amount_cents: number;
  reason: string;
  created_by: string;
  created_at: string;
};
export type OpenShift = {
  id: string;
  opened_by: string;
  opened_at: string;
  opening_cash_cents: number;
  movements: CashMovement[];
};
export type OpenOrderRow = {
  id: string;
  kind: "dine_in" | "takeout";
  table_id: string | null;
  takeout_number: number | null;
  customer_name: string | null;
  /** Nombre de la mesa de una cuenta de mesa (aunque ya esté oculta); null si es para llevar. */
  table_name: string | null;
  version: number;
  total_cents: number;
  opened_at: string;
};
export type OrderLineModifier = {
  id: string;
  item_id: string;
  modifier_id: string;
  name_snapshot: string;
  section_name_snapshot: string | null;
  price_cents: number;
};
export type OrderLine = {
  id: string;
  product_id: string;
  name_snapshot: string;
  base_price_cents: number;
  tax_rate_bps: number;
  tax_kind: "rate" | "exempt";
  qty: number;
  note: string | null;
  status: "active" | "void";
  round: number | null;
  sent_at: string | null;
  line_total_cents: number;
  tax_cents: number;
  void_reason: string | null;
  voided_at: string | null;
  created_at: string;
  modifiers: OrderLineModifier[];
};
export type OrderDetail = {
  id: string;
  shift_id: string;
  kind: "dine_in" | "takeout";
  table_id: string | null;
  takeout_number: number | null;
  customer_name: string | null;
  status: "open" | "cancelled" | "closed";
  version: number;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  opened_by: string;
  opened_at: string;
  cancel_reason: string | null;
  lines: OrderLine[];
};

export type MenuCategory = { id: string; name: string; sort_order: number; image_path: string | null };
export type MenuModifier = {
  id: string;
  name: string;
  section_id: string | null;
  price_cents: number;
  sort_order: number;
};
export type MenuSection = { id: string; name: string; sort_order: number };
export type MenuGroup = {
  id: string;
  name: string;
  min_select: number;
  max_select: number;
  sort_order: number;
  sections: MenuSection[];
  modifiers: MenuModifier[];
};
export type MenuProduct = {
  id: string;
  category_id: string;
  name: string;
  base_price_cents: number;
  image_path: string | null;
  tax: { kind: "rate" | "exempt"; rate_bps: number };
  groups: MenuGroup[];
  /** section_id -> precio en centavos (la forma de `ProductPricing.sectionPrices`). */
  section_prices: Record<string, number>;
};
export type Menu = { categories: MenuCategory[]; products: MenuProduct[] };

// ------------------------------------------------------------------ ayudantes

/** Llama a una función de la base. Nunca se filtra el mensaje: solo la llave de error. */
async function rpc<T>(
  ctx: OrderCtx,
  fn: string,
  args: Record<string, unknown>,
): Promise<OrderResult<T>> {
  const { data, error } = await ctx.db.rpc(fn, args);
  if (error) {
    const key = mapRpcError(error);
    if (key === "failed") console.error("cuentas: error de base", fn, error.code || "sin codigo");
    return fail(key);
  }
  if (data === null || data === undefined) return fail("failed");
  return ok(data as T);
}

/** Todas las filas por páginas (ver `fetchAllPages`); `page` debe traer un orden ÚNICO. */
async function readAll<T>(
  where: string,
  page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>,
): Promise<OrderResult<T[]>> {
  const r = await fetchAllPages<T>(page as never);
  if (r.ok) return ok(r.data);
  const code = (r.error as { code?: string } | null | undefined)?.code;
  const key = mapRpcError(r.error as { code?: string; message?: string } | null);
  if (key === "failed") console.error("cuentas: error de lectura", where, code || "sin codigo");
  return fail(key);
}

// ------------------------------------------------------------------ turnos

export const openShift = (ctx: OrderCtx, openingCashCents: number) =>
  rpc<ShiftOpened>(ctx, "open_shift", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_opening_cash_cents: openingCashCents,
  });

/**
 * Corte del turno: lo contado en efectivo, terminal y transferencia, la nota y las membresías
 * presentes para el reparto de propinas (la base las ignora si el negocio guarda las propinas).
 */
export const closeShift = (
  ctx: OrderCtx,
  shiftId: string,
  counted: { cashCents: number; cardCents: number; transferCents: number },
  note: string | null,
  tipMembers: string[],
) =>
  rpc<ShiftClosed>(ctx, "close_shift", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_shift: shiftId,
    p_counted_cash_cents: counted.cashCents,
    p_counted_card_cents: counted.cardCents,
    p_counted_transfer_cents: counted.transferCents,
    p_note: note,
    p_tip_members: tipMembers,
  });

export const addCashMovement = (
  ctx: OrderCtx,
  shiftId: string,
  kind: "in" | "out",
  amountCents: number,
  reason: string,
) =>
  rpc<CashMovementAdded>(ctx, "add_cash_movement", {
    p_org: ctx.orgId,
    p_shift: shiftId,
    p_kind: kind,
    p_amount_cents: amountCents,
    p_reason: reason,
  });

// ------------------------------------------------------------------ cuentas

export const openOrder = (
  ctx: OrderCtx,
  input: { kind: "dine_in" | "takeout"; tableId: string | null; customerName: string | null },
) =>
  rpc<OrderOpened>(ctx, "open_order", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_kind: input.kind,
    p_table: input.tableId,
    p_customer_name: input.customerName,
  });

export const addItem = (
  ctx: OrderCtx,
  input: {
    orderId: string;
    expectedVersion: number;
    productId: string;
    qty: number;
    note: string | null;
    modifierIds: string[];
  },
) =>
  rpc<LineChange>(ctx, "add_item", {
    p_org: ctx.orgId,
    p_order: input.orderId,
    p_expected_version: input.expectedVersion,
    p_product: input.productId,
    p_qty: input.qty,
    p_note: input.note,
    p_modifier_ids: input.modifierIds,
  });

/** `modifierIds` es la selección FINAL de la línea (no un cambio). */
export const updateItem = (
  ctx: OrderCtx,
  input: {
    orderId: string;
    itemId: string;
    expectedVersion: number;
    qty: number;
    note: string | null;
    modifierIds: string[];
  },
) =>
  rpc<LineChange>(ctx, "update_item", {
    p_org: ctx.orgId,
    p_order: input.orderId,
    p_item: input.itemId,
    p_expected_version: input.expectedVersion,
    p_qty: input.qty,
    p_note: input.note,
    p_modifier_ids: input.modifierIds,
  });

export const removeItem = (
  ctx: OrderCtx,
  input: { orderId: string; itemId: string; expectedVersion: number },
) =>
  rpc<LineChange>(ctx, "remove_item", {
    p_org: ctx.orgId,
    p_order: input.orderId,
    p_item: input.itemId,
    p_expected_version: input.expectedVersion,
  });

export const sendToKitchen = (ctx: OrderCtx, orderId: string, expectedVersion: number) =>
  rpc<KitchenTicket>(ctx, "send_to_kitchen", {
    p_org: ctx.orgId,
    p_order: orderId,
    p_expected_version: expectedVersion,
  });

export const voidItem = (
  ctx: OrderCtx,
  input: {
    orderId: string;
    itemId: string;
    expectedVersion: number;
    reason: string;
    authorizationId: string | null;
  },
) =>
  rpc<LineChange>(ctx, "void_item", {
    p_org: ctx.orgId,
    p_order: input.orderId,
    p_item: input.itemId,
    p_expected_version: input.expectedVersion,
    p_reason: input.reason,
    p_authorization: input.authorizationId,
  });

export const cancelOrder = (
  ctx: OrderCtx,
  input: {
    orderId: string;
    expectedVersion: number;
    reason: string;
    authorizationId: string | null;
  },
) =>
  rpc<OrderCancelled>(ctx, "cancel_order", {
    p_org: ctx.orgId,
    p_order: input.orderId,
    p_expected_version: input.expectedVersion,
    p_reason: input.reason,
    p_authorization: input.authorizationId,
  });

// ------------------------------------------------------------------ lecturas

/** Mesas activas de la sucursal, en su orden. */
export function listTables(ctx: OrderCtx): Promise<OrderResult<DiningTable[]>> {
  return readAll<DiningTable>("dining_tables", (from, to) =>
    ctx.db
      .from("dining_tables")
      .select("id, name, sort_order")
      .eq("org_id", ctx.orgId)
      .eq("branch_id", ctx.branchId)
      .eq("active", true)
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
}

/** El turno abierto de la sucursal con sus movimientos de efectivo, o null si no hay. */
export async function getOpenShift(ctx: OrderCtx): Promise<OrderResult<OpenShift | null>> {
  const { data, error } = await ctx.db
    .from("shifts")
    .select("id, opened_by, opened_at, opening_cash_cents")
    .eq("org_id", ctx.orgId)
    .eq("branch_id", ctx.branchId)
    .eq("status", "open")
    .maybeSingle();
  if (error) {
    const key = mapRpcError(error);
    if (key === "failed") console.error("cuentas: error de lectura", "shifts", error.code || "sin codigo");
    return fail(key);
  }
  if (!data) return ok(null);
  const shift = data as Omit<OpenShift, "movements">;
  const moves = await readAll<CashMovement>("cash_movements", (from, to) =>
    ctx.db
      .from("cash_movements")
      .select("id, kind, amount_cents, reason, created_by, created_at")
      .eq("org_id", ctx.orgId)
      .eq("shift_id", shift.id)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (!moves.ok) return moves;
  return ok({ ...shift, movements: moves.data });
}

/** Cuentas abiertas de la sucursal, de la más antigua a la más reciente. */
const IN_CHUNK = 100; // ids por consulta `in`: mantiene corta la URL

/**
 * Cuentas abiertas de la sucursal. Cada cuenta de mesa trae el nombre de su mesa, también si
 * la mesa ya se ocultó con la cuenta abierta (`listTables` solo trae las activas).
 */
export async function listOpenOrders(ctx: OrderCtx): Promise<OrderResult<OpenOrderRow[]>> {
  const orders = await readAll<Omit<OpenOrderRow, "table_name">>("orders", (from, to) =>
    ctx.db
      .from("orders")
      .select("id, kind, table_id, takeout_number, customer_name, version, total_cents, opened_at")
      .eq("org_id", ctx.orgId)
      .eq("branch_id", ctx.branchId)
      .eq("status", "open")
      .order("opened_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (!orders.ok) return orders;

  const tableIds = [...new Set(orders.data.map((o) => o.table_id).filter((id): id is string => id !== null))];
  const names = new Map<string, string>();
  for (let i = 0; i < tableIds.length; i += IN_CHUNK) {
    const chunk = tableIds.slice(i, i + IN_CHUNK);
    const rows = await readAll<{ id: string; name: string }>("dining_tables", (from, to) =>
      ctx.db
        .from("dining_tables")
        .select("id, name")
        .eq("org_id", ctx.orgId)
        .eq("branch_id", ctx.branchId)
        .in("id", chunk)
        .order("id", { ascending: true })
        .range(from, to),
    );
    if (!rows.ok) return rows;
    for (const r of rows.data) names.set(r.id, r.name);
  }
  return ok(orders.data.map((o) => ({ ...o, table_name: o.table_id ? (names.get(o.table_id) ?? null) : null })));
}

/** Una cuenta de la sucursal con TODAS sus líneas (también las anuladas) y las opciones de cada una. */
export async function getOrder(ctx: OrderCtx, orderId: string): Promise<OrderResult<OrderDetail>> {
  const { data, error } = await ctx.db
    .from("orders")
    .select(
      "id, shift_id, kind, table_id, takeout_number, customer_name, status, version, subtotal_cents, tax_cents, total_cents, opened_by, opened_at, cancel_reason",
    )
    .eq("org_id", ctx.orgId)
    .eq("branch_id", ctx.branchId)
    .eq("id", orderId)
    .maybeSingle();
  if (error) {
    const key = mapRpcError(error);
    if (key === "failed") console.error("cuentas: error de lectura", "orders", error.code || "sin codigo");
    return fail(key);
  }
  if (!data) return fail("not_found");
  const order = data as Omit<OrderDetail, "lines">;

  const lines = await readAll<Omit<OrderLine, "modifiers">>("order_items", (from, to) =>
    ctx.db
      .from("order_items")
      .select(
        "id, product_id, name_snapshot, base_price_cents, tax_rate_bps, tax_kind, qty, note, status, round, sent_at, line_total_cents, tax_cents, void_reason, voided_at, created_at",
      )
      .eq("org_id", ctx.orgId)
      .eq("order_id", orderId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (!lines.ok) return lines;

  const byItem = new Map<string, OrderLineModifier[]>();
  const ids = lines.data.map((l) => l.id);
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const chunk = ids.slice(i, i + IN_CHUNK);
    const mods = await readAll<OrderLineModifier>("order_item_modifiers", (from, to) =>
      ctx.db
        .from("order_item_modifiers")
        .select("id, item_id, modifier_id, name_snapshot, section_name_snapshot, price_cents")
        .eq("org_id", ctx.orgId)
        .in("item_id", chunk)
        .order("id", { ascending: true })
        .range(from, to),
    );
    if (!mods.ok) return mods;
    for (const m of mods.data) {
      const list = byItem.get(m.item_id) ?? [];
      list.push(m);
      byItem.set(m.item_id, list);
    }
  }
  return ok({
    ...order,
    lines: lines.data.map((l) => ({ ...l, modifiers: byItem.get(l.id) ?? [] })),
  });
}

type ProductRow = {
  id: string;
  category_id: string;
  tax_id: string;
  name: string;
  base_price_cents: number;
  image_path: string | null;
  sort_order: number;
};
type GroupRow = { id: string; name: string; min_select: number; max_select: number; sort_order: number };
type LinkRow = { product_id: string; group_id: string; sort_order: number };
type SectionRow = { id: string; group_id: string; name: string; sort_order: number };
type ModifierRow = MenuModifier & { group_id: string };
type PriceRow = { product_id: string; section_id: string; price_cents: number };
type TaxRow = { id: string; kind: "rate" | "exempt"; rate_bps: number };

/**
 * Lo que necesita el configurador de productos: categorías y productos activos (los de una
 * categoría inactiva no se ofrecen), con su impuesto, sus grupos de opciones (secciones y
 * opciones ACTIVAS) y los precios por sección. Todo serializable.
 */
export async function getMenu(ctx: OrderCtx): Promise<OrderResult<Menu>> {
  const org = ctx.orgId;
  const [cats, prods, taxes, links, groups, sections, mods, prices] = await Promise.all([
    readAll<MenuCategory>("categories", (from, to) =>
      ctx.db
        .from("categories")
        .select("id, name, sort_order, image_path")
        .eq("org_id", org)
        .eq("active", true)
        .order("sort_order", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    readAll<ProductRow>("products", (from, to) =>
      ctx.db
        .from("products")
        .select("id, category_id, tax_id, name, base_price_cents, image_path, sort_order")
        .eq("org_id", org)
        .eq("active", true)
        .order("sort_order", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    readAll<TaxRow>("taxes", (from, to) =>
      ctx.db.from("taxes").select("id, kind, rate_bps").eq("org_id", org).order("id").range(from, to),
    ),
    readAll<LinkRow>("product_modifier_groups", (from, to) =>
      ctx.db
        .from("product_modifier_groups")
        .select("product_id, group_id, sort_order")
        .eq("org_id", org)
        .order("product_id")
        .order("group_id")
        .range(from, to),
    ),
    readAll<GroupRow>("modifier_groups", (from, to) =>
      ctx.db
        .from("modifier_groups")
        .select("id, name, min_select, max_select, sort_order")
        .eq("org_id", org)
        .order("id")
        .range(from, to),
    ),
    readAll<SectionRow>("modifier_sections", (from, to) =>
      ctx.db
        .from("modifier_sections")
        .select("id, group_id, name, sort_order")
        .eq("org_id", org)
        .order("id")
        .range(from, to),
    ),
    readAll<ModifierRow>("modifiers", (from, to) =>
      ctx.db
        .from("modifiers")
        .select("id, group_id, section_id, name, price_cents, sort_order")
        .eq("org_id", org)
        .eq("active", true)
        .order("id")
        .range(from, to),
    ),
    readAll<PriceRow>("section_prices", (from, to) =>
      ctx.db
        .from("section_prices")
        .select("product_id, section_id, price_cents")
        .eq("org_id", org)
        .order("product_id")
        .order("section_id")
        .range(from, to),
    ),
  ]);
  for (const r of [cats, prods, taxes, links, groups, sections, mods, prices]) {
    if (!r.ok) return fail(r.error);
  }
  if (!cats.ok || !prods.ok || !taxes.ok || !links.ok || !groups.ok || !sections.ok || !mods.ok || !prices.ok) {
    return fail("failed");
  }

  const byOrder = <T extends { sort_order: number; id: string }>(a: T, b: T) =>
    a.sort_order - b.sort_order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  const taxOf = new Map(taxes.data.map((t) => [t.id, t]));
  const groupOf = new Map(groups.data.map((g) => [g.id, g]));
  const sectionsOf = new Map<string, MenuSection[]>();
  for (const s of [...sections.data].sort(byOrder)) {
    const list = sectionsOf.get(s.group_id) ?? [];
    list.push({ id: s.id, name: s.name, sort_order: s.sort_order });
    sectionsOf.set(s.group_id, list);
  }
  const modsOf = new Map<string, MenuModifier[]>();
  for (const m of [...mods.data].sort(byOrder)) {
    const list = modsOf.get(m.group_id) ?? [];
    list.push({
      id: m.id,
      name: m.name,
      section_id: m.section_id,
      price_cents: m.price_cents,
      sort_order: m.sort_order,
    });
    modsOf.set(m.group_id, list);
  }
  const linksOf = new Map<string, LinkRow[]>();
  for (const l of links.data) {
    const list = linksOf.get(l.product_id) ?? [];
    list.push(l);
    linksOf.set(l.product_id, list);
  }
  const pricesOf = new Map<string, Record<string, number>>();
  for (const p of prices.data) {
    const rec = pricesOf.get(p.product_id) ?? {};
    rec[p.section_id] = p.price_cents;
    pricesOf.set(p.product_id, rec);
  }

  const categories = [...cats.data].sort(byOrder);
  const active = new Set(categories.map((c) => c.id));
  const products: MenuProduct[] = [];
  for (const p of [...prods.data].sort(byOrder)) {
    if (!active.has(p.category_id)) continue;
    const tax = taxOf.get(p.tax_id);
    if (!tax) continue; // imposible por la clave foránea; no se ofrece un producto sin impuesto
    const productGroups: MenuGroup[] = [];
    const own = [...(linksOf.get(p.id) ?? [])].sort(
      (a, b) => a.sort_order - b.sort_order || (a.group_id < b.group_id ? -1 : 1),
    );
    for (const link of own) {
      const g = groupOf.get(link.group_id);
      if (!g) continue;
      productGroups.push({
        id: g.id,
        name: g.name,
        min_select: g.min_select,
        max_select: g.max_select,
        sort_order: link.sort_order,
        sections: sectionsOf.get(g.id) ?? [],
        modifiers: modsOf.get(g.id) ?? [],
      });
    }
    products.push({
      id: p.id,
      category_id: p.category_id,
      name: p.name,
      base_price_cents: p.base_price_cents,
      image_path: p.image_path,
      tax: { kind: tax.kind, rate_bps: tax.rate_bps },
      groups: productGroups,
      section_prices: pricesOf.get(p.id) ?? {},
    });
  }
  return ok({ categories, products });
}
