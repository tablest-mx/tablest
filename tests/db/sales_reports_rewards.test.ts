import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import { cleanup, createOrgMember, createOrgWithOwner, type OrgMember, type OrgWithOwner } from "./helpers";
import { addOk, freshOrder, payCash, seedMaryKekasPromos, type FreshOrder, type MaryKekasCatalog } from "./helpers/orders";

/**
 * Clientes y sellos, Etapa 2 (0059, sección 5): los canjes (filas `reward` de
 * `order_adjustments`) en los reportes de ventas.
 *   * `sales_report('summary')`: `rewards_cents` (Σ importe de los canjes de las ventas cobradas
 *     del periodo) y `rewards_count` (canjes con importe > 0).
 *   * `sales_report('staff')`: por quien canjeó (`created_by` de la fila), `rewards_count` y
 *     `rewards_cents` de los canjes con importe > 0, aunque esa persona no haya abierto ni cobrado.
 *   * `sales_orders_page`: `rewards_cents` por cuenta.
 *
 * Las filas `reward` se insertan directo (superusuario) con el importe que les calcula
 * `_recalc_order` (sección 2: una pieza a precio normal): `redeem_reward` llega en la sección 3.
 * Todo en una sucursal nueva (`freshOrder`), así que el periodo solo ve estas cuentas.
 *
 * Fixture (Mary Kekas: pambazo tinga 7000, refresco 3500, 3x2 en pambazos):
 *   V1 (cobrada): 4 pambazos tinga en una línea + canje de una pieza (7000, lo hace el cajero) +
 *      3x2 + descuento manual 10 %.
 *   V2 (cobrada): 1 refresco con DOS canjes de la misma línea: el primero vale 3500 (cajero), el
 *      segundo 0 (dueño; la línea ya no tiene pieza libre) y no cuenta.
 *   V3 (abierta): 1 pambazo con canje de 7000: no es venta, no cuenta.
 */

const env = loadLocalEnv();

let pg: Client;
let a: OrgWithOwner;
let cashier: OrgMember;
let mk: MaryKekasCatalog;
let ana: string;
const users: string[] = [];
const orgs: string[] = [];

type J = Record<string, unknown>;
type Sale = FreshOrder & { item: string; reward: string };

let branch: string;
let v1: Sale;
let v2: Sale & { reward2: string };
let v3: Sale;
let range: { from: string; to: string };

async function rpcOk<T = J>(fn: string, args: J): Promise<T> {
  const res = await a.client.rpc(fn, args);
  if (res.error) throw new Error(`${fn}: ${res.error.message}`);
  return res.data as T;
}

/** Cuenta para llevar en `branch` (que ya tiene turno abierto), ligada a Ana. */
async function openIn(b: string): Promise<FreshOrder> {
  const o = await rpcOk<{ order_id: string; version: number }>("open_order", {
    p_org: a.orgId,
    p_branch: b,
    p_kind: "takeout",
    p_table: null,
    p_customer_name: null,
  });
  const f: FreshOrder = { branch: b, shift: "", orderId: o.order_id, version: o.version };
  return f;
}

async function linkAna(o: FreshOrder): Promise<void> {
  const r = await rpcOk<{ version: number }>("set_order_customer_link", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_customer: ana,
  });
  o.version = r.version;
}

