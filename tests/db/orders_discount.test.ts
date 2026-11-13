import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { addOk, closeShiftIn, freshOrder, ins, one, receipt, seedKitchenCatalog, type FreshOrder, type KitchenCatalog } from "./helpers/orders";

/**
 * Bloque 3B, Tarea 3 (migración 0025): ajustes de cuenta (`order_adjustments`), descuento
 * manual con permiso o comprobante de gerente, IVA calculado sobre el neto de cada línea,
 * reparto proporcional con mayor residuo (`_prorate`) y nombre opcional del cliente.
 *
 * Es dinero: cada prueba que cambia una cuenta comprueba, además de sus valores, los
 * invariantes con una implementación de referencia escrita aquí (`check`): la suma de los
 * descuentos de las líneas es el descuento de la cuenta, la suma de sus impuestos es el
 * impuesto de la cuenta, y no se pierde ni aparece un centavo.
 */

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember; // order.manage, sin discount.apply
let cashier2: OrgMember;
let manager: OrgMember; // order.manage y discount.apply
let cat: KitchenCatalog;
let p23500: string; // IVA 16 %
let p1005: string; // IVA 16 %
let pOcho: string; // IVA 8 %, 3333
let pExento: string; // exento, 3000
let pCaro: string; // IVA 16 %, 2,000,000,000
let pg: Client;
const orgIds: string[] = [];
const userIds: string[] = [];

const db = () => adminClient();

// ---------------------------------------------------------------------------
// Implementación de referencia (la especificación, sección 1.3)
// ---------------------------------------------------------------------------

// Sin literales BigInt (el proyecto compila a un destino anterior a ES2020).
const B = (n: number) => BigInt(n);
const ZERO = B(0);
const ONE = B(1);

/** Impuesto de una línea con IVA incluido: `(2·neto·tasa + D) / (2·D)`, `D = 10000 + tasa`. */
function lineTaxRef(net: number, rateBps: number, kind: string): number {
  if (kind === "exempt" || rateBps === 0) return 0;
  const d = B(10000) + B(rateBps);
  return Number((B(2) * B(net) * B(rateBps) + d) / (B(2) * d));
}

/** Porcentaje con mitades hacia arriba. */
const percentRef = (base: number, bps: number) => Number((B(base) * B(bps) + B(5000)) / B(10000));

/** Reparto con mayor residuo; empates por posición. */
function prorateRef(amount: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  const sum = weights.reduce((s, w) => s + B(w), ZERO);
  if (sum === ZERO) return weights.map(() => 0);
  const parts = weights.map((w) => (B(amount) * B(w)) / sum);
  const rest = weights.map((w, i) => ({ i, r: (B(amount) * B(w)) % sum }));
  let left = B(amount) - parts.reduce((s, p) => s + p, ZERO);
  rest.sort((x, y) => (x.r === y.r ? x.i - y.i : x.r > y.r ? -1 : 1));
  for (const { i } of rest) {
    if (left === ZERO) break;
    parts[i] += ONE;
    left -= ONE;
  }
  return parts.map(Number);
}

// ---------------------------------------------------------------------------
// Lecturas y envoltorios
// ---------------------------------------------------------------------------

interface OrderRow {
  status: string;
  version: number;
  customer_name: string | null;
  gross_cents: number;
  discount_cents: number;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
}
interface LineRow {
  id: string;
  status: string;
  line_total_cents: number;
  discount_cents: number;
  tax_cents: number;
  tax_rate_bps: number;
  tax_kind: string;
  sent_at: string | null;
}
interface AdjRow {
  id: string;
  kind: string;
  promotion_id: string | null;
  name_snapshot: string | null;
  amount_cents: number;
  percent_bps: number | null;
  value_cents: number | null;
  cap_cents: number | null;
  reason: string | null;
  created_by: string | null;
  authorized_by: string | null;
}

const orderRow = (id: string) => one(db().from("orders").select("*").eq("id", id).single<OrderRow>(), "cuenta");

async function linesOf(id: string): Promise<LineRow[]> {
  const res = await db().from("order_items").select("*").eq("order_id", id).order("created_at").order("id");
  if (res.error) throw new Error(`líneas: ${res.error.message}`);
  return res.data as LineRow[];
}

async function adjustmentsOf(id: string): Promise<AdjRow[]> {
  const res = await db().from("order_adjustments").select("*").eq("order_id", id).order("created_at").order("id");
  if (res.error) throw new Error(`ajustes: ${res.error.message}`);
  return res.data as AdjRow[];
}

const discountRow = async (id: string) => (await adjustmentsOf(id)).find((x) => x.kind === "discount") ?? null;

/**
 * Invariantes de dinero de una cuenta, contra la referencia. Devuelve la cuenta, sus líneas
 * activas (en orden `created_at, id`) y su fila de descuento.
 */
async function check(id: string, what = "") {
  const o = await orderRow(id);
  const all = await linesOf(id);
  const lines = all.filter((l) => l.status === "active");
  const adjustments = await adjustmentsOf(id);
  const disc = adjustments.find((x) => x.kind === "discount") ?? null;
  const promos = adjustments.filter((x) => x.kind === "promotion").reduce((s, x) => s + x.amount_cents, 0);
  const sum = (f: (l: LineRow) => number) => lines.reduce((s, l) => s + f(l), 0);

  expect(o.gross_cents, `${what} gross`).toBe(sum((l) => l.line_total_cents));
  expect(o.discount_cents, `${what} Σ descuento de líneas`).toBe(sum((l) => l.discount_cents));
  expect(o.discount_cents, `${what} descuento = promociones + manual`).toBe(promos + (disc?.amount_cents ?? 0));
  expect(o.total_cents, `${what} total`).toBe(o.gross_cents - o.discount_cents);
  expect(o.tax_cents, `${what} Σ impuesto de líneas`).toBe(sum((l) => l.tax_cents));
  expect(o.subtotal_cents, `${what} subtotal`).toBe(o.total_cents - o.tax_cents);
  for (const l of lines) {
    expect(l.discount_cents, `${what} descuento de línea en rango`).toBeGreaterThanOrEqual(0);
    expect(l.discount_cents, `${what} descuento de línea en rango`).toBeLessThanOrEqual(l.line_total_cents);
    expect(l.tax_cents, `${what} impuesto de línea sobre el neto`).toBe(
      lineTaxRef(l.line_total_cents - l.discount_cents, l.tax_rate_bps, l.tax_kind),
    );
  }
  // El descuento manual, repartido en proporción a `line_total − promociones` de cada línea.
  if (promos === 0) {
    expect(
      lines.map((l) => l.discount_cents),
      `${what} reparto con mayor residuo`,
    ).toEqual(prorateRef(disc?.amount_cents ?? 0, lines.map((l) => l.line_total_cents)));
  }
  if (disc) {
    // Importe efectivo: porcentaje o monto topado a la base y, si lo autorizó un comprobante,
    // al tope que vio el gerente (0026). Con base 0 la fila se conserva con importe 0.
    const base = o.gross_cents - promos;
    const wanted = disc.percent_bps !== null ? percentRef(base, disc.percent_bps) : Math.min(disc.value_cents!, base);
    expect(disc.amount_cents, `${what} importe efectivo`).toBe(Math.min(wanted, disc.cap_cents ?? wanted));
    expect(disc.cap_cents === null, `${what} tope solo con comprobante`).toBe(disc.authorized_by === null);
  }
  return { o, lines, all, disc, adjustments };
}

type Ord = { orderId: string; version: number; branch: string };
interface Totals {
  version: number;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  discount_cents: number;
}

const applyRaw = (
  client: SupabaseClient,
  o: Ord,
  kind: string | null,
  value: number | null,
  reason: string | null,
  authorization: string | null = null,
  over: Record<string, unknown> = {},
) =>
  client.rpc("apply_discount", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_kind: kind,
    p_value: value,
    p_reason: reason,
    p_authorization: authorization,
    ...over,
  });

/** `apply_discount` que debe salir bien (por omisión, con el dueño); actualiza `o.version`. */
async function applyOk(o: Ord, kind: "percent" | "amount", value: number, reason = "Cliente frecuente", client: SupabaseClient = a.client) {
  const res = await applyRaw(client, o, kind, value, reason);
  if (res.error) throw new Error(`apply_discount: ${res.error.message}`);
  const out = res.data as Totals;
  o.version = out.version;
  return out;
}

const removeRaw = (client: SupabaseClient, o: Ord, over: Record<string, unknown> = {}) =>
  client.rpc("remove_discount", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    ...over,
  });

const customerRaw = (client: SupabaseClient, o: Ord, name: string | null, over: Record<string, unknown> = {}) =>
  client.rpc("set_order_customer", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_customer_name: name,
    ...over,
  });

/** Llama a una función de cuenta del 3A que debe salir bien; actualiza `o.version`. */
async function rpcOk(o: Ord, fn: string, args: Record<string, unknown> = {}, client: SupabaseClient = a.client) {
  const res = await client.rpc(fn, { p_org: a.orgId, p_order: o.orderId, p_expected_version: o.version, ...args });
  if (res.error) throw new Error(`${fn}: ${res.error.message}`);
  const out = res.data as { version: number } & Record<string, unknown>;
  o.version = out.version;
  return out;
}

const send = (o: Ord) => rpcOk(o, "send_to_kitchen");
const removeItem = (o: Ord, item: string) => rpcOk(o, "remove_item", { p_item: item });
const voidItem = (o: Ord, item: string, reason = "Se cayó") => rpcOk(o, "void_item", { p_item: item, p_reason: reason });
const cancelOrder = (o: Ord, reason = "Se fueron") => rpcOk(o, "cancel_order", { p_reason: reason });

const add = (o: Ord, product: string, qty = 1, modifiers: string[] = []) => addOk(a.orgId, a.client, o, product, qty, modifiers);

const usedAt = async (id: string) =>
  (await one(db().from("pin_authorizations").select("used_at").eq("id", id).single<{ used_at: string | null }>(), "comprobante")).used_at;

