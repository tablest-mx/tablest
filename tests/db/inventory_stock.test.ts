import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { addOk, payCash } from "./helpers/orders";
import { unlockStaff } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";

/**
 * Inventario, Etapa 2 (0054): libro mayor `inventory_movements`, compras con costo promedio,
 * disparador de consumo al enviar a cocina (que nunca frena una venta), mermas, conteos,
 * reverso manual, interruptor por sucursal y existencias.
 */

const env = loadLocalEnv();
const admin = adminClient();

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let waiter: OrgMember;
const users: string[] = [];

/** Sucursal con turno abierto y descuento por venta activado (consumo). */
let shop = "";
/** Sucursal con turno abierto SIN activar. */
let quiet = "";
let table = "";
const it_ = {} as Record<
  "tortilla" | "queso" | "charola" | "plato" | "nopales" | "chorizo" | "crema" | "bolillo" | "sal" | "jitomate",
  string
>;
let itemB = "";
const cat = {} as Record<"quesarina" | "pambazo" | "bebida" | "sope" | "nopales" | "chorizoExtra" | "crema", string>;

let pinSeq = 78000;
async function pinEmployee(org: OrgWithOwner, role: "cashier" | "waiter" | "cook"): Promise<SupabaseClient> {
  const pin = String(pinSeq++);
  const res = await createStaff(org.client, admin, { orgId: org.orgId, role, displayName: `Inv2 ${pin}`, pin });
  if (!res.ok) throw new Error(`alta: ${res.error}`);
  const { data } = await admin.from("memberships").select("user_id").eq("id", res.membershipId).single<{ user_id: string }>();
  if (data) users.push(data.user_id);
  const s = anonClient();
  const u = await unlockStaff(admin, s, { orgId: org.orgId }, res.membershipId, pin);
  if (!u.ok) throw new Error(`PIN: ${u.reason}`);
  return s;
}

async function forceGrant(orgId: string, role: string, key: string): Promise<void> {
  await pg.query("begin");
  try {
    await pg.query("set local session_replication_role = replica");
    await pg.query(
      "insert into public.role_permissions (org_id, role, permission_key) values ($1, $2, $3) on conflict do nothing",
      [orgId, role, key],
    );
    await pg.query("commit");
  } catch (e) {
    await pg.query("rollback");
    throw e;
  }
}

const idOf = async (sql: string, params: unknown[]) => (await pg.query<{ id: string }>(sql, params)).rows[0].id;

const newItem = (orgId: string, name: string, unit = "g") =>
  idOf(
    `insert into public.inventory_items (org_id, name, base_unit, purchase_label, purchase_factor)
     values ($1, $2, $3, 'kg', 1000) returning id`,
    [orgId, name, unit],
  );

async function rpcOk<T = Record<string, unknown>>(client: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const res = await client.rpc(fn, args);
  if (res.error) throw new Error(`${fn}: ${res.error.message}`);
  return res.data as T;
}

async function newBranch(name: string): Promise<string> {
  const branch = await idOf("insert into public.branches (org_id, name) values ($1, $2) returning id", [
    a.orgId,
    `${name} ${randomUUID().slice(0, 6)}`,
  ]);
  await rpcOk(a.client, "open_shift", { p_org: a.orgId, p_branch: branch, p_opening_cash_cents: 50000 });
  return branch;
}

type Ord = { orderId: string; version: number; branch: string };

async function openOrder(branch: string, kind: "takeout" | "dine_in" = "takeout"): Promise<Ord> {
  const res = await rpcOk<{ order_id: string; version: number }>(a.client, "open_order", {
    p_org: a.orgId,
    p_branch: branch,
    p_kind: kind,
    p_table: kind === "dine_in" ? table : null,
    p_customer_name: null,
  });
  return { orderId: res.order_id, version: res.version, branch };
}

const add = async (o: Ord, product: string, qty: number, mods: string[]) => (await addOk(a.orgId, a.client, o, product, qty, mods)).item_id;

async function send(o: Ord, client: SupabaseClient = a.client) {
  const res = await client.rpc("send_to_kitchen", { p_org: a.orgId, p_order: o.orderId, p_expected_version: o.version });
  if (!res.error) o.version = (res.data as { version: number }).version;
  return res;
}

const quote = (branch: string, item: string, cost: number) =>
  rpcOk(a.client, "inventory_quote_price", {
    p_org: a.orgId,
    p_branch: branch,
    p_item: item,
    p_cost_cc: cost,
    p_source: "quote",
    p_note: null,
    p_request_id: randomUUID(),
  });

type Mv = { item: string; kind: string; qty: number; unit: number | null; cost: string | null };

async function movementsOf(line: string): Promise<Mv[]> {
  const { rows } = await pg.query<Mv>(
    `select item_id as item, kind, qty_delta_milli::float8 as qty, unit_cost_cc::float8 as unit, cost_cc::text as cost
       from public.inventory_movements where order_item_id = $1 order by kind, item_id`,
    [line],
  );
  return rows;
}

const sortMv = (rows: Mv[]) => [...rows].sort((x, y) => (x.kind + x.item).localeCompare(y.kind + y.item));
const sale = (item: string, qty: number, unit: number, cost: string): Mv => ({ item, kind: "sale", qty, unit, cost });

const failuresOf = async (line: string) =>
  (await pg.query<{ n: number }>("select count(*)::int as n from public.inventory_failures where order_item_id = $1", [line])).rows[0].n;

const movementCount = async (branch: string) =>
  (await pg.query<{ n: number }>("select count(*)::int as n from public.inventory_movements where branch_id = $1", [branch])).rows[0]
    .n;