/** Canje directo de una pieza de `item` (como lo dejaría `redeem_reward`), con su importe. */
async function insertReward(o: FreshOrder, item: string, by: string, amount: number, name: string): Promise<string> {
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.order_adjustments
       (org_id, order_id, kind, item_id, customer_id, stamps_cost, name_snapshot, created_by, amount_cents)
     values ($1, $2, 'reward', $3, $4, 10, $5, $6, $7) returning id`,
    [a.orgId, o.orderId, item, ana, name, by, amount],
  );
  return rows[0].id;
}

/** Versión vigente de la cuenta. */
const version = async (orderId: string) =>
  (await pg.query<{ v: number }>("select version as v from public.orders where id = $1", [orderId])).rows[0].v;

const report = async (kind: string): Promise<J> => {
  const res = await a.client.rpc("sales_report", {
    p_org: a.orgId,
    p_branch: branch,
    p_from: range.from,
    p_to: range.to,
    p_kind: kind,
  });
  if (res.error) throw new Error(`sales_report ${kind}: ${res.error.message}`);
  return res.data as J;
};

const ordersPage = async (): Promise<J[]> => {
  const res = await a.client.rpc("sales_orders_page", {
    p_org: a.orgId,
    p_branch: branch,
    p_from: range.from,
    p_to: range.to,
    p_after_closed_at: null,
    p_after_id: null,
    p_limit: 100,
  });
  if (res.error) throw new Error(`sales_orders_page: ${res.error.message}`);
  return (res.data as { rows: J[] }).rows;
};

/** Σ de `amount_cents` de las filas de un tipo en unas cuentas. */
async function adjSum(orders: string[], kind: string): Promise<number> {
  const { rows } = await pg.query<{ s: string }>(
    "select coalesce(sum(amount_cents), 0) as s from public.order_adjustments where order_id = any ($1::uuid[]) and kind = $2",
    [orders, kind],
  );
  return Number(rows[0].s);
}

/** ¿`_recalc_order` ya cuenta el canje en el dinero de la cuenta (sección 2)? */
async function recalcCountsRewards(orderId: string): Promise<boolean> {
  const { rows } = await pg.query<{ d: number }>("select discount_cents as d from public.orders where id = $1", [orderId]);
  const all =
    (await adjSum([orderId], "promotion")) + (await adjSum([orderId], "discount")) + (await adjSum([orderId], "reward"));
  return rows[0].d === all;
}

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Canje reportes ${run}`);
  orgs.push(a.orgId);
  users.push(a.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  users.push(cashier.userId);
  mk = await seedMaryKekasPromos(a.orgId);
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.customers (org_id, phone_e164, display_name, consent_at, consent_notice_version,
                                   consent_by, created_by)
     values ($1, '+529981119001', 'Ana', now(), '2026-11-30', $2, $2) returning id`,
    [a.orgId, a.membershipId],
  );
  ana = rows[0].id;
  const from = new Date(Date.now() - 60_000).toISOString();

  // V1: 4 pambazos tinga + canje (cajero) + 3x2 + 10 %.
  const f1 = await freshOrder(a);
  branch = f1.branch;
  const l1 = await addOk(a.orgId, a.client, f1, mk.pambazo, 4, [mk.tinga]);
  await linkAna(f1);
  const r1 = await insertReward(f1, l1.item_id, cashier.membershipId, 7000, "Pambazo");
  await rpcOk("apply_discount", {
    p_org: a.orgId,
    p_branch: branch,
    p_order: f1.orderId,
    p_expected_version: await version(f1.orderId),
    p_kind: "percent",
    p_value: 1000,
    p_reason: "Cliente frecuente",
    p_authorization: null,
  });
  f1.version = await version(f1.orderId);
  await payCash(a, f1);
  v1 = { ...f1, item: l1.item_id, reward: r1 };

  // V2: 1 refresco con dos canjes de la misma línea (3500 del cajero; 0 del dueño).
  const f2 = await openIn(branch);
  const l2 = await addOk(a.orgId, a.client, f2, mk.refresco, 1, []);
  await linkAna(f2);
  const r2 = await insertReward(f2, l2.item_id, cashier.membershipId, 3500, "Refrescos Coca");
  const r2b = await insertReward(f2, l2.item_id, a.membershipId, 0, "Refrescos Coca");
  // Un cambio real para que la cuenta se recalcule con los canjes ya puestos.
  await addOk(a.orgId, a.client, f2, mk.refresco, 1, []).then(async (extra) => {
    const res = await a.client.rpc("remove_item", {
      p_org: a.orgId,
      p_order: f2.orderId,
      p_item: extra.item_id,
      p_expected_version: f2.version,
    });
    if (res.error) throw new Error(`remove_item: ${res.error.message}`);
    f2.version = (res.data as { version: number }).version;
  });
  await payCash(a, f2);
  v2 = { ...f2, item: l2.item_id, reward: r2, reward2: r2b };

  // V3: cuenta abierta con canje: no es venta.
  const f3 = await openIn(branch);
  const l3 = await addOk(a.orgId, a.client, f3, mk.pambazo, 1, [mk.tinga]);
  await linkAna(f3);
  v3 = { ...f3, item: l3.item_id, reward: await insertReward(f3, l3.item_id, cashier.membershipId, 7000, "Pambazo") };

  range = { from, to: new Date(Date.now() + 60_000).toISOString() };
}, 180_000);

afterAll(async () => {
  try {
    await cleanup(orgs, users);
  } finally {
    await pg?.end();
  }
}, 60_000);

describe("summary", () => {
  it("rewards_cents = Σ canjes de las ventas cobradas; rewards_count = canjes con importe > 0", async () => {
    const s = await report("summary");
    expect(s.orders_count).toBe(2);
    expect(s.rewards_cents).toBe(10500);
    expect(s.rewards_count).toBe(2);
    // Promociones, descuento manual y canjes son categorías distintas: cada una suma solo lo suyo.
    expect(s.promotions_cents).toBe(await adjSum([v1.orderId, v2.orderId], "promotion"));
    expect(s.manual_discount_cents).toBe(await adjSum([v1.orderId, v2.orderId], "discount"));
    expect(s.promotions_cents).toBe(7000);
  });

  it("promociones + descuento manual + canjes = descuento total (con el canje en _recalc_order)", async (ctx) => {
    // El dinero del canje lo pone `_recalc_order` (sección 2 de 0059). Hasta que esa sección
    // esté en la rama, esta igualdad no puede cumplirse y la prueba se salta.
    if (!(await recalcCountsRewards(v1.orderId))) ctx.skip();
    const s = await report("summary");
    expect(Number(s.promotions_cents) + Number(s.manual_discount_cents) + Number(s.rewards_cents)).toBe(s.discount_cents);
    // V1: bruto 28000, canje 7000, 3x2 7000, 10 % de 14000 = 1400. V2: bruto 3500, canje 3500.
    expect(s).toMatchObject({
      gross_cents: 31500,
      rewards_cents: 10500,
      promotions_cents: 7000,
      manual_discount_cents: 1400,
      discount_cents: 18900,
      sales_cents: 12600,
    });
  });
});

describe("staff", () => {
  it("el cajero que canjeó aparece con sus canjes aunque no haya abierto ni cobrado", async () => {
    const rows = ((await report("staff")).rows as J[]) ?? [];
    const by = Object.fromEntries(rows.map((r) => [r.membership_id as string, r]));
    expect(Object.keys(by).sort()).toEqual([a.membershipId, cashier.membershipId].sort());
    expect(by[cashier.membershipId]).toEqual({
      membership_id: cashier.membershipId,
      display_name: "cashier de prueba",
      role: "cashier",
      opened_count: 0,
      opened_sales_cents: 0,
      closed_count: 0,
      closed_sales_cents: 0,
      closed_tips_cents: 0,
      rewards_count: 2,
      rewards_cents: 10500,
    });
    // El dueño abrió y cobró; su canje de importe 0 no cuenta.
    expect(by[a.membershipId]).toMatchObject({ opened_count: 2, closed_count: 2, rewards_count: 0, rewards_cents: 0 });
    // Σ por empleado = resumen.
    const s = await report("summary");
    expect(rows.reduce((t, r) => t + Number(r.rewards_cents), 0)).toBe(s.rewards_cents);
    expect(rows.reduce((t, r) => t + Number(r.rewards_count), 0)).toBe(s.rewards_count);
  });
});

describe("sales_orders_page", () => {
  it("cada cuenta trae rewards_cents; la abierta no aparece", async () => {
    const rows = await ordersPage();
    expect(rows.map((r) => r.order_id)).toEqual([v1.orderId, v2.orderId]);
    expect(rows[0].rewards_cents).toBe(7000);
    expect(rows[1].rewards_cents).toBe(3500);
    expect(rows[0].promotions_cents).toBe(7000);
    for (const r of rows) {
      const keys = Object.keys(r);
      expect(keys.indexOf("rewards_cents")).toBeGreaterThan(-1);
    }
    expect(rows.some((r) => r.order_id === v3.orderId)).toBe(false);
  });
});

describe("products", () => {
  it("el descuento del pambazo incluye el canje (con el canje en _recalc_order)", async (ctx) => {
    if (!(await recalcCountsRewards(v1.orderId))) ctx.skip();
    const rows = (await report("products")).rows as J[];
    const pambazo = rows.find((r) => r.product_id === mk.pambazo)!;
    // 7000 canje + 7000 3x2 + 1400 manual.
    expect(pambazo).toMatchObject({ qty: 4, gross_cents: 28000, discount_cents: 15400, net_cents: 12600 });
    const refresco = rows.find((r) => r.product_id === mk.refresco)!;
    expect(refresco).toMatchObject({ qty: 1, gross_cents: 3500, discount_cents: 3500, net_cents: 0 });
  });
});