async function product(name: string, cents: number, taxName: string): Promise<string> {
  const category = (
    await one(db().from("categories").select("id").eq("org_id", a.orgId).limit(1).single<{ id: string }>(), "categoría")
  ).id;
  const tax = (
    await one(db().from("taxes").select("id").eq("org_id", a.orgId).eq("name", taxName).single<{ id: string }>(), taxName)
  ).id;
  return ins("products", { org_id: a.orgId, category_id: category, tax_id: tax, name, base_price_cents: cents, active: true }, name);
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Descuento A ${run}`);
  b = await createOrgWithOwner(`Descuento B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  cashier2 = await createOrgMember(a.orgId, "cashier");
  manager = await createOrgMember(a.orgId, "manager");
  userIds.push(cashier.userId, cashier2.userId, manager.userId);
  cat = await seedKitchenCatalog(a.orgId);
  await ins("taxes", { org_id: a.orgId, name: "IVA 8 %", rate_bps: 800, kind: "rate" }, "IVA 8 %");
  p23500 = await product("Paquete familiar", 23500, "IVA 16 %");
  p1005 = await product("Dulce", 1005, "IVA 16 %");
  pOcho = await product("Frontera", 3333, "IVA 8 %");
  pExento = await product("Libro", 3000, "Exento");
  pCaro = await product("Banquete", 2_000_000_000, "IVA 16 %");
  pg = new Client({ connectionString: loadLocalEnv().dbUrl });
  await pg.connect();
}, 120_000);

afterAll(async () => {
  await pg?.end();
  await cleanup(orgIds, userIds);
});

// ---------------------------------------------------------------------------
// _prorate
// ---------------------------------------------------------------------------

describe("_prorate: reparto proporcional con mayor residuo", () => {
  const prorate = (amount: number | null, weights: number[] | null) => db().rpc("_prorate", { p_amount: amount, p_weights: weights });

  it("_prorate reparte 100 entre [1,1,1] como 34,33,33 y la suma siempre es el importe", async () => {
    const cases: [number, number[], number[]][] = [
      [100, [1, 1, 1], [34, 33, 33]],
      // Pesos desiguales: 16.67, 33.33 y 50 → el centavo sobrante va al mayor residuo.
      [100, [1, 2, 3], [17, 33, 50]],
      // Empates de residuo: por posición.
      [10, [1, 1, 1, 1], [3, 3, 2, 2]],
      [2, [5, 5, 5], [1, 1, 0]],
      // Un peso 0 nunca recibe nada.
      [5, [0, 3, 0], [0, 5, 0]],
      [7, [0, 1, 1], [0, 4, 3]],
      [0, [4, 5], [0, 0]],
      [0, [0, 0], [0, 0]],
      [1351, [9000, 3500, 1005], [900, 350, 101]],
      // Importe igual a la suma de los pesos: cada uno recibe su peso.
      [13505, [9000, 3500, 1005], [9000, 3500, 1005]],
      [1, [1], [1]],
      // Importes y pesos enormes: el producto no cabe en bigint y aun así es exacto.
      [9_000_000_000_000_000, [3_000_000_000_000_000, 6_000_000_000_000_000], [3_000_000_000_000_000, 6_000_000_000_000_000]],
    ];
    for (const [amount, weights, expected] of cases) {
      const res = await prorate(amount, weights);
      expect(res.error, JSON.stringify([amount, weights])).toBeNull();
      expect(res.data, JSON.stringify([amount, weights])).toEqual(expected);
      expect(expected, "la referencia coincide").toEqual(prorateRef(amount, weights));
    }
    const empty = await prorate(0, []);
    expect(empty.error).toBeNull();
    expect(empty.data).toEqual([]);
  });

  it("la suma de las partes es exactamente el importe en 20,000 combinaciones y cada parte es floor o floor + 1", async () => {
    await pg.query("select setseed(0.4242)");
    const { rows } = await pg.query<{ n: string; bad_sum: string; bad_part: string; over_weight: string }>(`
      with cases as (
        select g,
               (random() * 3000000)::bigint as amount,
               (select array_agg((random() * 50000)::bigint) from generate_series(1, 1 + (g % 12))) as weights
          from generate_series(1, 20000) g
      ), usable as (
        select g, amount, weights, (select sum(w) from unnest(weights) w) as total
          from cases
      ), r as (
        select g, amount, weights, total, public._prorate(amount, weights) as parts
          from usable where total > 0
      )
      select count(*) as n,
             count(*) filter (where (select sum(p) from unnest(parts) p) <> amount) as bad_sum,
             count(*) filter (where exists (
               select 1 from unnest(parts, weights) u(p, w)
                where p < floor(amount::numeric * w / total) or p > floor(amount::numeric * w / total) + 1
                   or (w = 0 and p <> 0)
             )) as bad_part,
             count(*) filter (where amount <= total and exists (
               select 1 from unnest(parts, weights) u(p, w) where p > w
             )) as over_weight
        from r`);
    expect(Number(rows[0].n)).toBeGreaterThan(19000);
    expect(Number(rows[0].bad_sum)).toBe(0);
    expect(Number(rows[0].bad_part)).toBe(0);
    // Con importe <= suma de pesos (un descuento nunca mayor que su base), nadie recibe
    // más que su peso: el descuento de una línea nunca supera su importe.
    expect(Number(rows[0].over_weight)).toBe(0);
  }, 120_000);

  it("entradas sin sentido son invalid: pesos en 0 con importe, negativos y nulos", async () => {
    for (const [amount, weights] of [
      [5, [0, 0]],
      [5, []],
      [-1, [1, 2]],
      [5, [1, -2]],
      [null, [1]],
      [5, null],
    ] as [number | null, number[] | null][]) {
      const res = await prorate(amount, weights);
      expect(res.error?.message, JSON.stringify([amount, weights])).toBe("invalid");
    }
    const withNull = await pg.query("select public._prorate(5, array[1, null]::bigint[])").catch((e: Error) => e);
    expect((withNull as Error).message).toBe("invalid");
  });

  it("_prorate es interna: authenticated no la ejecuta", async () => {
    const res = await a.client.rpc("_prorate", { p_amount: 100, p_weights: [1, 1, 1] });
    expect(res.error?.code).toBe("42501");
  });
});

// ---------------------------------------------------------------------------
// Importe del descuento, reparto e IVA
// ---------------------------------------------------------------------------

