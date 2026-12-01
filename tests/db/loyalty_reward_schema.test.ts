import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import { adminClient, cleanup, createOrgWithOwner, type OrgWithOwner } from "./helpers";
import { addOk, freshOrder, payCash, seedKitchenCatalog, type FreshOrder, type KitchenCatalog } from "./helpers/orders";

/**
 * Clientes y sellos, Etapa 2 (0059, sección 1): columnas de canje en `order_adjustments`
 * (`item_id`, `customer_id`, `stamps_cost`), checks por tipo, guardia de inmutabilidad, FK del
 * libro a la fila del canje y bloqueo del cliente de una cuenta con canjes
 * (`orders_reward_customer_lock`). Las filas `reward` se insertan directo (superusuario): las
 * funciones de canje llegan en la sección 3.
 */

const env = loadLocalEnv();

let pg: Client;
let a: OrgWithOwner;
let catalog: KitchenCatalog;
let ana: string;
let beto: string;
const users: string[] = [];
const orgs: string[] = [];

type Order = FreshOrder & { item: string };

async function insertCustomer(phone: string, name: string): Promise<string> {
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.customers (org_id, phone_e164, display_name, consent_at, consent_notice_version,
                                   consent_by, created_by)
     values ($1, $2, $3, now(), '2026-11-30', $4, $4) returning id`,
    [a.orgId, phone, name, a.membershipId],
  );
  return rows[0].id;
}

const link = (o: Order, customer: string | null) =>
  a.client.rpc("set_order_customer_link", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_customer: customer,
  });

/** Cuenta abierta con un agua (3500) ligada a `customer` (o sin cliente). */
async function openOrder(customer: string | null = ana): Promise<Order> {
  const f = await freshOrder(a);
  const line = await addOk(a.orgId, a.client, f, catalog.bebida, 2, []);
  const o: Order = { ...f, item: line.item_id };
  if (customer) {
    const res = await link(o, customer);
    if (res.error) throw new Error(`set_order_customer_link: ${res.error.message}`);
    o.version = (res.data as { version: number }).version;
  }
  return o;
}

type RewardRow = Partial<{
  kind: string;
  item_id: string | null;
  customer_id: string | null;
  stamps_cost: number | null;
  name_snapshot: string | null;
  created_by: string | null;
  cap_cents: number | null;
  percent_bps: number | null;
  value_cents: number | null;
  promotion_id: string | null;
  reason: string | null;
}>;

/** Inserta una fila en `order_adjustments` (por omisión, un canje válido de la línea de `o`). */
async function insertAdjustment(o: Order, row: RewardRow = {}): Promise<string> {
  const r = {
    kind: "reward",
    item_id: o.item,
    customer_id: ana,
    stamps_cost: 10,
    name_snapshot: "Agua de horchata",
    created_by: a.membershipId,
    cap_cents: 5000,
    percent_bps: null,
    value_cents: null,
    promotion_id: null,
    reason: null,
    ...row,
  };
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.order_adjustments
       (org_id, order_id, kind, item_id, customer_id, stamps_cost, name_snapshot, created_by,
        cap_cents, percent_bps, value_cents, promotion_id, reason, amount_cents)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 0) returning id`,
    [
      a.orgId, o.orderId, r.kind, r.item_id, r.customer_id, r.stamps_cost, r.name_snapshot,
      r.created_by, r.cap_cents, r.percent_bps, r.value_cents, r.promotion_id, r.reason,
    ],
  );
  return rows[0].id;
}

async function pgError(p: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    return e as { code?: string; message: string };
  }
  throw new Error("se esperaba un error");
}