const purchase = (
  client: SupabaseClient,
  args: Partial<{ org: unknown; branch: unknown; supplier: unknown; reference: unknown; lines: unknown; request: unknown }> = {},
) =>
  client.rpc("inventory_record_purchase", {
    p_org: "org" in args ? args.org : a.orgId,
    p_branch: "branch" in args ? args.branch : shop,
    p_supplier: "supplier" in args ? args.supplier : null,
    p_reference: "reference" in args ? args.reference : null,
    p_lines: "lines" in args ? args.lines : [],
    p_request_id: "request" in args ? args.request : randomUUID(),
  });

const waste = (
  client: SupabaseClient,
  args: Partial<{ org: unknown; branch: unknown; item: unknown; qty: unknown; reason: unknown; note: unknown; request: unknown }> = {},
) =>
  client.rpc("inventory_record_waste", {
    p_org: "org" in args ? args.org : a.orgId,
    p_branch: "branch" in args ? args.branch : shop,
    p_item: "item" in args ? args.item : it_.jitomate,
    p_qty_milli: "qty" in args ? args.qty : 1000,
    p_reason: "reason" in args ? args.reason : "se_quemo",
    p_note: "note" in args ? args.note : null,
    p_request_id: "request" in args ? args.request : randomUUID(),
  });

const count = (
  client: SupabaseClient,
  args: Partial<{ org: unknown; branch: unknown; lines: unknown; request: unknown }> = {},
) =>
  client.rpc("inventory_record_count", {
    p_org: "org" in args ? args.org : a.orgId,
    p_branch: "branch" in args ? args.branch : shop,
    p_lines: "lines" in args ? args.lines : [],
    p_request_id: "request" in args ? args.request : randomUUID(),
  });

const reverse = (client: SupabaseClient, line: unknown, reason: unknown, request: unknown = randomUUID(), org: unknown = a.orgId) =>
  client.rpc("inventory_reverse_item", { p_org: org, p_order_item: line, p_reason: reason, p_request_id: request });

type StockRow = {
  item_id: string;
  name: string;
  qty_milli: number;
  avg_cost_cc: number | null;
  last_cost_cc: number | null;
  min_qty_milli: number | null;
  par_qty_milli: number | null;
  value_cc: number | null;
  negative: boolean;
  low: boolean;
};

async function stockOf(branch: string, item: string): Promise<StockRow> {
  const rows = await rpcOk<StockRow[]>(a.client, "inventory_stock", { p_org: a.orgId, p_branch: branch });
  const row = rows.find((r) => r.item_id === item);
  if (!row) throw new Error(`sin existencia de ${item}`);
  return row;
}