describe("apply_discount: importe, reparto entre líneas e IVA sobre el neto", () => {
  it("10 % sobre 23500 da 2350 y sobre 1005 da 101 (mitad hacia arriba)", async () => {
    const o = await freshOrder(a);
    await add(o, p23500);
    const before = o.version;
    const out = await applyOk(o, "percent", 1000);
    // Mismo retorno que tendrá remove_promotion: exactamente estas llaves.
    expect(out).toEqual({
      version: before + 1,
      discount_cents: 2350,
      total_cents: 21150,
      tax_cents: lineTaxRef(21150, 1600, "rate"),
      subtotal_cents: 21150 - lineTaxRef(21150, 1600, "rate"),
    });
    const s = await check(o.orderId);
    expect(s.o).toMatchObject({ gross_cents: 23500, discount_cents: 2350, total_cents: 21150, version: before + 1 });
    expect(s.disc).toMatchObject({
      kind: "discount",
      percent_bps: 1000,
      value_cents: null,
      amount_cents: 2350,
      reason: "Cliente frecuente",
      created_by: a.membershipId,
      authorized_by: null,
      promotion_id: null,
    });

    const o2 = await freshOrder(a);
    await add(o2, p1005);
    expect((await applyOk(o2, "percent", 1000)).discount_cents).toBe(101); // 100.5 → 101
    expect((await check(o2.orderId)).o.total_cents).toBe(904);

    // Justo por debajo de la mitad baja: 1 % de 1049 = 10.49 → 10; de 1050 = 10.5 → 11.
    const o3 = await freshOrder(a);
    await add(o3, p1005);
    expect((await applyOk(o3, "percent", 49)).discount_cents).toBe(5); // 4.9245 → 5
    expect((await applyOk(o3, "percent", 44)).discount_cents).toBe(4); // 4.422 → 4
    await check(o3.orderId);
  });

  it("el descuento se reparte entre líneas en proporción y Σ discount_cents de líneas = discount_cents de la cuenta", async () => {
    const o = await freshOrder(a);
    await add(o, cat.quesadilla, 2, [cat.rajas]); // 9000
    await add(o, cat.bebida); // 3500
    await add(o, p1005); // 1005
    const out = await applyOk(o, "percent", 1000); // 13505 → 1350.5 → 1351
    expect(out.discount_cents).toBe(1351);
    const s = await check(o.orderId);
    // 900.33, 350.13 y 100.54: el centavo sobrante va a la tercera línea (mayor residuo).
    expect(s.lines.map((l) => l.discount_cents)).toEqual([900, 350, 101]);
    expect(s.o.total_cents).toBe(12154);

    // Tres líneas iguales y un centavo que no se divide: 34, 33, 33 por posición.
    const o2 = await freshOrder(a);
    for (let i = 0; i < 3; i++) await add(o2, cat.bebida);
    await applyOk(o2, "amount", 100);
    expect((await check(o2.orderId)).lines.map((l) => l.discount_cents)).toEqual([34, 33, 33]);
  });

  it("Σ tax de líneas = tax de la cuenta, con dos tasas en la misma cuenta y con un producto exento", async () => {
    const o = await freshOrder(a);
    await add(o, cat.quesadilla, 2, [cat.rajas]); // 9000 al 16 %
    await add(o, pOcho); // 3333 al 8 %
    await add(o, pExento); // 3000 exento
    const sin = await check(o.orderId, "sin descuento");
    expect(sin.lines.map((l) => l.tax_cents)).toEqual([1241, 247, 0]);
    expect(sin.o.tax_cents).toBe(1488);

    const out = await applyOk(o, "percent", 1500); // 15333 × 15 % = 2299.95 → 2300
    expect(out.discount_cents).toBe(2300);
    const s = await check(o.orderId, "con descuento");
    const parts = prorateRef(2300, [9000, 3333, 3000]);
    expect(s.lines.map((l) => l.discount_cents)).toEqual(parts);
    // El descuento baja el impuesto de cada tasa en su proporción; el exento sigue en 0.
    expect(s.lines.map((l) => l.tax_cents)).toEqual([
      lineTaxRef(9000 - parts[0], 1600, "rate"),
      lineTaxRef(3333 - parts[1], 800, "rate"),
      0,
    ]);
    expect(out.tax_cents).toBe(s.o.tax_cents);
    expect(out.subtotal_cents + out.tax_cents).toBe(out.total_cents);
    expect(s.o.tax_cents).toBeLessThan(1488);
  });

  it("monto fijo mayor que la base es invalid; igual a la base deja total 0", async () => {
    const o = await freshOrder(a);
    await add(o, cat.bebida); // 3500
    await add(o, p1005); // 1005
    const over = await applyRaw(a.client, o, "amount", 4506, "Cortesía");
    expect(over.error?.message).toBe("invalid");
    expect(over.error?.code).toBe("P0001");
    expect(await discountRow(o.orderId)).toBeNull();
    expect((await orderRow(o.orderId)).version).toBe(o.version);

    const out = await applyOk(o, "amount", 4505, "Cortesía");
    expect(out).toMatchObject({ discount_cents: 4505, total_cents: 0, tax_cents: 0, subtotal_cents: 0 });
    const s = await check(o.orderId);
    expect(s.lines.map((l) => [l.discount_cents, l.tax_cents])).toEqual([
      [3500, 0],
      [1005, 0],
    ]);
    expect(s.disc).toMatchObject({ value_cents: 4505, percent_bps: null, amount_cents: 4505 });
  });

  it("100 % deja total 0 e impuesto 0", async () => {
    const o = await freshOrder(a);
    await add(o, cat.quesadilla, 3, [cat.quesillo]); // 15000
    await add(o, pOcho); // 3333
    await add(o, pExento); // 3000
    const out = await applyOk(o, "percent", 10000, "Cortesía de la casa");
    expect(out).toMatchObject({ discount_cents: 21333, total_cents: 0, tax_cents: 0, subtotal_cents: 0 });
    const s = await check(o.orderId);
    expect(s.lines.map((l) => l.discount_cents)).toEqual([15000, 3333, 3000]);
    expect(s.lines.map((l) => l.tax_cents)).toEqual([0, 0, 0]);
  });

  it("importes enormes no desbordan: 100 % y 33.33 % sobre 2,000,000,000", async () => {
    const o = await freshOrder(a);
    await add(o, pCaro);
    expect((await applyOk(o, "percent", 3333)).discount_cents).toBe(666_600_000);
    await check(o.orderId);
    expect((await applyOk(o, "percent", 10000)).total_cents).toBe(0);
    await check(o.orderId);
    expect((await applyOk(o, "amount", 1_999_999_999)).total_cents).toBe(1);
    await check(o.orderId);
    // Dos líneas así ya no caben en un entero: la base lo rechaza como siempre.
    const second = await a.client.rpc("add_item", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_expected_version: o.version,
      p_product: pCaro,
      p_qty: 1,
      p_note: null,
      p_modifier_ids: [],
    });
    expect(second.error?.message).toBe("invalid");
    await check(o.orderId);
  });

  it("aplicar otro descuento reemplaza al anterior", async () => {
    const o = await freshOrder(a);
    await add(o, p23500);
    await applyOk(o, "percent", 1000, "Primero");
    const first = (await discountRow(o.orderId))!;
    const out = await applyOk(o, "amount", 500, "Segundo", manager.client);
    expect(out).toMatchObject({ discount_cents: 500, total_cents: 23000 });
    const s = await check(o.orderId);
    expect(s.adjustments.filter((x) => x.kind === "discount")).toHaveLength(1);
    expect(s.disc).toMatchObject({
      percent_bps: null,
      value_cents: 500,
      amount_cents: 500,
      reason: "Segundo",
      created_by: manager.membershipId,
      authorized_by: null,
    });
    expect(s.disc!.id).not.toBe(first.id);
    // Y de vuelta a porcentaje.
    expect((await applyOk(o, "percent", 5000)).discount_cents).toBe(11750);
    expect((await check(o.orderId)).adjustments).toHaveLength(1);
  });

  it("al quitar líneas el porcentaje se recalcula, el monto fijo se topa y con base 0 la fila queda en 0 (no se borra)", async () => {
    // Porcentaje: sigue a la cuenta al agregar y al quitar.
    const o = await freshOrder(a);
    const l1 = await add(o, cat.quesadilla, 2, [cat.rajas]); // 9000
    const l2 = await add(o, cat.bebida); // 3500
    await applyOk(o, "percent", 1000);
    expect((await check(o.orderId)).o.discount_cents).toBe(1250);
    const added = await add(o, p1005);
    // Las funciones del 3A devuelven ya el total con descuento.
    expect(added).toMatchObject({ gross_cents: 13505, discount_cents: 1351, total_cents: 12154 });
    expect((await check(o.orderId)).disc!.amount_cents).toBe(1351);
    await removeItem(o, l2.item_id);
    expect((await check(o.orderId)).o).toMatchObject({ gross_cents: 10005, discount_cents: 1001, total_cents: 9004 });
    await removeItem(o, added.item_id);
    const before = (await discountRow(o.orderId))!;
    await removeItem(o, l1.item_id);
    const empty = await check(o.orderId);
    expect(empty.o).toMatchObject({ gross_cents: 0, discount_cents: 0, total_cents: 0, tax_cents: 0 });
    // Base 0: el descuento NO se borra en silencio (0026); la misma fila queda con importe 0.
    expect(empty.adjustments).toEqual([{ ...before, amount_cents: 0 }]);
    // Y sigue vigente: una línea nueva lo recibe otra vez (para quitarlo está remove_discount).
    await add(o, cat.bebida);
    const revived = await check(o.orderId);
    expect(revived.o).toMatchObject({ discount_cents: 350, total_cents: 3150 });
    expect(revived.disc).toMatchObject({ id: before.id, percent_bps: 1000, amount_cents: 350 });

    // Monto fijo: se topa a la base, y vuelve a lo pedido si la base lo permite otra vez.
    const f = await freshOrder(a);
    const f1 = await add(f, cat.quesadilla, 2, [cat.rajas]); // 9000
    const f2 = await add(f, cat.bebida); // 3500
    await applyOk(f, "amount", 5000);
    expect((await check(f.orderId)).lines.map((l) => l.discount_cents)).toEqual(prorateRef(5000, [9000, 3500]));
    await removeItem(f, f1.item_id);
    const capped = await check(f.orderId);
    expect(capped.o).toMatchObject({ gross_cents: 3500, discount_cents: 3500, total_cents: 0, tax_cents: 0 });
    expect(capped.disc).toMatchObject({ value_cents: 5000, amount_cents: 3500 });
    await add(f, cat.bebida);
    const back = await check(f.orderId);
    expect(back.o).toMatchObject({ gross_cents: 7000, discount_cents: 5000, total_cents: 2000 });
    expect(back.disc).toMatchObject({ value_cents: 5000, amount_cents: 5000 });
    await removeItem(f, f2.item_id);
    await removeItem(f, back.lines[1].id);
    const zero = await check(f.orderId);
    expect(zero.o).toMatchObject({ gross_cents: 0, discount_cents: 0, total_cents: 0 });
    expect(zero.adjustments).toHaveLength(1);
    expect(zero.disc).toMatchObject({ value_cents: 5000, amount_cents: 0 });
  });

  it("las líneas enviadas también reciben su parte y su impuesto baja; update_item recalcula el reparto", async () => {
    const o = await freshOrder(a);
    const l1 = await add(o, cat.quesadilla, 2, [cat.rajas]); // 9000
    await add(o, cat.bebida); // 3500
    await send(o);
    await applyOk(o, "percent", 2000); // 2500
    const s = await check(o.orderId);
    expect(s.lines.every((l) => l.sent_at !== null)).toBe(true);
    expect(s.lines.map((l) => l.discount_cents)).toEqual([1800, 700]);
    expect(s.lines.map((l) => l.tax_cents)).toEqual([lineTaxRef(7200, 1600, "rate"), lineTaxRef(2800, 1600, "rate")]);

    // Una línea nueva sin enviar cambia la parte de las ya enviadas.
    const l3 = await add(o, p1005, 2); // 2010
    expect((await check(o.orderId)).o.discount_cents).toBe(2902);
    await rpcOk(o, "update_item", { p_item: l3.item_id, p_qty: 5, p_note: null, p_modifier_ids: [] }); // 5025
    const after = await check(o.orderId);
    expect(after.o).toMatchObject({ gross_cents: 17525, discount_cents: 3505 });
    expect(after.lines.find((l) => l.id === l1.item_id)!.discount_cents).toBe(1800);
    // Quitar el descuento devuelve a cada línea su impuesto completo.
    const res = await removeRaw(a.client, o);
    expect(res.error).toBeNull();
    o.version = (res.data as Totals).version;
    const plain = await check(o.orderId);
    expect(plain.lines.map((l) => [l.discount_cents, l.tax_cents])).toEqual([
      [0, 1241],
      [0, 483],
      [0, lineTaxRef(5025, 1600, "rate")],
    ]);
  });

  it("una línea anulada no recibe descuento", async () => {
    const o = await freshOrder(a);
    await add(o, cat.quesadilla, 2, [cat.rajas]); // 9000
    const l2 = await add(o, cat.bebida); // 3500
    await send(o);
    await voidItem(o, l2.item_id);
    const out = await applyOk(o, "percent", 1000);
    expect(out).toMatchObject({ discount_cents: 900, total_cents: 8100 });
    const s = await check(o.orderId);
    const voided = s.all.find((l) => l.id === l2.item_id)!;
    expect(voided).toMatchObject({ status: "void", discount_cents: 0, tax_cents: 483, line_total_cents: 3500 });
    expect(s.lines.map((l) => l.discount_cents)).toEqual([900]);

    // Anular DESPUÉS del descuento: el descuento se recalcula sobre lo que queda y la línea
    // anulada conserva sus valores (no cuenta para nada).
    const p = await freshOrder(a);
    await add(p, cat.quesadilla, 2, [cat.rajas]);
    const p2 = await add(p, cat.bebida);
    await send(p);
    await applyOk(p, "amount", 5000);
    await voidItem(p, p2.item_id);
    const t = await check(p.orderId);
    expect(t.o).toMatchObject({ gross_cents: 9000, discount_cents: 5000, total_cents: 4000 });
    expect(t.lines.map((l) => l.discount_cents)).toEqual([5000]);
    expect(t.all.find((l) => l.id === p2.item_id)).toMatchObject({ status: "void", discount_cents: 1400 });
  });

  it("una promoción aplicada baja la base del descuento manual (gross − promociones)", async () => {
    // Desde la 0026 las filas `promotion` las escribe el recálculo (una metida a mano no
    // sobrevive): la promoción es real, sobre un producto que solo usa esta prueba.
    const combo = await product("Combo", 4500, "IVA 16 %");
    const promoId = await ins("promotions", { org_id: a.orgId, name: "2x$80 en combos", kind: "n_for_price", qty: 2, price_cents: 8000 }, "promoción");
    await ins("promotion_targets", { org_id: a.orgId, promotion_id: promoId, product_id: combo, section_id: null }, "objetivo");
    const o = await freshOrder(a);
    await add(o, combo, 2); // 9000, con promoción de 1000
    await add(o, cat.bebida); // 3500
    expect((await adjustmentsOf(o.orderId)).map((x) => [x.kind, x.promotion_id, x.amount_cents])).toEqual([["promotion", promoId, 1000]]);
    const out = await applyOk(o, "percent", 1000); // (12500 − 1000) × 10 % = 1150
    expect(out).toMatchObject({ discount_cents: 2150, total_cents: 10350 });
    const s = await check(o.orderId);
    expect(s.disc!.amount_cents).toBe(1150);
    expect(s.o.gross_cents).toBe(12500);
    // Monto fijo mayor que gross − promociones: invalid aunque quepa en gross.
    expect((await applyRaw(a.client, o, "amount", 11501, "De más")).error?.message).toBe("invalid");
    expect((await applyOk(o, "amount", 11500, "Todo")).total_cents).toBe(0);
    await check(o.orderId);
  });

  it("veinte descuentos al azar sobre una cuenta de seis líneas: nunca se pierde un centavo", async () => {
    const o = await freshOrder(a);
    await add(o, cat.quesadilla, 3, [cat.quesillo, cat.crema]); // (4500 + 500 + 800) × 3
    await add(o, pOcho, 7);
    await add(o, pExento);
    await add(o, p1005);
    await send(o);
    await add(o, cat.bebida, 2);
    await add(o, p23500);
    const gross = (await check(o.orderId)).o.gross_cents;
    let seed = 20261112;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let i = 0; i < 20; i++) {
      const percent = rnd(2) === 0;
      const value = percent ? 1 + rnd(10000) : 1 + rnd(gross);
      const out = await applyOk(o, percent ? "percent" : "amount", value, `Prueba ${i}`);
      const s = await check(o.orderId, `${percent ? "percent" : "amount"} ${value}`);
      expect(out.discount_cents).toBe(percent ? percentRef(gross, value) : value);
      expect(out.total_cents).toBe(s.o.total_cents);
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Autorización
// ---------------------------------------------------------------------------

describe("apply_discount: permiso propio o comprobante de gerente", () => {
  it("cajero sin discount.apply: forbidden sin comprobante; con comprobante del importe exacto se aplica y guarda autor y autorizador; con comprobante de otro importe, otro motivo u otra versión, forbidden y el comprobante sigue vivo", async () => {
    const o = await freshOrder(a, cashier.client);
    await addOk(a.orgId, cashier.client, o, p23500, 1, []);
    const reason = "Cliente frecuente";

    const bare = await applyRaw(cashier.client, o, "percent", 1000, reason);
    expect(bare.error?.message).toBe("forbidden");
    expect(bare.error?.code).toBe("42501");

    const mk = (over: { permission?: string; subject?: string; version?: number | null; reason?: string | null; amount?: number | null; requester?: string }) =>
      receipt(
        a,
        over.permission ?? "discount.apply",
        over.subject ?? o.orderId,
        over.version === undefined ? o.version : over.version,
        over.reason === undefined ? reason : over.reason,
        over.amount === undefined ? 2350 : over.amount,
        over.requester ?? cashier.membershipId,
      );
    const other = await freshOrder(a, cashier.client);
    const wrong: Record<string, string> = {
      "otro importe": await mk({ amount: 2351 }),
      "importe menor": await mk({ amount: 2349 }),
      "sin importe": await mk({ amount: null }),
      "otro motivo": await mk({ reason: "Cortesía" }),
      "sin motivo": await mk({ reason: null }),
      "otra versión": await mk({ version: o.version - 1 }),
      "sin versión": await mk({ version: null }),
      "otro permiso": await mk({ permission: "sale.cancel" }),
      "otra cuenta": await mk({ subject: other.orderId }),
      "pedido por otro cajero": await mk({ requester: cashier2.membershipId }),
    };
    for (const [what, id] of Object.entries(wrong)) {
      const res = await applyRaw(cashier.client, o, "percent", 1000, reason, id);
      expect(res.error?.message, what).toBe("forbidden");
      expect(res.error?.code, what).toBe("42501");
      expect(await usedAt(id), `${what}: sigue sin gastar`).toBeNull();
    }
    // Un comprobante inexistente tampoco.
    expect((await applyRaw(cashier.client, o, "percent", 1000, reason, randomUUID())).error?.message).toBe("forbidden");
    // El comprobante bueno no sirve para OTRO descuento (20 % ≠ el importe que vio el gerente)...
    const good = await mk({});
    expect((await applyRaw(cashier.client, o, "percent", 2000, reason, good)).error?.message).toBe("forbidden");
    expect((await applyRaw(cashier.client, o, "amount", 2351, reason, good)).error?.message).toBe("forbidden");
    expect(await usedAt(good)).toBeNull();
    // ...y nada de lo anterior tocó la cuenta.
    expect((await check(o.orderId)).o).toMatchObject({ version: o.version, discount_cents: 0, total_cents: 23500 });
    expect(await discountRow(o.orderId)).toBeNull();

    // Con el importe exacto (y el motivo con espacios alrededor, que se recorta) se aplica.
    const res = await applyRaw(cashier.client, o, "percent", 1000, `  ${reason} `, good);
    expect(res.error).toBeNull();
    expect(res.data).toMatchObject({ version: o.version + 1, discount_cents: 2350, total_cents: 21150 });
    o.version += 1;
    expect(await usedAt(good)).not.toBeNull();
    const s = await check(o.orderId);
    expect(s.disc).toMatchObject({
      amount_cents: 2350,
      percent_bps: 1000,
      reason,
      created_by: cashier.membershipId,
      authorized_by: a.membershipId,
    });

    // Gastado: no sirve otra vez (ni con la versión nueva, que además ya no es la suya).
    expect((await applyRaw(cashier.client, o, "percent", 1000, reason, good)).error?.message).toBe("forbidden");
    // Un monto fijo se autoriza por su importe: el mismo que se pide.
    const fixed = await mk({ amount: 700 });
    const second = await applyRaw(cashier.client, o, "amount", 700, reason, fixed);
    expect(second.error).toBeNull();
    expect(await usedAt(fixed)).not.toBeNull();
    expect((await check(o.orderId)).disc).toMatchObject({ value_cents: 700, amount_cents: 700, authorized_by: a.membershipId });
  });

  it("quien tiene discount.apply no necesita comprobante y, si manda uno, no se gasta", async () => {
    const o = await freshOrder(a);
    await add(o, p23500);
    const spare = await receipt(a, "discount.apply", o.orderId, o.version, "Cliente frecuente", 2350, manager.membershipId);
    const res = await applyRaw(manager.client, o, "percent", 1000, "Cliente frecuente", spare);
    expect(res.error).toBeNull();
    expect(await usedAt(spare)).toBeNull();
    expect((await check(o.orderId)).disc).toMatchObject({ created_by: manager.membershipId, authorized_by: null });
  });

  it("una petición mal formada es invalid y no gasta el comprobante", async () => {
    const o = await freshOrder(a, cashier.client);
    await addOk(a.orgId, cashier.client, o, p23500, 1, []);
    const id = await receipt(a, "discount.apply", o.orderId, o.version, "Motivo", 2350, cashier.membershipId);
    const bad: [string | null, number | null, string | null][] = [
      ["otro", 1000, "Motivo"],
      [null, 1000, "Motivo"],
      ["percent", 0, "Motivo"],
      ["percent", 10001, "Motivo"],
      ["percent", -5, "Motivo"],
      ["percent", null, "Motivo"],
      ["amount", 0, "Motivo"],
      ["amount", -1, "Motivo"],
      ["amount", 23501, "Motivo"],
      ["percent", 1000, ""],
      ["percent", 1000, "   "],
      ["percent", 1000, null],
      ["percent", 1000, "x".repeat(201)],
    ];
    for (const client of [cashier.client, a.client]) {
      for (const [kind, value, reason] of bad) {
        const res = await applyRaw(client, o, kind, value, reason, client === cashier.client ? id : null);
        expect(res.error?.message, JSON.stringify([kind, value, reason])).toBe("invalid");
        expect(res.error?.code).toBe("P0001");
      }
    }
    expect((await applyRaw(a.client, o, "percent", 1000, "Motivo", null, { p_expected_version: null })).error?.message).toBe("invalid");
    expect(await usedAt(id)).toBeNull();
    expect(await discountRow(o.orderId)).toBeNull();
    // Motivo de exactamente 200 caracteres: entra.
    expect((await applyRaw(a.client, o, "percent", 1000, "y".repeat(200))).error).toBeNull();

    // Cuenta sin líneas (base 0): invalid, con cualquier tipo.
    const empty = await freshOrder(a);
    expect((await applyRaw(a.client, empty, "percent", 1000, "Motivo")).error?.message).toBe("invalid");
    expect((await applyRaw(a.client, empty, "amount", 1, "Motivo")).error?.message).toBe("invalid");
    expect(await adjustmentsOf(empty.orderId)).toEqual([]);
    expect((await orderRow(empty.orderId)).version).toBe(empty.version);
  });

  it("remove_discount no pide autorización y sin descuento es conflict", async () => {
    const o = await freshOrder(a, cashier.client);
    await addOk(a.orgId, cashier.client, o, p23500, 1, []);
    await applyOk(o, "percent", 1000);
    const res = await removeRaw(cashier.client, o);
    expect(res.error).toBeNull();
    expect(res.data).toEqual({
      version: o.version + 1,
      discount_cents: 0,
      total_cents: 23500,
      tax_cents: lineTaxRef(23500, 1600, "rate"),
      subtotal_cents: 23500 - lineTaxRef(23500, 1600, "rate"),
    });
    o.version += 1;
    const s = await check(o.orderId);
    expect(s.adjustments).toEqual([]);
    expect(s.lines[0]).toMatchObject({ discount_cents: 0, tax_cents: lineTaxRef(23500, 1600, "rate") });

    const again = await removeRaw(cashier.client, o);
    expect(again.error?.message).toBe("conflict");
    expect(again.error?.code).toBe("P0001");
    expect((await orderRow(o.orderId)).version).toBe(o.version);
  });
});

// ---------------------------------------------------------------------------
// Versión, estado, sucursal y negocio
// ---------------------------------------------------------------------------

describe("versión, estado, sucursal y negocio", () => {
  it("versión vieja: stale", async () => {
    const o = await freshOrder(a);
    await add(o, p23500);
    await applyOk(o, "percent", 1000);
    for (const v of [o.version - 1, o.version + 1]) {
      const over = { p_expected_version: v };
      expect((await applyRaw(a.client, o, "percent", 500, "Motivo", null, over)).error?.message, `apply ${v}`).toBe("stale");
      expect((await removeRaw(a.client, o, over)).error?.message, `remove ${v}`).toBe("stale");
      expect((await customerRaw(a.client, o, "Luis", over)).error?.message, `customer ${v}`).toBe("stale");
    }
    // Un comprobante bueno no se gasta en una llamada stale.
    const p = await freshOrder(a, cashier.client);
    await addOk(a.orgId, cashier.client, p, p23500, 1, []);
    const id = await receipt(a, "discount.apply", p.orderId, p.version, "Motivo", 2350, cashier.membershipId);
    await addOk(a.orgId, a.client, { orderId: p.orderId, version: p.version }, cat.bebida, 1, []);
    expect((await applyRaw(cashier.client, p, "percent", 1000, "Motivo", id)).error?.message).toBe("stale");
    expect(await usedAt(id)).toBeNull();
    // Y con la versión nueva ese comprobante ya no vale: es de la versión que vio el gerente.
    p.version += 1;
    expect((await applyRaw(cashier.client, p, "percent", 1000, "Motivo", id)).error?.message).toBe("forbidden");
    expect(await usedAt(id)).toBeNull();
    expect((await check(p.orderId)).o.discount_cents).toBe(0);
    expect((await check(o.orderId)).o).toMatchObject({ version: o.version, discount_cents: 2350, customer_name: null });
  });

  it("dos descuentos simultáneos con la misma versión: uno gana y el otro es stale", async () => {
    for (let round = 0; round < 3; round++) {
      const o = await freshOrder(a);
      await add(o, p23500);
      const [x, y, z] = await Promise.all([
        applyRaw(a.client, o, "percent", 1000, "Uno"),
        applyRaw(manager.client, o, "amount", 500, "Dos"),
        a.client.rpc("add_item", {
          p_org: a.orgId,
          p_order: o.orderId,
          p_expected_version: o.version,
          p_product: cat.bebida,
          p_qty: 1,
          p_note: null,
          p_modifier_ids: [],
        }),
      ]);
      const results = [x, y, z];
      expect(results.filter((r) => !r.error)).toHaveLength(1);
      expect(results.filter((r) => r.error).map((r) => r.error!.message)).toEqual(["stale", "stale"]);
      const s = await check(o.orderId, `ronda ${round}`);
      expect(s.o.version).toBe(o.version + 1);
      expect(s.adjustments.length).toBeLessThanOrEqual(1);
    }
  });

  it("cuenta cancelada: conflict", async () => {
    const o = await freshOrder(a);
    await add(o, p23500);
    await applyOk(o, "percent", 1000);
    const before = (await discountRow(o.orderId))!;
    await cancelOrder(o);
    // Cancelar anula las líneas: la base queda en 0. El descuento NO se borra (0026): su fila
    // queda con importe 0 y conserva qué se pidió, el motivo y quién lo aplicó.
    const s = await check(o.orderId);
    expect(s.o).toMatchObject({ status: "cancelled", gross_cents: 0, discount_cents: 0, total_cents: 0, tax_cents: 0 });
    expect(s.adjustments).toEqual([{ ...before, amount_cents: 0 }]);
    expect(s.all[0]).toMatchObject({ status: "void", discount_cents: 2350 });

    for (const res of [
      await applyRaw(a.client, o, "percent", 500, "Motivo"),
      await removeRaw(a.client, o),
      await customerRaw(a.client, o, "Luis"),
    ]) {
      expect(res.error?.message).toBe("conflict");
      expect(res.error?.code).toBe("P0001");
    }
    expect((await orderRow(o.orderId)).customer_name).toBeNull();
  });

  it("set_order_customer fija y borra el nombre en mesa y para llevar", async () => {
    const takeout = await freshOrder(a, cashier.client);
    const table = await ins("dining_tables", { org_id: a.orgId, branch_id: takeout.branch, name: "Mesa 1", sort_order: 1 }, "mesa");
    const opened = await cashier.client.rpc("open_order", {
      p_org: a.orgId,
      p_branch: takeout.branch,
      p_kind: "dine_in",
      p_table: table,
      p_customer_name: null,
    });
    expect(opened.error).toBeNull();
    const dineIn: FreshOrder = { ...takeout, orderId: (opened.data as { order_id: string }).order_id, version: 1 };

    for (const o of [takeout, dineIn]) {
      await addOk(a.orgId, cashier.client, o, cat.bebida, 1, []);
      const set = await customerRaw(cashier.client, o, "  Luis Gutiérrez ");
      expect(set.error).toBeNull();
      expect(set.data).toEqual({ version: o.version + 1, customer_name: "Luis Gutiérrez" });
      o.version += 1;
      expect(await orderRow(o.orderId)).toMatchObject({ customer_name: "Luis Gutiérrez", version: o.version, total_cents: 3500 });

      // Límites del nombre: los de open_order (1 a 120 ya recortado).
      expect((await customerRaw(cashier.client, o, "x".repeat(121))).error?.message).toBe("invalid");
      expect((await customerRaw(cashier.client, o, "x", { p_expected_version: null })).error?.message).toBe("invalid");
      const long = await customerRaw(cashier.client, o, "x".repeat(120));
      expect(long.error).toBeNull();
      o.version += 1;

      for (const blank of [null, "", "   "]) {
        const cleared = await customerRaw(cashier.client, o, blank);
        expect(cleared.error, JSON.stringify(blank)).toBeNull();
        expect(cleared.data).toEqual({ version: o.version + 1, customer_name: null });
        o.version += 1;
        expect((await orderRow(o.orderId)).customer_name).toBeNull();
      }
      // No toca el dinero.
      expect((await check(o.orderId)).o.total_cents).toBe(3500);
    }
  });

  it("cuenta de otra sucursal del mismo negocio: not_found en las tres funciones", async () => {
    const o = await freshOrder(a);
    await add(o, p23500);
    await applyOk(o, "percent", 1000);
    const elsewhere = await freshOrder(a); // otra sucursal del mismo negocio, con su turno
    const over = { p_branch: elsewhere.branch };
    const id = await receipt(a, "discount.apply", o.orderId, o.version, "Motivo", 1175, cashier.membershipId);
    for (const [what, res] of [
      ["apply", await applyRaw(a.client, o, "percent", 500, "Motivo", null, over)],
      ["apply con comprobante", await applyRaw(cashier.client, o, "percent", 500, "Motivo", id, over)],
      ["remove", await removeRaw(a.client, o, over)],
      ["customer", await customerRaw(a.client, o, "Luis", over)],
      ["cuenta inexistente", await applyRaw(a.client, o, "percent", 500, "Motivo", null, { p_order: randomUUID() })],
      ["remove inexistente", await removeRaw(a.client, o, { p_order: randomUUID() })],
      ["customer inexistente", await customerRaw(a.client, o, "Luis", { p_order: randomUUID() })],
    ] as const) {
      expect(res.error?.message, what).toBe("not_found");
      expect(res.error?.code, what).toBe("P0001");
    }
    expect(await usedAt(id)).toBeNull();
    // Sucursal de otro negocio o nula: forbidden (no es una sucursal de p_org).
    for (const branch of [b.branchId, null, randomUUID()]) {
      const bad = { p_branch: branch };
      expect((await applyRaw(a.client, o, "percent", 500, "Motivo", null, bad)).error?.code).toBe("42501");
      expect((await removeRaw(a.client, o, bad)).error?.code).toBe("42501");
      expect((await customerRaw(a.client, o, "Luis", bad)).error?.code).toBe("42501");
    }
    expect((await check(o.orderId)).o).toMatchObject({ version: o.version, discount_cents: 2350, customer_name: null });
  });

  it("otro negocio: forbidden", async () => {
    const o = await freshOrder(a);
    await add(o, p23500);
    await applyOk(o, "percent", 1000);
    // El dueño de B contra la cuenta de A, diciendo la verdad (p_org = A) o mintiendo (p_org = B).
    for (const over of [{}, { p_org: b.orgId }, { p_org: b.orgId, p_branch: b.branchId }]) {
      for (const res of [
        await applyRaw(b.client, o, "percent", 500, "Motivo", null, over),
        await removeRaw(b.client, o, over),
        await customerRaw(b.client, o, "Intruso", over),
      ]) {
        // Con su propio negocio y su propia sucursal la cuenta de A simplemente no existe.
        const expected = "p_branch" in over ? ["not_found", "P0001"] : ["forbidden", "42501"];
        expect([res.error?.message, res.error?.code], JSON.stringify(over)).toEqual(expected);
      }
    }
    // El dueño de A diciendo que la cuenta es de B.
    expect((await applyRaw(a.client, o, "percent", 500, "Motivo", null, { p_org: b.orgId })).error?.code).toBe("42501");
    // Un comprobante del negocio B no sirve en A.
    const idB = await receipt(b, "discount.apply", o.orderId, o.version, "Motivo", 1175);
    const res = await applyRaw(cashier.client, o, "percent", 500, "Motivo", idB);
    expect(res.error?.message).toBe("forbidden");
    expect(await usedAt(idB)).toBeNull();
    expect((await check(o.orderId)).o).toMatchObject({ version: o.version, discount_cents: 2350, customer_name: null });
  });

  it("sin sesión nadie llama a las tres funciones", async () => {
    const o = await freshOrder(a);
    await add(o, p23500);
    // El rol de servicio no es una membresía: forbidden.
    expect((await applyRaw(db(), o, "percent", 500, "Motivo")).error?.code).toBe("42501");
    expect((await removeRaw(db(), o)).error?.code).toBe("42501");
    expect((await customerRaw(db(), o, "Luis")).error?.code).toBe("42501");
  });
});

// ---------------------------------------------------------------------------
// La tabla order_adjustments
// ---------------------------------------------------------------------------

describe("order_adjustments: solo la escriben las funciones, y solo con la cuenta abierta", () => {
  it("nadie escribe directamente en order_adjustments (42501)", async () => {
    const o = await freshOrder(a);
    await add(o, p23500);
    await applyOk(o, "percent", 1000);
    const row = (await discountRow(o.orderId))!;
    for (const client of [a.client, manager.client, cashier.client, b.client]) {
      const insert = await client.from("order_adjustments").insert({
        org_id: a.orgId,
        order_id: o.orderId,
        kind: "promotion_removed",
        promotion_id: randomUUID(),
        name_snapshot: "3x2",
        amount_cents: 0,
        reason: "Ataque",
        created_by: a.membershipId,
      });
      expect(insert.error?.code).toBe("42501");
      expect((await client.from("order_adjustments").update({ amount_cents: 23500 }).eq("id", row.id)).error?.code).toBe("42501");
      expect((await client.from("order_adjustments").delete().eq("id", row.id)).error?.code).toBe("42501");
    }
    // Los miembros del negocio la leen; otro negocio no ve nada.
    const mine = await cashier.client.from("order_adjustments").select("id, amount_cents").eq("order_id", o.orderId);
    expect(mine.data).toEqual([{ id: row.id, amount_cents: 2350 }]);
    const theirs = await b.client.from("order_adjustments").select("id").eq("order_id", o.orderId);
    expect(theirs.data).toEqual([]);
    expect((await check(o.orderId)).disc).toMatchObject({ id: row.id, amount_cents: 2350 });
  });

  it("forma de las filas: un descuento por cuenta, una promoción quitada por cuenta y promoción, y cada tipo con sus datos", async () => {
    const o = await freshOrder(a);
    await add(o, p23500);
    await applyOk(o, "percent", 1000);
    const base = { org_id: a.orgId, order_id: o.orderId };
    const promo = randomUUID();
    const insert = (row: Record<string, unknown>) => db().from("order_adjustments").insert({ ...base, ...row });
    const discount = { kind: "discount", amount_cents: 5, percent_bps: 100, reason: "Otro", created_by: a.membershipId };
    const removed = { kind: "promotion_removed", promotion_id: promo, name_snapshot: "3x2", amount_cents: 0, reason: "Motivo", created_by: a.membershipId };
    const applied = { kind: "promotion", promotion_id: promo, name_snapshot: "3x2", amount_cents: 500 };

    // Segundo descuento en la misma cuenta: índice único.
    expect((await insert(discount)).error?.code).toBe("23505");
    expect((await insert(removed)).error).toBeNull();
    expect((await insert(removed)).error?.code).toBe("23505");
    expect((await insert({ ...removed, promotion_id: randomUUID() })).error).toBeNull();
    expect((await insert(applied)).error).toBeNull();
    expect((await insert(applied)).error?.code).toBe("23505");

    const other = await freshOrder(a);
    const at = (row: Record<string, unknown>) => db().from("order_adjustments").insert({ org_id: a.orgId, order_id: other.orderId, ...row });
    for (const [what, row] of [
      ["tipo desconocido", { ...applied, kind: "otro" }],
      ["importe negativo", { ...applied, amount_cents: -1 }],
      ["promoción sin promotion_id", { ...applied, promotion_id: null }],
      ["promoción sin nombre", { ...applied, name_snapshot: null }],
      ["promoción con motivo", { ...applied, reason: "x" }],
      ["promoción con porcentaje", { ...applied, percent_bps: 100 }],
      ["descuento con porcentaje y monto", { ...discount, value_cents: 5 }],
      ["descuento sin porcentaje ni monto", { ...discount, percent_bps: null }],
      ["descuento sin motivo", { ...discount, reason: null }],
      ["descuento sin autor", { ...discount, created_by: null }],
      ["descuento con promoción", { ...discount, promotion_id: promo }],
      ["porcentaje fuera de rango", { ...discount, percent_bps: 10001 }],
      ["monto 0", { ...discount, percent_bps: null, value_cents: 0 }],
      ["motivo sin recortar", { ...discount, reason: " x " }],
      ["motivo de 201", { ...discount, reason: "x".repeat(201) }],
      ["quitada con importe", { ...removed, amount_cents: 1 }],
      ["quitada sin motivo", { ...removed, reason: null }],
      ["quitada sin autor", { ...removed, created_by: null }],
      ["quitada sin promoción", { ...removed, promotion_id: null }],
    ] as [string, Record<string, unknown>][]) {
      expect((await at(row)).error?.code, what).toBe("23514");
    }
    // Autor de otro negocio y cuenta de otro negocio: claves compuestas.
    expect((await at({ ...discount, created_by: b.membershipId })).error?.code).toBe("23503");
    expect((await db().from("order_adjustments").insert({ ...discount, org_id: b.orgId, order_id: other.orderId, created_by: b.membershipId })).error?.code).toBe("23503");
    expect(await adjustmentsOf(other.orderId)).toEqual([]);
  });

  it("con la cuenta abierta solo cambia el importe; cancelada, ni el rol de servicio inserta, cambia o borra", async () => {
    const o = await freshOrder(a);
    await add(o, p23500);
    await applyOk(o, "percent", 1000);
    const row = (await discountRow(o.orderId))!;
    const other = await freshOrder(a);
    const upd = (patch: Record<string, unknown>) => db().from("order_adjustments").update(patch).eq("id", row.id);
    for (const patch of [
      { kind: "promotion_removed" },
      { order_id: other.orderId },
      { percent_bps: 5000 },
      { percent_bps: null, value_cents: 100 },
      { reason: "Otro motivo" },
      { created_by: manager.membershipId },
      { authorized_by: manager.membershipId },
      { cap_cents: 2350 },
      { promotion_id: randomUUID() },
      { name_snapshot: "Otro" },
      { created_at: "2001-01-01T00:00:00Z" },
      { id: randomUUID() },
    ]) {
      expect((await upd(patch)).error?.message, JSON.stringify(patch)).toBe("conflict");
    }
    expect((await discountRow(o.orderId))).toEqual(row);

    // Una promoción quitada (la escribirá remove_promotion) sobrevive a la cancelación.
    const removedId = await ins(
      "order_adjustments",
      { org_id: a.orgId, order_id: o.orderId, kind: "promotion_removed", promotion_id: randomUUID(), name_snapshot: "3x2", amount_cents: 0, reason: "Motivo", created_by: a.membershipId },
      "promoción quitada",
    );
    await cancelOrder(o);
    // También el descuento (con importe 0: la base quedó en 0) sobrevive a la cancelación.
    expect((await adjustmentsOf(o.orderId)).map((x) => [x.id, x.amount_cents])).toEqual([
      [row.id, 0],
      [removedId, 0],
    ]);
    expect((await db().from("order_adjustments").delete().eq("id", row.id)).error?.message).toBe("conflict");
    expect((await db().from("order_adjustments").update({ amount_cents: 2350 }).eq("id", row.id)).error?.message).toBe("conflict");

    const frozen = () => db().from("order_adjustments");
    expect((await frozen().update({ amount_cents: 0, reason: "Otro" }).eq("id", removedId)).error?.message).toBe("conflict");
    expect((await frozen().update({ reason: "Motivo" }).eq("id", removedId)).error?.message).toBe("conflict");
    expect((await frozen().delete().eq("id", removedId)).error?.message).toBe("conflict");
    for (const extra of [
      { kind: "discount", amount_cents: 0, percent_bps: 100, reason: "Tarde", created_by: a.membershipId },
      { kind: "promotion", promotion_id: randomUUID(), name_snapshot: "3x2", amount_cents: 100 },
      { kind: "promotion_removed", promotion_id: randomUUID(), name_snapshot: "3x2", amount_cents: 0, reason: "Tarde", created_by: a.membershipId },
    ]) {
      const res = await frozen().insert({ org_id: a.orgId, order_id: o.orderId, ...extra });
      expect(res.error?.message, extra.kind).toBe("conflict");
    }
    expect((await adjustmentsOf(o.orderId)).map((x) => x.id)).toEqual([row.id, removedId]);
    // Las líneas de la cuenta cancelada tampoco cambian de descuento ni de impuesto.
    const line = (await linesOf(o.orderId))[0];
    expect((await db().from("order_items").update({ discount_cents: 0 }).eq("id", line.id)).error?.message).toBe("conflict");
    expect((await db().from("order_items").update({ tax_cents: 0 }).eq("id", line.id)).error?.message).toBe("conflict");
  });

  it("una línea enviada solo cambia descuento e impuesto juntos y coherentes; nunca al enviar o anular", async () => {
    const o = await freshOrder(a);
    const l = await add(o, p23500); // impuesto 3241
    const upd = (patch: Record<string, unknown>) => db().from("order_items").update(patch).eq("id", l.item_id);
    const sentAt = new Date().toISOString();
    // Nace sin descuento y nunca con más descuento que su importe.
    const copy = { ...(await linesOf(o.orderId))[0] } as Record<string, unknown>;
    delete copy.id;
    expect((await db().from("order_items").insert({ ...copy, discount_cents: 1 })).error?.message).toBe("conflict");
    expect((await upd({ discount_cents: 23501 })).error?.code).toBe("23514");
    expect((await upd({ discount_cents: -1 })).error?.code).toBe("23514");
    // Enviar no toca el dinero.
    expect((await upd({ sent_at: sentAt, round: 1, discount_cents: 2350, tax_cents: lineTaxRef(21150, 1600, "rate") })).error?.message).toBe("conflict");
    expect((await upd({ sent_at: sentAt, round: 1 })).error).toBeNull();
    // Enviada: el impuesto debe ser el del neto.
    expect((await upd({ tax_cents: 1 })).error?.message).toBe("conflict");
    expect((await upd({ discount_cents: 2350 })).error?.message).toBe("conflict");
    expect((await upd({ discount_cents: 2350, tax_cents: 3241 })).error?.message).toBe("conflict");
    expect((await upd({ discount_cents: 2350, tax_cents: lineTaxRef(21150, 1600, "rate"), qty: 2 })).error?.message).toBe("conflict");
    expect((await upd({ discount_cents: 2350, tax_cents: lineTaxRef(21150, 1600, "rate"), line_total_cents: 23501 })).error?.message).toBe("conflict");
    expect((await upd({ discount_cents: 2350, tax_cents: lineTaxRef(21150, 1600, "rate") })).error).toBeNull();
    // Anular no toca el dinero, y anulada es final.
    const voidData = { status: "void", voided_by: a.membershipId, void_reason: "Se cayó", voided_at: sentAt };
    expect((await upd({ ...voidData, discount_cents: 0, tax_cents: 3241 })).error?.message).toBe("conflict");
    expect((await upd(voidData)).error).toBeNull();
    expect((await upd({ discount_cents: 0, tax_cents: 3241 })).error?.message).toBe("conflict");
    expect((await linesOf(o.orderId))[0]).toMatchObject({ status: "void", discount_cents: 2350, tax_cents: lineTaxRef(21150, 1600, "rate") });
  });

  it("los importes de una cuenta no se descuadran ni con el rol de servicio: total = gross − descuento", async () => {
    const o = await freshOrder(a);
    await add(o, p23500);
    const upd = (patch: Record<string, unknown>) => db().from("orders").update(patch).eq("id", o.orderId);
    for (const patch of [{ total_cents: 1 }, { gross_cents: 1 }, { discount_cents: 1 }, { discount_cents: 23501, total_cents: 0 }, { gross_cents: -1 }, { discount_cents: -1 }]) {
      expect((await upd(patch)).error?.code, JSON.stringify(patch)).toBe("23514");
    }
    expect(await orderRow(o.orderId)).toMatchObject({ gross_cents: 23500, discount_cents: 0, total_cents: 23500 });
  });
});

// ---------------------------------------------------------------------------
// Arreglos de la revisión de la Tarea 3 (migración 0026)
// ---------------------------------------------------------------------------

describe("tope autorizado, porcentaje que redondea a 0, base 0 y turno cerrado (0026)", () => {
  const closeShiftRaw = (client: SupabaseClient, shift: string) =>
    closeShiftIn(client, a.orgId, shift, 50000);

  /** Cierra un turno a la fuerza (rol de servicio): deja una cuenta abierta en un turno cerrado. */
  async function forceClose(shift: string) {
    const res = await db()
      .from("shifts")
      .update({ status: "closed", closed_by: a.membershipId, closed_at: new Date().toISOString(), expected_cash_cents: 0, counted_cash_cents: 0, difference_cents: 0, expected_card_cents: 0, counted_card_cents: 0, difference_card_cents: 0, expected_transfer_cents: 0, counted_transfer_cents: 0, difference_transfer_cents: 0, tips_cents: 0 })
      .eq("id", shift);
    if (res.error) throw new Error(`cerrar turno: ${res.error.message}`);
  }

  it("cortesía del 100 % con comprobante sobre $10: al agregar $1,000 el descuento queda en $10 y el total sube", async () => {
    const chicle = await product("Chicle", 1000, "IVA 16 %");
    const fiesta = await product("Fiesta", 100_000, "IVA 16 %");
    const o = await freshOrder(a, cashier.client);
    const first = await addOk(a.orgId, cashier.client, o, chicle, 1, []);
    const id = await receipt(a, "discount.apply", o.orderId, o.version, "Cortesía", 1000, cashier.membershipId);
    const res = await applyRaw(cashier.client, o, "percent", 10000, "Cortesía", id);
    expect(res.error).toBeNull();
    expect(res.data).toMatchObject({ discount_cents: 1000, total_cents: 0 });
    o.version += 1;
    expect((await check(o.orderId)).disc).toMatchObject({ percent_bps: 10000, cap_cents: 1000, amount_cents: 1000, authorized_by: a.membershipId });

    // El cajero agrega $1,000.00 (solo necesita order.manage): el gerente autorizó $10.00.
    const added = await addOk(a.orgId, cashier.client, o, fiesta, 1, []);
    expect(added).toMatchObject({ gross_cents: 101_000, discount_cents: 1000, total_cents: 100_000 });
    let s = await check(o.orderId);
    expect(s.disc).toMatchObject({ percent_bps: 10000, cap_cents: 1000, amount_cents: 1000 });
    expect(s.lines.map((l) => l.discount_cents)).toEqual(prorateRef(1000, [1000, 100_000]));

    // El tope es un máximo sobre la cuenta entera: aunque se quite la línea original, el
    // 100 % de lo que queda sigue topado a $10.00.
    await removeItem(o, first.item_id);
    s = await check(o.orderId);
    expect(s.o).toMatchObject({ gross_cents: 100_000, discount_cents: 1000, total_cents: 99_000 });

    // Para descontar más hace falta OTRO comprobante, por el importe nuevo.
    const short = await receipt(a, "discount.apply", o.orderId, o.version, "Cortesía", 1000, cashier.membershipId);
    expect((await applyRaw(cashier.client, o, "percent", 10000, "Cortesía", short)).error?.message).toBe("forbidden");
    expect(await usedAt(short)).toBeNull();
    const fresh = await receipt(a, "discount.apply", o.orderId, o.version, "Cortesía", 100_000, cashier.membershipId);
    const again = await applyRaw(cashier.client, o, "percent", 10000, "Cortesía", fresh);
    expect(again.error).toBeNull();
    expect(again.data).toMatchObject({ discount_cents: 100_000, total_cents: 0 });
    o.version += 1;
    expect((await check(o.orderId)).disc).toMatchObject({ cap_cents: 100_000, amount_cents: 100_000 });
  });

  it("el tope no sube el descuento: 50 % con comprobante baja con la base y vuelve solo hasta lo autorizado", async () => {
    const o = await freshOrder(a, cashier.client);
    await addOk(a.orgId, cashier.client, o, cat.bebida, 1, []); // 3500
    const second = await addOk(a.orgId, cashier.client, o, p1005, 1, []); // 1005
    const id = await receipt(a, "discount.apply", o.orderId, o.version, "Mitad", 2253, cashier.membershipId); // (4505 × 5000 + 5000) / 10000
    expect((await applyRaw(cashier.client, o, "percent", 5000, "Mitad", id)).error).toBeNull();
    o.version += 1;
    expect((await check(o.orderId)).disc).toMatchObject({ cap_cents: 2253, amount_cents: 2253 });
    await removeItem(o, second.item_id);
    expect((await check(o.orderId)).disc).toMatchObject({ cap_cents: 2253, amount_cents: 1750 });
    await add(o, p23500);
    const s = await check(o.orderId);
    expect(s.disc).toMatchObject({ cap_cents: 2253, amount_cents: 2253 });
    expect(s.o).toMatchObject({ gross_cents: 27000, discount_cents: 2253, total_cents: 24747 });

    // Un monto fijo con comprobante: su tope es el propio monto.
    const f = await freshOrder(a, cashier.client);
    await addOk(a.orgId, cashier.client, f, cat.bebida, 1, []);
    const fixed = await receipt(a, "discount.apply", f.orderId, f.version, "Vale", 700, cashier.membershipId);
    expect((await applyRaw(cashier.client, f, "amount", 700, "Vale", fixed)).error).toBeNull();
    f.version += 1;
    await add(f, p23500);
    expect((await check(f.orderId)).disc).toMatchObject({ value_cents: 700, cap_cents: 700, amount_cents: 700 });
  });

  it("sin comprobante (permiso propio) el porcentaje sigue a la cuenta, sin tope", async () => {
    const chicle = await product("Chicle 2", 1000, "IVA 16 %");
    const fiesta = await product("Fiesta 2", 100_000, "IVA 16 %");
    for (const client of [a.client, manager.client]) {
      const o = await freshOrder(a);
      await add(o, chicle);
      const out = await applyOk(o, "percent", 10000, "Cortesía", client);
      expect(out).toMatchObject({ discount_cents: 1000, total_cents: 0 });
      const added = await add(o, fiesta);
      expect(added).toMatchObject({ gross_cents: 101_000, discount_cents: 101_000, total_cents: 0 });
      expect((await check(o.orderId)).disc).toMatchObject({ percent_bps: 10000, cap_cents: null, authorized_by: null, amount_cents: 101_000 });
    }
    // Con permiso propio un comprobante de más ni se gasta ni deja tope.
    const o = await freshOrder(a);
    await add(o, chicle);
    const spare = await receipt(a, "discount.apply", o.orderId, o.version, "Cortesía", 1000, manager.membershipId);
    expect((await applyRaw(manager.client, o, "percent", 10000, "Cortesía", spare)).error).toBeNull();
    expect(await usedAt(spare)).toBeNull();
    expect((await check(o.orderId)).disc).toMatchObject({ cap_cents: null, authorized_by: null });
  });

  it("un porcentaje que redondea a $0.00 es invalid y no gasta el comprobante", async () => {
    const o = await freshOrder(a, cashier.client);
    await addOk(a.orgId, cashier.client, o, p1005, 1, []);
    // 1005 × 4 bps = 0.402 → 0; con 5 bps = 0.5025 → 1 (mitad hacia arriba).
    const zero = await receipt(a, "discount.apply", o.orderId, o.version, "Simbólico", 0, cashier.membershipId);
    for (const bps of [1, 4]) {
      const res = await applyRaw(cashier.client, o, "percent", bps, "Simbólico", zero);
      expect(res.error?.message, `${bps} bps`).toBe("invalid");
      expect(res.error?.code).toBe("P0001");
      expect((await applyRaw(a.client, o, "percent", bps, "Simbólico")).error?.message, `${bps} bps con permiso`).toBe("invalid");
    }
    expect(await usedAt(zero)).toBeNull();
    expect(await discountRow(o.orderId)).toBeNull();
    expect((await orderRow(o.orderId)).version).toBe(o.version);
    // No reemplaza (ni borra) un descuento que ya estaba.
    await applyOk(o, "percent", 1000);
    const kept = (await discountRow(o.orderId))!;
    expect((await applyRaw(a.client, o, "percent", 4, "Simbólico")).error?.message).toBe("invalid");
    expect(await discountRow(o.orderId)).toEqual(kept);
    // El primer porcentaje que ya da un centavo entra.
    expect((await applyOk(o, "percent", 5, "Simbólico")).discount_cents).toBe(1);
    await check(o.orderId);
  });

  it("base 0: aplicar es invalid sin gastar el comprobante; al recalcular la fila queda en 0 y no se pierde, tampoco al cancelar", async () => {
    // Aplicar con base 0 (cuenta sin líneas): invalid.
    const o = await freshOrder(a, cashier.client);
    const zero = await receipt(a, "discount.apply", o.orderId, o.version, "Cortesía", 0, cashier.membershipId);
    for (const [kind, value] of [
      ["percent", 10000],
      ["amount", 1],
    ] as const) {
      expect((await applyRaw(cashier.client, o, kind, value, "Cortesía", zero)).error?.message).toBe("invalid");
      expect((await applyRaw(a.client, o, kind, value, "Cortesía")).error?.message).toBe("invalid");
    }
    expect(await usedAt(zero)).toBeNull();
    expect(await adjustmentsOf(o.orderId)).toEqual([]);

    // Descuento con comprobante; después se quitan todas las líneas (base 0).
    const line = await addOk(a.orgId, cashier.client, o, p23500, 1, []);
    const id = await receipt(a, "discount.apply", o.orderId, o.version, "Cortesía", 23500, cashier.membershipId);
    expect((await applyRaw(cashier.client, o, "percent", 10000, "Cortesía", id)).error).toBeNull();
    o.version += 1;
    const row = (await discountRow(o.orderId))!;
    await removeItem(o, line.item_id);
    let s = await check(o.orderId);
    expect(s.o).toMatchObject({ gross_cents: 0, discount_cents: 0, total_cents: 0 });
    // La MISMA fila, con importe 0: quién lo pidió, quién lo autorizó, por qué y hasta cuánto.
    expect(s.adjustments).toEqual([{ ...row, amount_cents: 0 }]);
    expect(row).toMatchObject({ created_by: cashier.membershipId, authorized_by: a.membershipId, cap_cents: 23500, reason: "Cortesía" });
    // Con base 0 no se puede aplicar otro encima (y el intento no borra el que hay).
    expect((await applyRaw(a.client, o, "percent", 500, "Otro")).error?.message).toBe("invalid");
    expect(await discountRow(o.orderId)).toEqual({ ...row, amount_cents: 0 });

    // Vuelve a haber líneas: el descuento sigue ahí, hasta el tope autorizado.
    await add(o, pCaro);
    s = await check(o.orderId);
    expect(s.disc).toMatchObject({ id: row.id, amount_cents: 23500 });
    expect(s.o.total_cents).toBe(2_000_000_000 - 23500);

    // Cancelar (anula todo: base 0): la fila se conserva con importe 0 y queda inmutable.
    await send(o);
    await cancelOrder(o);
    s = await check(o.orderId);
    expect(s.o).toMatchObject({ status: "cancelled", gross_cents: 0, discount_cents: 0, total_cents: 0 });
    expect(s.adjustments).toEqual([{ ...row, amount_cents: 0 }]);
    expect(s.all.filter((l) => l.status === "void").map((l) => l.discount_cents)).toEqual([23500]);
    expect((await db().from("order_adjustments").delete().eq("id", row.id)).error?.message).toBe("conflict");

    // remove_discount sobre una fila en 0 funciona como siempre.
    const p = await freshOrder(a);
    const only = await add(p, cat.bebida);
    await applyOk(p, "amount", 500);
    await removeItem(p, only.item_id);
    expect((await check(p.orderId)).disc).toMatchObject({ value_cents: 500, amount_cents: 0 });
    const removed = await removeRaw(a.client, p);
    expect(removed.error).toBeNull();
    expect(await adjustmentsOf(p.orderId)).toEqual([]);
  });

  it("turno cerrado: no_open_shift en las tres funciones, sin gastar el comprobante", async () => {
    const o = await freshOrder(a, cashier.client);
    await addOk(a.orgId, cashier.client, o, p23500, 1, []);
    await applyOk(o, "percent", 1000);
    const id = await receipt(a, "discount.apply", o.orderId, o.version, "Motivo", 1175, cashier.membershipId);
    await forceClose(o.shift);
    for (const [what, res] of [
      ["apply", await applyRaw(a.client, o, "percent", 500, "Motivo")],
      ["apply con comprobante", await applyRaw(cashier.client, o, "percent", 500, "Motivo", id)],
      ["remove", await removeRaw(a.client, o)],
      ["customer", await customerRaw(a.client, o, "Luis")],
    ] as const) {
      expect(res.error?.message, what).toBe("no_open_shift");
      expect(res.error?.code, what).toBe("P0001");
    }
    expect(await usedAt(id)).toBeNull();
    expect((await check(o.orderId)).o).toMatchObject({ version: o.version, discount_cents: 2350, customer_name: null });
    // La versión se mira después del turno: con turno cerrado ni siquiera llega a `stale`.
    expect((await applyRaw(a.client, o, "percent", 500, "Motivo", null, { p_expected_version: o.version - 1 })).error?.message).toBe("no_open_shift");
  });

  it("carrera contra close_shift: el descuento espera al cierre en curso (turno antes que cuenta) y el cierre espera al descuento", async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const other = new Client({ connectionString: loadLocalEnv().dbUrl });
    await other.connect();
    try {
      // 1. Un cierre en curso tiene el turno `for update`: apply_discount se queda esperando
      //    (no lee la cuenta ni gasta nada) y, cuando el cierre confirma, ve el turno cerrado.
      const o = await freshOrder(a, cashier.client);
      await addOk(a.orgId, cashier.client, o, p23500, 1, []);
      const id = await receipt(a, "discount.apply", o.orderId, o.version, "Motivo", 2350, cashier.membershipId);
      await other.query("begin");
      await other.query("select 1 from public.shifts where id = $1 for update", [o.shift]);
      let settled = false;
      const pending = applyRaw(cashier.client, o, "percent", 1000, "Motivo", id).then((r) => {
        settled = true;
        return r;
      });
      await sleep(600);
      expect(settled, "apply_discount espera al candado del turno").toBe(false);
      await other.query(
        `update public.shifts
            set status = 'closed', closed_by = $2, closed_at = clock_timestamp(),
                expected_cash_cents = 0, counted_cash_cents = 0, difference_cents = 0,
                expected_card_cents = 0, counted_card_cents = 0, difference_card_cents = 0,
                expected_transfer_cents = 0, counted_transfer_cents = 0, difference_transfer_cents = 0,
                tips_cents = 0
          where id = $1`,
        [o.shift, a.membershipId],
      );
      await other.query("commit");
      const lost = await pending;
      expect(lost.error?.message).toBe("no_open_shift");
      expect(await usedAt(id)).toBeNull();
      expect((await check(o.orderId)).o).toMatchObject({ version: o.version, discount_cents: 0 });

      // 2. Al revés: una operación de cuenta en curso tiene el turno `for share`; close_shift
      //    (que lo pide `for update`) espera, y después decide con lo que quedó confirmado.
      const p = await freshOrder(a);
      await add(p, p23500);
      await other.query("begin");
      await other.query("select 1 from public.shifts where id = $1 for share", [p.shift]);
      settled = false;
      const closing = closeShiftRaw(a.client, p.shift).then((r) => {
        settled = true;
        return r;
      });
      await sleep(600);
      expect(settled, "close_shift espera a la operación en curso").toBe(false);
      await other.query("commit");
      expect((await closing).error?.message).toBe("open_orders");

      // 3. De verdad a la vez, varias veces: nunca hay interbloqueo ni un descuento en un turno
      //    cerrado. Con la cuenta abierta el cierre se rechaza y el descuento entra.
      for (let round = 0; round < 5; round++) {
        const q = await freshOrder(a);
        await add(q, p23500);
        const [closed, applied] = await Promise.all([closeShiftRaw(a.client, q.shift), applyRaw(a.client, q, "percent", 1000, "Carrera")]);
        expect(closed.error?.message, `ronda ${round}`).toBe("open_orders");
        expect(applied.error, `ronda ${round}`).toBeNull();
        expect((await check(q.orderId)).o).toMatchObject({ discount_cents: 2350, version: q.version + 1 });
      }
      // Y con la cuenta ya cancelada: el cierre entra y el descuento responde conflict (la
      // cuenta ya no está abierta), gane quien gane el candado del turno.
      const z = await freshOrder(a);
      await add(z, p23500);
      await cancelOrder(z);
      const [closed, applied] = await Promise.all([closeShiftRaw(a.client, z.shift), applyRaw(a.client, z, "percent", 1000, "Carrera")]);
      expect(closed.error).toBeNull();
      expect(applied.error?.message).toBe("conflict");
    } finally {
      await other.query("rollback").catch(() => undefined);
      await other.end();
    }
  }, 60_000);
});