const orderVersion = async (o: Order) =>
  (await pg.query<{ version: number; customer_id: string | null }>(
    "select version, customer_id from public.orders where id = $1",
    [o.orderId],
  )).rows[0];

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Canje esquema ${run}`);
  orgs.push(a.orgId);
  users.push(a.userId);
  catalog = await seedKitchenCatalog(a.orgId);
  ana = await insertCustomer("+529981110001", "Ana");
  beto = await insertCustomer("+529981110002", "Beto");
}, 120_000);

afterAll(async () => {
  try {
    await cleanup(orgs, users);
  } finally {
    await pg?.end();
  }
}, 60_000);

describe("fila reward: forma", () => {
  it("un canje válido (línea, cliente, sellos, nombre, autor y tope sin autorizador) se inserta", async () => {
    const o = await openOrder();
    const id = await insertAdjustment(o);
    const { rows } = await pg.query(
      "select kind, item_id, customer_id, stamps_cost, cap_cents, authorized_by from public.order_adjustments where id = $1",
      [id],
    );
    expect(rows[0]).toEqual({
      kind: "reward",
      item_id: o.item,
      customer_id: ana,
      stamps_cost: 10,
      cap_cents: 5000,
      authorized_by: null,
    });
  });

  it("canje sin línea, con porcentaje o con 101 sellos → check (23514)", async () => {
    const o = await openOrder();
    for (const bad of [{ item_id: null }, { percent_bps: 1000 }, { stamps_cost: 101 }, { customer_id: null }, { stamps_cost: null }]) {
      const err = await pgError(insertAdjustment(o, bad));
      expect(err.code, JSON.stringify(bad)).toBe("23514");
    }
  });

  it("promoción o descuento con item_id, customer_id o stamps_cost → check (23514)", async () => {
    const o = await openOrder();
    const promo = { kind: "promotion", promotion_id: randomUUID(), name_snapshot: "Promo", created_by: null, cap_cents: null };
    const discount = { kind: "discount", name_snapshot: null, percent_bps: 1000, reason: "Cortesía", cap_cents: null };
    for (const base of [promo, discount]) {
      for (const extra of [
        { item_id: o.item, customer_id: null, stamps_cost: null },
        { item_id: null, customer_id: ana, stamps_cost: null },
        { item_id: null, customer_id: null, stamps_cost: 10 },
      ]) {
        const err = await pgError(insertAdjustment(o, { ...base, ...extra }));
        expect(err.code, JSON.stringify({ base: base.kind, extra })).toBe("23514");
      }
    }
    // Sin las columnas nuevas siguen entrando como siempre.
    await insertAdjustment(o, { ...promo, item_id: null, customer_id: null, stamps_cost: null });
  });
});

describe("fila reward: guardia con la cuenta abierta", () => {
  it("cambia amount_cents; item_id, customer_id o stamps_cost → conflict", async () => {
    const o = await openOrder();
    const other = await addOk(a.orgId, a.client, o, catalog.bebida, 1, []);
    const id = await insertAdjustment(o);
    await pg.query("update public.order_adjustments set amount_cents = 3500 where id = $1", [id]);
    for (const [col, val] of [
      ["item_id", other.item_id],
      ["customer_id", beto],
      ["stamps_cost", 9],
    ] as const) {
      const err = await pgError(pg.query(`update public.order_adjustments set ${col} = $2 where id = $1`, [id, val]));
      expect(err.message, col).toBe("conflict");
    }
  });

  it("remove_item de la línea borra el canje (cascada)", async () => {
    const o = await openOrder();
    const id = await insertAdjustment(o);
    const res = await a.client.rpc("remove_item", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_item: o.item,
      p_expected_version: o.version,
    });
    expect(res.error, res.error?.message).toBeNull();
    const { rows } = await pg.query("select 1 from public.order_adjustments where id = $1", [id]);
    expect(rows).toEqual([]);
  });
});

describe("orders_reward_customer_lock", () => {
  it("con canje: cambiar o quitar el cliente → conflict y la versión no cambia; religar al mismo → OK", async () => {
    const o = await openOrder();
    await insertAdjustment(o);
    const before = await orderVersion(o);
    for (const target of [beto, null]) {
      const res = await link(o, target);
      expect(res.error?.message, String(target)).toBe("conflict");
      expect(await orderVersion(o)).toEqual(before);
    }
    const same = await link(o, ana);
    expect(same.error, same.error?.message).toBeNull();
    expect((same.data as { customer_id: string }).customer_id).toBe(ana);
  });

  it("con canje: update de customer_id con service_role → conflict", async () => {
    const o = await openOrder();
    await insertAdjustment(o);
    for (const target of [beto, null]) {
      const res = await adminClient().from("orders").update({ customer_id: target }).eq("id", o.orderId);
      expect(res.error?.message, String(target)).toBe("conflict");
    }
    expect((await orderVersion(o)).customer_id).toBe(ana);
  });

  it("sin canjes, cambiar y quitar el cliente sigue funcionando", async () => {
    const o = await openOrder();
    const res = await link(o, beto);
    expect(res.error, res.error?.message).toBeNull();
    o.version = (res.data as { version: number }).version;
    const off = await link(o, null);
    expect(off.error, off.error?.message).toBeNull();
    expect((await orderVersion(o)).customer_id).toBeNull();
  });
});

describe("loyalty_ledger.adjustment_id", () => {
  it("redeem con adjustment_id inexistente → FK (23503)", async () => {
    const o = await openOrder();
    const err = await pgError(
      pg.query(
        `insert into public.loyalty_ledger (org_id, customer_id, kind, delta, order_id, adjustment_id)
         values ($1, $2, 'redeem', -10, $3, $4)`,
        [a.orgId, ana, o.orderId, randomUUID()],
      ),
    );
    expect(err.code).toBe("23503");
  });
});

describe("fila reward: inmutable tras cobrar", () => {
  it("update y delete → conflict", async () => {
    const o = await openOrder();
    const id = await insertAdjustment(o);
    await payCash(a, o);
    const upd = await pgError(pg.query("update public.order_adjustments set amount_cents = 1 where id = $1", [id]));
    expect(upd.message).toBe("conflict");
    const del = await pgError(pg.query("delete from public.order_adjustments where id = $1", [id]));
    expect(del.message).toBe("conflict");
  });
});