const onHand = async (branch: string, item: string) => (await stockOf(branch, item)).qty_milli;

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Existencias A ${run}`);
  b = await createOrgWithOwner(`Existencias B ${run}`);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  users.push(a.userId, b.userId, manager.userId, cashier.userId, waiter.userId);

  // Catálogo con la forma de Mary Kekas.
  const category = await idOf("insert into public.categories (org_id, name) values ($1, 'Antojitos') returning id", [a.orgId]);
  const product = (name: string, price: number) =>
    idOf(
      `insert into public.products (org_id, category_id, tax_id, name, base_price_cents)
       select $1, $2, t.id, $3, $4 from public.taxes t where t.org_id = $1 and t.name = 'IVA 16 %' returning id`,
      [a.orgId, category, name, price],
    );
  cat.quesarina = await product("Quesarina", 4000);
  cat.pambazo = await product("Pambazo", 5000);
  cat.bebida = await product("Agua de jamaica", 3500);
  cat.sope = await product("Sope", 3000);
  const group = (name: string, min: number, max: number) =>
    idOf("insert into public.modifier_groups (org_id, name, min_select, max_select) values ($1, $2, $3, $4) returning id", [
      a.orgId,
      name,
      min,
      max,
    ]);
  const guisado = await group("Guisado", 1, 1);
  const extra = await group("Guisado extra", 0, 10);
  const complementos = await group("Complementos", 0, 5);
  const opt = (g: string, name: string) =>
    idOf("insert into public.modifiers (org_id, group_id, name, price_cents) values ($1, $2, $3, 0) returning id", [a.orgId, g, name]);
  cat.nopales = await opt(guisado, "Nopales");
  cat.chorizoExtra = await opt(extra, "Chorizo extra");
  cat.crema = await opt(complementos, "Crema");
  for (const [p, g, s] of [
    [cat.quesarina, guisado, 1],
    [cat.quesarina, extra, 2],
    [cat.quesarina, complementos, 3],
    [cat.pambazo, guisado, 1],
  ] as const) {
    await pg.query("insert into public.product_modifier_groups (org_id, product_id, group_id, sort_order) values ($1, $2, $3, $4)", [
      a.orgId,
      p,
      g,
      s,
    ]);
  }

  it_.tortilla = await newItem(a.orgId, "Tortilla", "pza");
  it_.queso = await newItem(a.orgId, "Queso");
  it_.charola = await newItem(a.orgId, "Charola", "pza");
  it_.plato = await newItem(a.orgId, "Plato", "pza");
  it_.nopales = await newItem(a.orgId, "Nopales");
  it_.chorizo = await newItem(a.orgId, "Chorizo");
  it_.crema = await newItem(a.orgId, "Crema");
  it_.bolillo = await newItem(a.orgId, "Bolillo", "pza");
  it_.sal = await newItem(a.orgId, "Sal");
  it_.jitomate = await newItem(a.orgId, "Jitomate");
  itemB = await newItem(b.orgId, "Queso B");

  const recipe = (p: string, item: string, qty: number, appliesTo = "all") =>
    pg.query("insert into public.recipe_lines (org_id, product_id, item_id, qty_milli, applies_to) values ($1, $2, $3, $4, $5)", [
      a.orgId,
      p,
      item,
      qty,
      appliesTo,
    ]);
  await recipe(cat.quesarina, it_.tortilla, 1000);
  await recipe(cat.quesarina, it_.queso, 40000);
  await recipe(cat.quesarina, it_.charola, 1000, "takeout");
  await recipe(cat.quesarina, it_.plato, 1000, "dine_in");
  await recipe(cat.pambazo, it_.bolillo, 1000);
  await recipe(cat.sope, it_.tortilla, 1000);
  await recipe(cat.sope, it_.sal, 2000); // la sal no tiene costo: falla capturada
  const consumption = (m: string, item: string, qty: number) =>
    pg.query("insert into public.modifier_consumption (org_id, modifier_id, item_id, qty_milli) values ($1, $2, $3, $4)", [
      a.orgId,
      m,
      item,
      qty,
    ]);
  await consumption(cat.nopales, it_.nopales, 90000);
  await consumption(cat.chorizoExtra, it_.chorizo, 45001);
  await consumption(cat.crema, it_.crema, 15000);
  const portion = (p: string, g: string, bps: number) =>
    pg.query("insert into public.product_portion (org_id, product_id, group_id, factor_bps) values ($1, $2, $3, $4)", [
      a.orgId,
      p,
      g,
      bps,
    ]);
  await portion(cat.quesarina, guisado, 15000);
  await portion(cat.quesarina, extra, 5000);
  await portion(cat.pambazo, guisado, 20000); // el reemplazo NO lleva factor
  await pg.query(
    "insert into public.modifier_product_override (org_id, product_id, modifier_id, item_id, qty_milli) values ($1, $2, $3, $4, 100000)",
    [a.orgId, cat.pambazo, cat.nopales, it_.nopales],
  );

  shop = await newBranch("Consumo");
  quiet = await newBranch("Sin activar");
  table = await idOf("insert into public.dining_tables (org_id, branch_id, name, sort_order) values ($1, $2, 'Mesa inv', 1) returning id", [
    a.orgId,
    shop,
  ]);
  for (const [item, cost] of [
    [it_.tortilla, 150],
    [it_.charola, 250],
    [it_.plato, 100],
    [it_.nopales, 320],
    [it_.chorizo, 337],
    [it_.crema, 90],
    [it_.bolillo, 500],
    [it_.jitomate, 200],
  ] as const) {
    await quote(shop, item, cost);
    await quote(quiet, item, cost);
  }
  // Queso: 10 kg por $1,200 ⇒ 1200 cc/g de promedio; luego una cotización de 1500 que NO
  // cambia el promedio (la venta usa el promedio, no el último costo).
  await rpcOk(a.client, "inventory_record_purchase", {
    p_org: a.orgId,
    p_branch: shop,
    p_supplier: "Quesería",
    p_reference: null,
    p_lines: [{ item_id: it_.queso, qty_milli: 10_000_000, cost_cents: 120000 }],
    p_request_id: randomUUID(),
  });
  await quote(shop, it_.queso, 1500);
  await rpcOk(a.client, "inventory_set_consume", { p_org: a.orgId, p_branch: shop, p_enabled: true });
}, 180_000);

afterAll(async () => {
  try {
    await cleanup([a, b].filter(Boolean).map((o) => o.orgId), users);
  } finally {
    await pg?.end();
  }
}, 60_000);

describe("interruptor por sucursal (consume_enabled)", () => {
  it("sin activar, enviar una línea no crea movimientos; set_consume prende y apaga", async () => {
    const o = await openOrder(quiet);
    const line = await add(o, cat.quesarina, 1, [cat.nopales]);
    const sent = await send(o);
    expect(sent.error, sent.error?.message).toBeNull();
    expect(await movementsOf(line)).toEqual([]);
    expect(await movementCount(quiet)).toBe(0);

    const on = await rpcOk<{ consume_enabled: boolean; started_at: string | null }>(manager.client, "inventory_set_consume", {
      p_org: a.orgId,
      p_branch: quiet,
      p_enabled: true,
    });
    expect(on.consume_enabled).toBe(true);
    expect(on.started_at).not.toBeNull();
    const off = await rpcOk<{ consume_enabled: boolean }>(a.client, "inventory_set_consume", {
      p_org: a.orgId,
      p_branch: quiet,
      p_enabled: false,
    });
    expect(off.consume_enabled).toBe(false);
    const o2 = await openOrder(quiet);
    const line2 = await add(o2, cat.quesarina, 1, [cat.nopales]);
    expect((await send(o2)).error).toBeNull();
    expect(await movementsOf(line2)).toEqual([]);
  });
});

describe("disparador de consumo al enviar", () => {
  it("fórmula: receta por tipo de cuenta, opciones × factor de porción por grupo, reemplazo sin factor, redondeo único", async () => {
    const o = await openOrder(shop);
    const l1 = await add(o, cat.quesarina, 2, [cat.nopales, cat.chorizoExtra, cat.crema]);
    const l2 = await add(o, cat.pambazo, 1, [cat.nopales]);
    const sent = await send(o);
    expect(sent.error, sent.error?.message).toBeNull();

    expect(await movementsOf(l1)).toEqual(
      sortMv([
        sale(it_.tortilla, -2000, 150, "-300.000"),
        sale(it_.queso, -80000, 1200, "-96000.000"), // promedio (1200), no el último costo (1500)
        sale(it_.charola, -2000, 250, "-500.000"), // solo para llevar
        sale(it_.nopales, -270000, 320, "-86400.000"), // 90 g × 1.5 × 2
        sale(it_.chorizo, -45001, 337, "-15165.337"), // 45.001 g × 0.5 × 2 = 45.001 g (un solo redondeo); costo exacto
        sale(it_.crema, -30000, 90, "-2700.000"), // complemento sin factor
      ]),
    );
    expect(await movementsOf(l2)).toEqual(
      sortMv([
        sale(it_.bolillo, -1000, 500, "-500.000"),
        sale(it_.nopales, -100000, 320, "-32000.000"), // reemplazo: 100 g, sin el factor 2×
      ]),
    );
    const meta = await pg.query<{ created_by: string | null; occurred: boolean }>(
      `select m.created_by, m.occurred_at = i.sent_at as occurred
         from public.inventory_movements m join public.order_items i on i.id = m.order_item_id
        where m.order_item_id = $1`,
      [l1],
    );
    expect(meta.rows.every((r) => r.created_by === null && r.occurred)).toBe(true);
  });

  it("cuenta en mesa: aplica la receta dine_in y no la de para llevar", async () => {
    const o = await openOrder(shop, "dine_in");
    const line = await add(o, cat.quesarina, 1, [cat.nopales]);
    expect((await send(o)).error).toBeNull();
    expect(await movementsOf(line)).toEqual(
      sortMv([
        sale(it_.tortilla, -1000, 150, "-150.000"),
        sale(it_.queso, -40000, 1200, "-48000.000"),
        sale(it_.plato, -1000, 100, "-100.000"),
        sale(it_.nopales, -135000, 320, "-43200.000"),
      ]),
    );
  });

  it("el costo queda congelado: cotizar después no cambia lo ya vendido; la venta siguiente usa el nuevo", async () => {
    const o = await openOrder(shop);
    const line = await add(o, cat.pambazo, 1, [cat.nopales]);
    expect((await send(o)).error).toBeNull();
    const before = await movementsOf(line);
    await quote(shop, it_.bolillo, 650);
    expect(await movementsOf(line)).toEqual(before);
    const o2 = await openOrder(shop);
    const line2 = await add(o2, cat.pambazo, 1, [cat.nopales]);
    expect((await send(o2)).error).toBeNull();
    expect((await movementsOf(line2)).find((m) => m.item === it_.bolillo)?.unit).toBe(650);
    await quote(shop, it_.bolillo, 500);
  });

  it("pay_order con líneas sin enviar consume una sola vez; reintentar el cobro no duplica", async () => {
    const o = await openOrder(shop);
    const line = await add(o, cat.quesarina, 1, [cat.nopales]);
    const request = randomUUID();
    const first = await payCash(a, o, a.client, request);
    expect((await movementsOf(line)).length).toBe(4);
    const again = await payCash(a, o, a.client, request);
    expect(again.folio).toBe(first.folio);
    expect((await movementsOf(line)).length).toBe(4);
  });

  it("producto sin receta: sin movimientos ni fallas, el envío sale bien", async () => {
    const o = await openOrder(shop);
    const line = await add(o, cat.bebida, 2, []);
    const sent = await send(o);
    expect(sent.error).toBeNull();
    expect(await movementsOf(line)).toEqual([]);
    expect(await failuresOf(line)).toBe(0);
  });

  it("insumo sin costo: la falla se captura en inventory_failures; el envío y las demás líneas siguen", async () => {
    const o = await openOrder(shop);
    const bad = await add(o, cat.sope, 1, []);
    const good = await add(o, cat.pambazo, 1, [cat.nopales]);
    const sent = await send(o);
    expect(sent.error, sent.error?.message).toBeNull();
    expect(await movementsOf(bad)).toEqual([]); // la línea entera se revierte
    expect(await failuresOf(bad)).toBe(1);
    expect((await movementsOf(good)).length).toBe(2);
    const { rows } = await pg.query("select status, round from public.order_items where id = $1", [bad]);
    expect(rows).toEqual([{ status: "active", round: 1 }]);
    // Y el cobro con una línea así también sale bien.
    const o2 = await openOrder(shop);
    const bad2 = await add(o2, cat.sope, 2, []);
    await payCash(a, o2);
    expect(await failuresOf(bad2)).toBe(1);
  });

  it("dos envíos simultáneos con los mismos insumos no se bloquean", async () => {
    const o1 = await openOrder(shop);
    const o2 = await openOrder(shop);
    const l1 = await add(o1, cat.quesarina, 1, [cat.nopales]);
    const l2 = await add(o2, cat.quesarina, 1, [cat.nopales]);
    const [r1, r2] = await Promise.all([send(o1), send(o2)]);
    expect(r1.error).toBeNull();
    expect(r2.error).toBeNull();
    expect((await movementsOf(l1)).length).toBe(4);
    expect((await movementsOf(l2)).length).toBe(4);
  });

  it("anular o cancelar después de enviar no devuelve; borrar o cancelar antes de enviar no consume", async () => {
    const o = await openOrder(shop);
    const sentLine = await add(o, cat.pambazo, 1, [cat.nopales]);
    expect((await send(o)).error).toBeNull();
    const before = await movementsOf(sentLine);
    const removed = await add(o, cat.pambazo, 1, [cat.nopales]);
    const rem = await a.client.rpc("remove_item", { p_org: a.orgId, p_order: o.orderId, p_item: removed, p_expected_version: o.version });
    expect(rem.error, rem.error?.message).toBeNull();
    o.version = (rem.data as { version: number }).version;
    const voided = await a.client.rpc("void_item", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_item: sentLine,
      p_expected_version: o.version,
      p_reason: "Se equivocó",
      p_authorization: null,
    });
    expect(voided.error, voided.error?.message).toBeNull();
    o.version = (voided.data as { version: number }).version;
    expect(await movementsOf(sentLine)).toEqual(before);

    const o2 = await openOrder(shop);
    const sent2 = await add(o2, cat.pambazo, 1, [cat.nopales]);
    expect((await send(o2)).error).toBeNull();
    const unsent = await add(o2, cat.quesarina, 1, [cat.nopales]);
    const before2 = await movementsOf(sent2);
    const cancelled = await a.client.rpc("cancel_order", {
      p_org: a.orgId,
      p_order: o2.orderId,
      p_expected_version: o2.version,
      p_reason: "Se fue",
      p_authorization: null,
    });
    expect(cancelled.error, cancelled.error?.message).toBeNull();
    expect(await movementsOf(sent2)).toEqual(before2);
    expect(await movementsOf(unsent)).toEqual([]);
  });
});

describe("compras: promedio ponderado, último costo e historial", () => {
  let branch = "";
  beforeAll(async () => {
    branch = await newBranch("Compras");
  });

  type Bought = {
    purchase_id: string;
    total_cents: number;
    lines: { item_id: string; qty_milli: number; cost_cents: number; unit_cost_cc: number; prev_cost_cc: number | null; changed_bps: number | null }[];
  };
  const buy = (qty: number, cents: number, request = randomUUID(), item = it_.jitomate) =>
    purchase(a.client, { branch, supplier: "  Central  ", reference: "F-1", lines: [{ item_id: item, qty_milli: qty, cost_cents: cents }], request });
  const costRow = async () =>
    (
      await pg.query<{ avg: number | null; last: number }>(
        "select avg_cost_cc::int as avg, last_cost_cc::int as last from public.inventory_costs where branch_id = $1 and item_id = $2",
        [branch, it_.jitomate],
      )
    ).rows[0];

  it("sin compras previas usa el costo de la compra; luego promedia con mitades hacia arriba", async () => {
    const r1 = await buy(2_000_000, 6000); // 2 kg por $60 ⇒ 300 cc/g
    expect(r1.error, r1.error?.message).toBeNull();
    const d1 = r1.data as Bought;
    expect(d1.total_cents).toBe(6000);
    expect(d1.lines).toEqual([{ item_id: it_.jitomate, qty_milli: 2_000_000, cost_cents: 6000, unit_cost_cc: 300, prev_cost_cc: null, changed_bps: null }]);
    expect(await costRow()).toEqual({ avg: 300, last: 300 });

    const r2 = await buy(1_000_000, 4000); // 1 kg por $40 ⇒ 400 cc/g
    expect((r2.data as Bought).lines[0]).toMatchObject({ unit_cost_cc: 400, prev_cost_cc: 300, changed_bps: 3333 });
    // (2000 g × 300 + 1000 g × 400) / 3000 g = 333.33 ⇒ 333
    expect(await costRow()).toEqual({ avg: 333, last: 400 });

    // Mitad exacta: (3000 g × 333 + 3000 g × 334) / 6000 g = 333.5 ⇒ 334
    await buy(3_000_000, 10020);
    expect(await costRow()).toEqual({ avg: 334, last: 334 });

    const log = await pg.query(
      `select cost_cc::int as cost, prev_cost_cc::int as prev, source from public.inventory_price_log
        where branch_id = $1 and item_id = $2 order by created_at`,
      [branch, it_.jitomate],
    );
    expect(log.rows).toEqual([
      { cost: 300, prev: null, source: "purchase" },
      { cost: 400, prev: 300, source: "purchase" },
      { cost: 334, prev: 400, source: "purchase" },
    ]);
    const header = await pg.query("select supplier, reference, total_cents from public.inventory_purchases where id = $1", [d1.purchase_id]);
    expect(header.rows).toEqual([{ supplier: "Central", reference: "F-1", total_cents: 6000 }]);
    const mv = await pg.query(
      "select kind, qty_delta_milli::int as qty, unit_cost_cc::int as unit, cost_cc::text as cost from public.inventory_movements where purchase_id = $1",
      [d1.purchase_id],
    );
    expect(mv.rows).toEqual([{ kind: "purchase", qty: 2_000_000, unit: 300, cost: "600000.000" }]);
    expect(await onHand(branch, it_.jitomate)).toBe(6_000_000);
  });

  it("con existencia ≤ 0 el promedio es el costo de la compra", async () => {
    const r = await waste(a.client, { branch, qty: 7_000_000, reason: "caduco" }); // queda en −1000 g
    expect(r.error, r.error?.message).toBeNull();
    expect(await onHand(branch, it_.jitomate)).toBe(-1_000_000);
    await buy(1_000_000, 5000); // 500 cc/g
    expect(await costRow()).toEqual({ avg: 500, last: 500 });
  });

  it("idempotente por request_id; con otros datos, conflict", async () => {
    const request = randomUUID();
    const r1 = await buy(1000, 1, request);
    expect(r1.error, r1.error?.message).toBeNull();
    const n = await movementCount(branch);
    const again = await buy(1000, 1, request);
    expect(again.error).toBeNull();
    expect(again.data).toEqual(r1.data);
    expect(await movementCount(branch)).toBe(n);
    expect((await buy(2000, 1, request)).error?.message).toBe("conflict");
    expect(await movementCount(branch)).toBe(n);
  });

  it("valida renglones, textos e insumos (invalid / not_found)", async () => {
    const line = { item_id: it_.jitomate, qty_milli: 1000, cost_cents: 100 };
    for (const args of [
      { lines: [] },
      { lines: null },
      { lines: [{ ...line, qty_milli: 0 }] },
      { lines: [{ ...line, cost_cents: 0 }] },
      { lines: [{ ...line, cost_cents: -5 }] },
      { lines: [line, line] },
      { lines: [{ item_id: it_.jitomate }] },
      { lines: [line], supplier: "x".repeat(121) },
      { lines: [line], reference: "x".repeat(61) },
      { lines: [line], reference: "a\nb" },
      { lines: [line], request: null },
    ]) {
      const r = await purchase(a.client, { branch, ...args });
      expect(r.error?.message, JSON.stringify(args)).toBe("invalid");
    }
    expect((await purchase(a.client, { branch, lines: [{ ...line, item_id: itemB }] })).error?.message).toBe("not_found");
    expect((await purchase(a.client, { branch, lines: [{ ...line, item_id: randomUUID() }] })).error?.message).toBe("not_found");
  });
});

describe("existencias, conteos, mermas y reverso", () => {
  let branch = "";
  beforeAll(async () => {
    branch = await newBranch("Conteos");
    await quote(branch, it_.jitomate, 200);
  });

  it("existencia = último conteo + movimientos posteriores (en orden de inserción)", async () => {
    await waste(a.client, { branch, qty: 3000 }); // antes del conteo: no cuenta
    expect(await onHand(branch, it_.jitomate)).toBe(-3000);
    const c = await count(a.client, { branch, lines: [{ item_id: it_.jitomate, counted_qty_milli: 5000 }] });
    expect(c.error, c.error?.message).toBeNull();
    expect(c.data).toEqual({ lines: [{ item_id: it_.jitomate, counted_qty_milli: 5000, prev_qty_milli: -3000, diff_milli: 8000 }] });
    expect(await onHand(branch, it_.jitomate)).toBe(5000);
    const w = await waste(manager.client, { branch, qty: 1500, reason: "se_cayo", note: "  Charola al suelo  " });
    expect(w.error, w.error?.message).toBeNull();
    expect(w.data).toMatchObject({ item_id: it_.jitomate, qty_milli: 1500, unit_cost_cc: 200, cost_cc: -300 });
    expect(await onHand(branch, it_.jitomate)).toBe(3500);
    const row = await pg.query("select reason, note, created_by from public.inventory_movements where id = $1", [
      (w.data as { movement_id: string }).movement_id,
    ]);
    expect(row.rows).toEqual([{ reason: "se_cayo", note: "Charola al suelo", created_by: manager.membershipId }]);
    // Un segundo conteo reemplaza la base.
    await count(a.client, { branch, lines: [{ item_id: it_.jitomate, counted_qty_milli: 1000 }] });
    expect(await onHand(branch, it_.jitomate)).toBe(1000);
  });

  it("conteo y merma: idempotentes por request_id; con otros datos, conflict", async () => {
    const request = randomUUID();
    const lines = [{ item_id: it_.jitomate, counted_qty_milli: 2000 }];
    const c1 = await count(a.client, { branch, lines, request });
    await waste(a.client, { branch, qty: 500 });
    const c2 = await count(a.client, { branch, lines, request }); // el conteo "viejo" repetido no duplica
    expect(c2.error).toBeNull();
    expect(c2.data).toEqual(c1.data);
    expect(await onHand(branch, it_.jitomate)).toBe(1500);
    expect((await count(a.client, { branch, lines: [{ item_id: it_.jitomate, counted_qty_milli: 9 }], request })).error?.message).toBe(
      "conflict",
    );

    const wr = randomUUID();
    const w1 = await waste(a.client, { branch, qty: 100, request: wr });
    const w2 = await waste(a.client, { branch, qty: 100, request: wr });
    expect(w2.data).toEqual(w1.data);
    expect(await onHand(branch, it_.jitomate)).toBe(1400);
    expect((await waste(a.client, { branch, qty: 101, request: wr })).error?.message).toBe("conflict");
    // Un request_id de un conteo no sirve para una merma.
    expect((await waste(a.client, { branch, qty: 100, request })).error?.message).toBe("conflict");
  });

  it("merma y conteo validan (invalid / not_found)", async () => {
    for (const args of [
      { qty: 0 },
      { qty: -1 },
      { qty: null },
      { reason: "robo" },
      { reason: null },
      { note: "x".repeat(201) },
      { note: "a\u0007b" },
      { request: null },
    ]) {
      expect((await waste(a.client, { branch, ...args })).error?.message, JSON.stringify(args)).toBe("invalid");
    }
    expect((await waste(a.client, { branch, item: itemB })).error?.message).toBe("not_found");
    for (const lines of [
      [],
      null,
      [{ item_id: it_.jitomate, counted_qty_milli: -1 }],
      [{ item_id: it_.jitomate }],
      [
        { item_id: it_.jitomate, counted_qty_milli: 1 },
        { item_id: it_.jitomate, counted_qty_milli: 2 },
      ],
    ]) {
      expect((await count(a.client, { branch, lines })).error?.message, JSON.stringify(lines)).toBe("invalid");
    }
    expect((await count(a.client, { branch, lines: [{ item_id: itemB, counted_qty_milli: 1 }] })).error?.message).toBe("not_found");
  });

  it("reverso manual: solo de una línea anulada, una vez; repetir con el mismo request_id da lo mismo", async () => {
    const o = await openOrder(shop);
    const line = await add(o, cat.pambazo, 1, [cat.nopales]);
    expect((await send(o)).error).toBeNull();
    const bolilloBefore = await onHand(shop, it_.bolillo);
    // Línea activa: no se revierte.
    expect((await reverse(a.client, line, "No se preparó")).error?.message).toBe("conflict");
    const voided = await a.client.rpc("void_item", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_item: line,
      p_expected_version: o.version,
      p_reason: "Cliente se fue",
      p_authorization: null,
    });
    expect(voided.error, voided.error?.message).toBeNull();
    expect((await reverse(a.client, line, "")).error?.message).toBe("invalid");
    const request = randomUUID();
    const r1 = await reverse(manager.client, line, "  No se preparó  ", request);
    expect(r1.error, r1.error?.message).toBeNull();
    expect(r1.data).toEqual({
      order_item_id: line,
      lines: [
        { item_id: it_.bolillo, qty_milli: 1000, unit_cost_cc: 500, cost_cc: 500 },
        { item_id: it_.nopales, qty_milli: 100000, unit_cost_cc: 320, cost_cc: 32000 },
      ].sort((x, y) => x.item_id.localeCompare(y.item_id)),
    });
    expect(await onHand(shop, it_.bolillo)).toBe(bolilloBefore + 1000);
    const r2 = await reverse(manager.client, line, "No se preparó", request);
    expect(r2.data).toEqual(r1.data);
    expect((await reverse(manager.client, line, "No se preparó")).error?.message).toBe("conflict");
    expect(await onHand(shop, it_.bolillo)).toBe(bolilloBefore + 1000);
    const rows = await pg.query("select reason, created_by from public.inventory_movements where order_item_id = $1 and kind = 'reversal'", [
      line,
    ]);
    expect(rows.rows.every((r) => r.reason === "No se preparó" && r.created_by === manager.membershipId)).toBe(true);
    // Línea inexistente o de otro negocio: not_found.
    expect((await reverse(a.client, randomUUID(), "x")).error?.message).toBe("not_found");
  });

  it("línea anulada sin movimientos (sucursal sin activar): not_found", async () => {
    const o = await openOrder(quiet);
    const line = await add(o, cat.pambazo, 1, [cat.nopales]);
    expect((await send(o)).error).toBeNull();
    const voided = await a.client.rpc("void_item", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_item: line,
      p_expected_version: o.version,
      p_reason: "Error",
      p_authorization: null,
    });
    expect(voided.error).toBeNull();
    expect((await reverse(a.client, line, "No se preparó")).error?.message).toBe("not_found");
  });

  it("niveles y existencias bajas: valor, negativos, bajo mínimo y lista sugerida", async () => {
    const lv = await a.client.rpc("inventory_set_levels", {
      p_org: a.orgId,
      p_branch: branch,
      p_item: it_.jitomate,
      p_min_milli: 2000,
      p_par_milli: 5000,
    });
    expect(lv.error, lv.error?.message).toBeNull();
    expect(lv.data).toEqual({ item_id: it_.jitomate, min_qty_milli: 2000, par_qty_milli: 5000 });
    const row = await stockOf(branch, it_.jitomate);
    expect(row).toMatchObject({
      qty_milli: 1400,
      avg_cost_cc: null,
      last_cost_cc: 200,
      min_qty_milli: 2000,
      par_qty_milli: 5000,
      value_cc: 280,
      negative: false,
      low: true,
    });
    const low = await rpcOk<{ item_id: string; buy_milli: number }[]>(a.client, "inventory_low_stock", { p_org: a.orgId, p_branch: branch });
    expect(low.find((r) => r.item_id === it_.jitomate)).toMatchObject({ buy_milli: 3600, qty_milli: 1400, negative: false });
    // Sin costo en la sucursal: no hay fila de niveles.
    const none = await a.client.rpc("inventory_set_levels", {
      p_org: a.orgId,
      p_branch: branch,
      p_item: it_.sal,
      p_min_milli: 1,
      p_par_milli: 2,
    });
    expect(none.error?.message).toBe("not_found");
    for (const [min, par] of [
      [-1, 5],
      [5, 4],
    ]) {
      const bad = await a.client.rpc("inventory_set_levels", {
        p_org: a.orgId,
        p_branch: branch,
        p_item: it_.jitomate,
        p_min_milli: min,
        p_par_milli: par,
      });
      expect(bad.error?.message).toBe("invalid");
    }
    // Limpiar los niveles.
    await rpcOk(a.client, "inventory_set_levels", { p_org: a.orgId, p_branch: branch, p_item: it_.jitomate, p_min_milli: null, p_par_milli: null });
    expect((await stockOf(branch, it_.jitomate)).low).toBe(false);
    // Negativo marcado.
    await waste(a.client, { branch, qty: 2000 });
    const neg = await stockOf(branch, it_.jitomate);
    expect(neg).toMatchObject({ qty_milli: -600, negative: true });
  });
});

describe("permisos y libro solo-inserción", () => {
  const calls = (client: SupabaseClient, org = a.orgId, branch = shop) => [
    purchase(client, { org, branch, lines: [{ item_id: it_.jitomate, qty_milli: 1000, cost_cents: 100 }] }),
    waste(client, { org, branch }),
    count(client, { org, branch, lines: [{ item_id: it_.jitomate, counted_qty_milli: 1 }] }),
    reverse(client, randomUUID(), "x", randomUUID(), org),
    client.rpc("inventory_set_consume", { p_org: org, p_branch: branch, p_enabled: false }),
    client.rpc("inventory_stock", { p_org: org, p_branch: branch }),
    client.rpc("inventory_low_stock", { p_org: org, p_branch: branch }),
    client.rpc("inventory_set_levels", { p_org: org, p_branch: branch, p_item: it_.jitomate, p_min_milli: 1, p_par_milli: 2 }),
  ];

  it("cajero, mesero, anónimo, cuenta PIN con permiso forzado y otro negocio: forbidden", async () => {
    const n = await movementCount(shop);
    for (const client of [cashier.client, waiter.client, anonClient(), b.client]) {
      for (const res of await Promise.all(calls(client))) {
        expect(res.error?.code).toBe("42501");
      }
    }
    const pin = await pinEmployee(a, "cashier");
    await forceGrant(a.orgId, "cashier", "inventory.view");
    await forceGrant(a.orgId, "cashier", "inventory.manage");
    try {
      for (const res of await Promise.all(calls(pin))) {
        expect(res.error?.message).toBe("forbidden");
      }
    } finally {
      await pg.query("delete from public.role_permissions where org_id = $1 and role = 'cashier' and permission_key like 'inventory.%'", [
        a.orgId,
      ]);
    }
    // Sucursal de otro negocio con el dueño de A.
    for (const res of await Promise.all(calls(a.client, a.orgId, b.branchId))) {
      if (res.error?.message !== "not_found") expect(res.error?.code).toBe("42501");
    }
    expect(await movementCount(shop)).toBe(n);
    const settings = await pg.query("select consume_enabled from public.inventory_branch_settings where branch_id = $1", [shop]);
    expect(settings.rows).toEqual([{ consume_enabled: true }]);
  });

  it("gerente con inventory.view pero sin inventory.manage: lee existencias pero no escribe", async () => {
    await pg.query("delete from public.role_permissions where org_id = $1 and role = 'manager' and permission_key = 'inventory.manage'", [
      a.orgId,
    ]);
    try {
      const st = await manager.client.rpc("inventory_stock", { p_org: a.orgId, p_branch: shop });
      expect(st.error).toBeNull();
      expect((await waste(manager.client)).error?.message).toBe("forbidden");
    } finally {
      await pg.query("insert into public.role_permissions (org_id, role, permission_key) values ($1, 'manager', 'inventory.manage')", [
        a.orgId,
      ]);
    }
  });

  it("RLS: dueño y gerente leen el libro; cajero, mesero y otro negocio no", async () => {
    for (const t of ["inventory_movements", "inventory_purchases", "inventory_branch_settings", "inventory_failures"]) {
      const own = await a.client.from(t).select("org_id").eq("org_id", a.orgId);
      expect(own.error, `${t}: ${own.error?.message}`).toBeNull();
      expect((own.data ?? []).length, t).toBeGreaterThan(0);
      expect(((await manager.client.from(t).select("org_id").eq("org_id", a.orgId)).data ?? []).length, t).toBeGreaterThan(0);
      for (const client of [cashier.client, waiter.client, b.client]) {
        expect((await client.from(t).select("org_id").eq("org_id", a.orgId)).data, t).toEqual([]);
      }
      const ins = await a.client.from(t).insert({ org_id: a.orgId });
      expect(ins.error?.code, t).toBe("42501");
    }
  });

  it("el libro y las compras no se editan ni se borran (ni el servidor); la cascada del negocio sí", async () => {
    for (const [t, col] of [
      ["inventory_movements", "note"],
      ["inventory_purchases", "supplier"],
    ]) {
      await expect(pg.query(`update public.${t} set ${col} = 'x' where org_id = $1`, [a.orgId])).rejects.toMatchObject({
        message: "conflict",
      });
      await expect(pg.query(`delete from public.${t} where org_id = $1`, [a.orgId])).rejects.toMatchObject({ message: "conflict" });
      const del = await a.client.from(t).delete().eq("org_id", a.orgId);
      expect(del.error?.code).toBe("42501");
    }

    const tmp = await createOrgWithOwner(`Existencias tmp ${randomUUID().slice(0, 8)}`);
    users.push(tmp.userId);
    const tmpItem = await newItem(tmp.orgId, "Masa");
    const r = await purchase(tmp.client, {
      org: tmp.orgId,
      branch: tmp.branchId,
      lines: [{ item_id: tmpItem, qty_milli: 1000, cost_cents: 100 }],
    });
    expect(r.error, r.error?.message).toBeNull();
    await cleanup([tmp.orgId], []);
    const left = await pg.query("select count(*)::int as n from public.inventory_movements where org_id = $1", [tmp.orgId]);
    expect(left.rows[0].n).toBe(0);
  });

  it("un movimiento de venta es único por línea, insumo y tipo", async () => {
    const { rows } = await pg.query<{ order_item_id: string; item_id: string }>(
      "select order_item_id, item_id from public.inventory_movements where org_id = $1 and kind = 'sale' limit 1",
      [a.orgId],
    );
    await expect(
      pg.query(
        `insert into public.inventory_movements (org_id, branch_id, item_id, kind, qty_delta_milli, unit_cost_cc, cost_cc, order_item_id)
         values ($1, $2, $3, 'sale', -1, 1, -0.001, $4)`,
        [a.orgId, shop, rows[0].item_id, rows[0].order_item_id],
      ),
    ).rejects.toMatchObject({ code: "23505" });
  });
});
