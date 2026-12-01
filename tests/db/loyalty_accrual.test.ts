import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { stampAdjustAuthAmount } from "@/lib/customers/validate";
import { loadLocalEnv } from "./helpers/local-env";
import { cleanup, createOrgMember, createOrgWithOwner, type OrgMember, type OrgWithOwner } from "./helpers";
import {
  addOk,
  freshOrder,
  ins,
  payCash,
  receipt,
  seedMaryKekasPromos,
  type FreshOrder,
  type MaryKekasCatalog,
} from "./helpers/orders";

/**
 * Clientes y sellos, Etapa 1 (0058, sección 3 "Sellos"): acumulación al cobrar con falla
 * abierta, reversa en reembolso total, ajuste manual, sellos de una venta para el recibo y
 * reconciliación. Programa activo: la categoría de kekas suma, 10 sellos.
 */

const env = loadLocalEnv();

let pg: Client;
const users: string[] = [];
const orgs: string[] = [];

interface Shop {
  org: OrgWithOwner;
  mk: MaryKekasCatalog;
  program: string;
  kekas: string; // categoría que suma
}
let shop: Shop;
/** Negocio aparte para las fallas forzadas (la restricción de prueba solo toca su org_id). */
let broken: Shop;
let cashier: OrgMember;
let waiter: OrgMember;
let manager: OrgMember;
let phoneSeq = 100;

async function setupShop(label: string): Promise<Shop> {
  const org = await createOrgWithOwner(`${label} ${randomUUID().slice(0, 8)}`);
  orgs.push(org.orgId);
  users.push(org.userId);
  const mk = await seedMaryKekasPromos(org.orgId);
  // El refresco va a su propia categoría: solo las kekas suman.
  const bebidas = await ins("categories", { org_id: org.orgId, name: "Bebidas", sort_order: 10 }, "categoría");
  await pg.query("update public.products set category_id = $1 where id = $2", [bebidas, mk.refresco]);
  const kekas = (
    await pg.query<{ category_id: string }>("select category_id from public.products where id = $1", [mk.pambazo])
  ).rows[0].category_id;
  const program = (
    await pg.query<{ id: string }>(
      "insert into public.loyalty_programs (org_id, active, stamps_required) values ($1, true, 10) returning id",
      [org.orgId],
    )
  ).rows[0].id;
  await pg.query(
    "insert into public.loyalty_targets (org_id, program_id, role, category_id) values ($1, $2, 'earn', $3)",
    [org.orgId, program, kekas],
  );
  return { org, mk, program, kekas };
}

async function newCustomer(s: Shop, name = "Ana"): Promise<string> {
  const phone = `+52998${String(1000000 + phoneSeq++).padStart(7, "0")}`;
  const res = await s.org.client.rpc("customer_register", {
    p_org: s.org.orgId,
    p_branch: s.org.branchId,
    p_phone: phone,
    p_display_name: name,
    p_notice_version: "2026-11-30",
  });
  if (res.error) throw new Error(`customer_register: ${res.error.message}`);
  return (res.data as { customer: { id: string } }).customer.id;
}

async function linkedOrder(s: Shop, customer: string | null): Promise<FreshOrder> {
  const o = await freshOrder(s.org);
  if (customer) {
    const res = await s.org.client.rpc("set_order_customer_link", {
      p_org: s.org.orgId,
      p_branch: o.branch,
      p_order: o.orderId,
      p_expected_version: o.version,
      p_customer: customer,
    });
    if (res.error) throw new Error(`link: ${res.error.message}`);
    o.version = (res.data as { version: number }).version;
  }
  return o;
}

/** Quesadillas de guisado rojo (sin promoción) y refrescos. */
async function addQuesadillas(s: Shop, o: FreshOrder, qty: number) {
  return addOk(s.org.orgId, s.org.client, o, s.mk.quesadilla, qty, [s.mk.tinga]);
}

const ledger = async (orgId: string, where: string, params: unknown[]) =>
  (
    await pg.query<{ kind: string; delta: number; order_id: string | null; refund_id: string | null }>(
      `select kind, delta, order_id, refund_id from public.loyalty_ledger where org_id = $1 and ${where} order by created_at`,
      [orgId, ...params],
    )
  ).rows;

const balance = async (customer: string) =>
  (
    await pg.query<{ n: number }>(
      "select coalesce(sum(delta), 0)::int as n from public.loyalty_ledger where customer_id = $1",
      [customer],
    )
  ).rows[0].n;

const refund = (s: Shop, o: FreshOrder, amount: number, requestId = randomUUID()) =>
  s.org.client.rpc("refund_order", {
    p_org: s.org.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_amount_cents: amount,
    p_tip_cents: 0,
    p_method: "cash",
    p_reason: "Cliente inconforme",
    p_request_id: requestId,
    p_authorization: null,
  });

const totalOf = async (orderId: string) =>
  (await pg.query<{ t: number }>("select total_cents as t from public.orders where id = $1", [orderId])).rows[0].t;

async function setProgram(s: Shop, cols: Record<string, unknown>) {
  const keys = Object.keys(cols);
  await pg.query(
    `update public.loyalty_programs set ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")} where org_id = $1`,
    [s.org.orgId, ...keys.map((k) => cols[k])],
  );
}

/** Restricción de prueba que hace fallar TODA inserción del libro de un negocio. */
async function breakLedger(orgId: string) {
  await pg.query(`alter table public.loyalty_ledger add constraint t_fail check (org_id <> '${orgId}'::uuid) not valid`);
}
async function fixLedger() {
  await pg.query("alter table public.loyalty_ledger drop constraint if exists t_fail");
}

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  shop = await setupShop("Sellos");
  broken = await setupShop("Sellos falla");
  cashier = await createOrgMember(shop.org.orgId, "cashier");
  waiter = await createOrgMember(shop.org.orgId, "waiter");
  manager = await createOrgMember(shop.org.orgId, "manager");
  users.push(cashier.userId, waiter.userId, manager.userId);
}, 180_000);

afterAll(async () => {
  try {
    await fixLedger();
    await cleanup(orgs, users);
  } finally {
    await pg?.end();
  }
}, 60_000);

describe("acumulación al cobrar", () => {
  it("3 kekas + 1 refresco ligadas a cliente: earn 3 y last_visit_at = closed_at", async () => {
    const c = await newCustomer(shop);
    const o = await linkedOrder(shop, c);
    await addQuesadillas(shop, o, 3);
    await addOk(shop.org.orgId, shop.org.client, o, shop.mk.refresco, 1, []);
    const paid = await payCash(shop.org, o);
    expect(await ledger(shop.org.orgId, "order_id = $2", [o.orderId])).toEqual([
      { kind: "earn", delta: 3, order_id: o.orderId, refund_id: null },
    ]);
    const { rows } = await pg.query(
      "select last_visit_at, (select closed_at from public.orders where id = $2) as closed_at from public.customers where id = $1",
      [c, o.orderId],
    );
    expect(rows[0].last_visit_at).toEqual(rows[0].closed_at);
    expect(new Date(rows[0].closed_at).toISOString()).toBe(new Date(paid.closed_at).toISOString());
    const created = await pg.query("select created_by from public.loyalty_ledger where order_id = $1", [o.orderId]);
    expect(created.rows[0].created_by).toBe(shop.org.membershipId);
  });

  it("sin cliente: ningún movimiento", async () => {
    const o = await linkedOrder(shop, null);
    await addQuesadillas(shop, o, 3);
    await payCash(shop.org, o);
    expect(await ledger(shop.org.orgId, "order_id = $2", [o.orderId])).toEqual([]);
  });

  it("programa apagado: ningún movimiento (pero sí la última visita)", async () => {
    const c = await newCustomer(shop);
    const o = await linkedOrder(shop, c);
    await addQuesadillas(shop, o, 3);
    await setProgram(shop, { active: false });
    try {
      await payCash(shop.org, o);
    } finally {
      await setProgram(shop, { active: true });
    }
    expect(await ledger(shop.org.orgId, "order_id = $2", [o.orderId])).toEqual([]);
    const { rows } = await pg.query("select last_visit_at from public.customers where id = $1", [c]);
    expect(rows[0].last_visit_at).not.toBeNull();
  });

  it("un producto objetivo (no por categoría) también suma", async () => {
    const bebidas = await pg.query<{ id: string }>(
      `insert into public.loyalty_targets (org_id, program_id, role, product_id) values ($1, $2, 'earn', $3) returning id`,
      [shop.org.orgId, shop.program, shop.mk.refresco],
    );
    try {
      const c = await newCustomer(shop);
      const o = await linkedOrder(shop, c);
      await addOk(shop.org.orgId, shop.org.client, o, shop.mk.refresco, 2, []);
      await payCash(shop.org, o);
      expect(await balance(c)).toBe(2);
    } finally {
      await pg.query("delete from public.loyalty_targets where id = $1", [bebidas.rows[0].id]);
    }
  });

  it("una línea anulada no suma", async () => {
    const c = await newCustomer(shop);
    const o = await linkedOrder(shop, c);
    await addQuesadillas(shop, o, 2);
    const extra = await addQuesadillas(shop, o, 4);
    const sent = await shop.org.client.rpc("send_to_kitchen", {
      p_org: shop.org.orgId,
      p_order: o.orderId,
      p_expected_version: o.version,
    });
    expect(sent.error, sent.error?.message).toBeNull();
    o.version = (sent.data as { version: number }).version;
    const voided = await shop.org.client.rpc("void_item", {
      p_org: shop.org.orgId,
      p_order: o.orderId,
      p_item: extra.item_id,
      p_expected_version: o.version,
      p_reason: "Se equivocó",
      p_authorization: null,
    });
    expect(voided.error, voided.error?.message).toBeNull();
    o.version = (voided.data as { version: number }).version;
    await payCash(shop.org, o);
    expect(await balance(c)).toBe(2);
  });

  it("3x2: con promo_items_earn suma las 3; sin él, esas líneas no suman", async () => {
    const pambazos = async () => {
      const c = await newCustomer(shop);
      const o = await linkedOrder(shop, c);
      await addOk(shop.org.orgId, shop.org.client, o, shop.mk.pambazo, 3, [shop.mk.tinga]);
      const promo = await pg.query<{ n: number }>(
        "select count(*)::int as n from public.order_adjustments where order_id = $1 and kind = 'promotion' and amount_cents > 0",
        [o.orderId],
      );
      expect(promo.rows[0].n).toBe(1);
      await payCash(shop.org, o);
      return balance(c);
    };
    expect(await pambazos()).toBe(3);
    await setProgram(shop, { promo_items_earn: false });
    try {
      expect(await pambazos()).toBe(0);
      // Las quesadillas sin promoción siguen sumando.
      const c = await newCustomer(shop);
      const o = await linkedOrder(shop, c);
      await addQuesadillas(shop, o, 2);
      await payCash(shop.org, o);
      expect(await balance(c)).toBe(2);
    } finally {
      await setProgram(shop, { promo_items_earn: true });
    }
  });

  it("15 kekas con max_stamps_per_order 10 → 10", async () => {
    const c = await newCustomer(shop);
    const o = await linkedOrder(shop, c);
    await addQuesadillas(shop, o, 15);
    await payCash(shop.org, o);
    expect(await balance(c)).toBe(10);
  });

  it("repetir pay_order con el mismo request_id: un solo earn", async () => {
    const c = await newCustomer(shop);
    const o = await linkedOrder(shop, c);
    await addQuesadillas(shop, o, 3);
    const requestId = randomUUID();
    const before = o.version;
    await payCash(shop.org, o, shop.org.client, requestId);
    o.version = before;
    await payCash(shop.org, o, shop.org.client, requestId);
    expect(await ledger(shop.org.orgId, "order_id = $2", [o.orderId])).toHaveLength(1);
  });

  it("cambiar objetivos o apagar el programa después del cobro no cambia el saldo", async () => {
    const c = await newCustomer(shop);
    const o = await linkedOrder(shop, c);
    await addQuesadillas(shop, o, 3);
    await payCash(shop.org, o);
    await pg.query("delete from public.loyalty_targets where program_id = $1", [shop.program]);
    await setProgram(shop, { active: false });
    try {
      expect(await balance(c)).toBe(3);
    } finally {
      await setProgram(shop, { active: true });
      await pg.query(
        "insert into public.loyalty_targets (org_id, program_id, role, category_id) values ($1, $2, 'earn', $3)",
        [shop.org.orgId, shop.program, shop.kekas],
      );
    }
  });
});

describe("falla abierta y reconciliación", () => {
  const reconcile = (s: Shop) => s.org.client.rpc("loyalty_reconcile", { p_org: s.org.orgId });

  it("falla forzada al cobrar: la venta se cobra, queda la falla y la reconciliación la recupera una vez", async () => {
    const c = await newCustomer(broken);
    const o = await linkedOrder(broken, c);
    await addQuesadillas(broken, o, 3);
    await breakLedger(broken.org.orgId);
    let paid;
    try {
      paid = await payCash(broken.org, o);
    } finally {
      await fixLedger();
    }
    expect(paid.folio).toBeGreaterThan(0);
    const st = await pg.query("select status from public.orders where id = $1", [o.orderId]);
    expect(st.rows[0].status).toBe("closed");
    const failures = await pg.query(
      "select stage, order_id, refund_id from public.loyalty_failures where org_id = $1",
      [broken.org.orgId],
    );
    expect(failures.rows).toEqual([{ stage: "earn", order_id: o.orderId, refund_id: null }]);
    expect(await balance(c)).toBe(0);

    const r1 = await reconcile(broken);
    expect(r1.error, r1.error?.message).toBeNull();
    expect(r1.data).toEqual({ earned: 1, reversed: 0 });
    expect(await balance(c)).toBe(3);
    expect((await reconcile(broken)).data).toEqual({ earned: 0, reversed: 0 });
    expect(await balance(c)).toBe(3);
  });

  it("falla forzada en el reembolso total: reembolso hecho, falla 'reversal' y reconciliación", async () => {
    const c = await newCustomer(broken);
    const o = await linkedOrder(broken, c);
    await addQuesadillas(broken, o, 2);
    await payCash(broken.org, o);
    expect(await balance(c)).toBe(2);
    await breakLedger(broken.org.orgId);
    let res;
    try {
      res = await refund(broken, o, await totalOf(o.orderId));
    } finally {
      await fixLedger();
    }
    expect(res.error, res.error?.message).toBeNull();
    const refundId = (await pg.query<{ id: string }>("select id from public.refunds where order_id = $1", [o.orderId]))
      .rows[0].id;
    const failures = await pg.query(
      "select stage, refund_id from public.loyalty_failures where org_id = $1 and order_id = $2",
      [broken.org.orgId, o.orderId],
    );
    expect(failures.rows).toEqual([{ stage: "reversal", refund_id: refundId }]);
    expect(await balance(c)).toBe(2);
    expect((await reconcile(broken)).data).toEqual({ earned: 0, reversed: 1 });
    expect(await balance(c)).toBe(0);
    expect((await reconcile(broken)).data).toEqual({ earned: 0, reversed: 0 });
  });

  it("reconciliar exige customer.manage con correo: cajero y mesero → forbidden", async () => {
    expect((await cashier.client.rpc("loyalty_reconcile", { p_org: shop.org.orgId })).error?.message).toBe("forbidden");
    expect((await waiter.client.rpc("loyalty_reconcile", { p_org: shop.org.orgId })).error?.message).toBe("forbidden");
    expect((await manager.client.rpc("loyalty_reconcile", { p_org: shop.org.orgId })).error).toBeNull();
  });
});

describe("reembolsos", () => {
  it("parcial no revierte; completar el total revierte -3; reintentar no duplica", async () => {
    const c = await newCustomer(shop);
    const o = await linkedOrder(shop, c);
    await addQuesadillas(shop, o, 3);
    await payCash(shop.org, o);
    const total = await totalOf(o.orderId);
    const first = await refund(shop, o, 1000);
    expect(first.error, first.error?.message).toBeNull();
    expect(await balance(c)).toBe(3);
    const requestId = randomUUID();
    const second = await refund(shop, o, total - 1000, requestId);
    expect(second.error, second.error?.message).toBeNull();
    const rows = await ledger(shop.org.orgId, "order_id = $2", [o.orderId]);
    expect(rows.map((r) => [r.kind, r.delta])).toEqual([
      ["earn", 3],
      ["earn_reversal", -3],
    ]);
    const secondId = (await pg.query<{ id: string }>("select id from public.refunds where request_id = $1", [requestId]))
      .rows[0].id;
    expect(rows[1].refund_id).toBe(secondId);
    expect(await balance(c)).toBe(0);
    const again = await refund(shop, o, total - 1000, requestId);
    expect(again.error, again.error?.message).toBeNull();
    expect(await ledger(shop.org.orgId, "order_id = $2", [o.orderId])).toHaveLength(2);
  });

  it("venta sin earn (nada que sume) y reembolso total: sin movimientos", async () => {
    const c = await newCustomer(shop);
    const o = await linkedOrder(shop, c);
    await addOk(shop.org.orgId, shop.org.client, o, shop.mk.refresco, 1, []);
    await payCash(shop.org, o);
    expect((await refund(shop, o, await totalOf(o.orderId))).error).toBeNull();
    expect(await ledger(shop.org.orgId, "order_id = $2", [o.orderId])).toEqual([]);
  });

  it("saldo negativo: 3, ajuste −3 y reembolso total → saldo −3 y sellos 0 en la cuenta", async () => {
    const c = await newCustomer(shop);
    const o = await linkedOrder(shop, c);
    await addQuesadillas(shop, o, 3);
    await payCash(shop.org, o);
    const adj = await shop.org.client.rpc("loyalty_adjust", {
      p_org: shop.org.orgId,
      p_customer: c,
      p_delta: -3,
      p_reason: "canje manual",
      p_request_id: randomUUID(),
      p_authorization: null,
    });
    expect(adj.error, adj.error?.message).toBeNull();
    expect(adj.data).toMatchObject({ balance: 0, stamps: 0 });
    expect((await refund(shop, o, await totalOf(o.orderId))).error).toBeNull();
    expect(await balance(c)).toBe(-3);
    const state = await shop.org.client.rpc("loyalty_order_state", {
      p_org: shop.org.orgId,
      p_branch: o.branch,
      p_order: o.orderId,
    });
    expect((state.data as { customer: { balance: number; stamps: number } }).customer).toMatchObject({
      balance: -3,
      stamps: 0,
    });
  });
});

describe("loyalty_adjust", () => {
  const adjust = (
    client: SupabaseClient,
    customer: string,
    delta: number,
    reason: string,
    requestId: string = randomUUID(),
    authorization: string | null = null,
  ) =>
    client.rpc("loyalty_adjust", {
      p_org: shop.org.orgId,
      p_customer: customer,
      p_delta: delta,
      p_reason: reason,
      p_request_id: requestId,
      p_authorization: authorization,
    });

  it("cajero sin permiso y sin comprobante → forbidden", async () => {
    const c = await newCustomer(shop);
    expect((await adjust(cashier.client, c, 5, "Sellos de papel")).error?.message).toBe("forbidden");
    expect(await balance(c)).toBe(0);
  });

  it("cajero con comprobante de gerente para |delta| = 10 y motivo exacto: OK con authorized_by", async () => {
    const c = await newCustomer(shop);
    const auth = await receipt(shop.org, "loyalty.adjust", c, null, "Tarjeta de papel", 10, cashier.membershipId);
    const res = await adjust(cashier.client, c, 10, "Tarjeta de papel", randomUUID(), auth);
    expect(res.error, res.error?.message).toBeNull();
    const out = res.data as { ledger_id: string; balance: number; stamps: number };
    expect(out).toEqual({ ledger_id: expect.any(String), balance: 10, stamps: 10 });
    const { rows } = await pg.query(
      "select kind, delta, reason, created_by, authorized_by from public.loyalty_ledger where id = $1",
      [out.ledger_id],
    );
    expect(rows[0]).toEqual({
      kind: "adjust",
      delta: 10,
      reason: "Tarjeta de papel",
      created_by: cashier.membershipId,
      authorized_by: shop.org.membershipId,
    });
    const used = await pg.query("select used_at from public.pin_authorizations where id = $1", [auth]);
    expect(used.rows[0].used_at).not.toBeNull();
    const log = await pg.query(
      "select detail from public.access_log where org_id = $1 and event = 'loyalty_adjusted' and detail = $2",
      [shop.org.orgId, out.ledger_id],
    );
    expect(log.rows).toHaveLength(1);
  });

  it("comprobante con otro importe → forbidden y no se gasta", async () => {
    const c = await newCustomer(shop);
    const auth = await receipt(shop.org, "loyalty.adjust", c, null, "Tarjeta de papel", 9, cashier.membershipId);
    expect((await adjust(cashier.client, c, 10, "Tarjeta de papel", randomUUID(), auth)).error?.message).toBe(
      "forbidden",
    );
    const used = await pg.query("select used_at from public.pin_authorizations where id = $1", [auth]);
    expect(used.rows[0].used_at).toBeNull();
  });

  // El importe del comprobante codifica el signo: +n → n; −n → 100000 + n (ver
  // `stampAdjustAuthAmount`). Un comprobante para −N no sirve para +N ni al revés.
  it("comprobante para +10 no sirve para −10 → forbidden y no se gasta", async () => {
    const c = await newCustomer(shop);
    await adjust(shop.org.client, c, 20, "Saldo inicial");
    const auth = await receipt(shop.org, "loyalty.adjust", c, null, "Canje", 10, cashier.membershipId);
    expect((await adjust(cashier.client, c, -10, "Canje", randomUUID(), auth)).error?.message).toBe("forbidden");
    const used = await pg.query("select used_at from public.pin_authorizations where id = $1", [auth]);
    expect(used.rows[0].used_at).toBeNull();
    expect(await balance(c)).toBe(20);
  });

  it("comprobante para −10 no sirve para +10 → forbidden; sí para −10", async () => {
    const c = await newCustomer(shop);
    await adjust(shop.org.client, c, 20, "Saldo inicial");
    const minus = stampAdjustAuthAmount(-10);
    expect(minus).toBe(100_010);
    const auth = await receipt(shop.org, "loyalty.adjust", c, null, "Canje", minus, cashier.membershipId);
    expect((await adjust(cashier.client, c, 10, "Canje", randomUUID(), auth)).error?.message).toBe("forbidden");
    const unused = await pg.query("select used_at from public.pin_authorizations where id = $1", [auth]);
    expect(unused.rows[0].used_at).toBeNull();
    expect(await balance(c)).toBe(20);

    const ok = await adjust(cashier.client, c, -10, "Canje", randomUUID(), auth);
    expect(ok.error, ok.error?.message).toBeNull();
    expect(await balance(c)).toBe(10);
  });

  it("delta 0 o 101, motivo vacío o request_id nulo → invalid", async () => {
    const c = await newCustomer(shop);
    expect((await adjust(shop.org.client, c, 0, "x")).error?.message).toBe("invalid");
    expect((await adjust(shop.org.client, c, 101, "x")).error?.message).toBe("invalid");
    expect((await adjust(shop.org.client, c, -101, "x")).error?.message).toBe("invalid");
    expect((await adjust(shop.org.client, c, 1, "  ")).error?.message).toBe("invalid");
    expect((await adjust(shop.org.client, c, 1, "a\tb")).error?.message).toBe("invalid");
    const noRequest = await shop.org.client.rpc("loyalty_adjust", {
      p_org: shop.org.orgId,
      p_customer: c,
      p_delta: 1,
      p_reason: "x",
      p_request_id: null,
      p_authorization: null,
    });
    expect(noRequest.error?.message).toBe("invalid");
  });

  it("mismo request_id: misma fila; con otros datos → conflict", async () => {
    const c = await newCustomer(shop);
    const requestId = randomUUID();
    const first = await adjust(shop.org.client, c, 4, "Corrección", requestId);
    const again = await adjust(shop.org.client, c, 4, "Corrección", requestId);
    expect(again.error, again.error?.message).toBeNull();
    expect((again.data as { ledger_id: string }).ledger_id).toBe((first.data as { ledger_id: string }).ledger_id);
    expect(await balance(c)).toBe(4);
    expect((await adjust(shop.org.client, c, 5, "Corrección", requestId)).error?.message).toBe("conflict");
  });

  it("cliente inexistente o de otro negocio → not_found; anonimizado → conflict", async () => {
    expect((await adjust(shop.org.client, randomUUID(), 1, "x")).error?.message).toBe("not_found");
    const foreign = await newCustomer(broken);
    expect((await adjust(shop.org.client, foreign, 1, "x")).error?.message).toBe("not_found");
    const c = await newCustomer(shop);
    await pg.query(
      "update public.customers set phone_e164 = null, display_name = null, anonymized_at = now() where id = $1",
      [c],
    );
    expect((await adjust(shop.org.client, c, 1, "x")).error?.message).toBe("conflict");
  });

  it("dueño y gerente lo hacen sin comprobante; el mesero sin permiso ni comprobante → forbidden", async () => {
    const c = await newCustomer(shop);
    expect((await adjust(shop.org.client, c, 2, "Regalo")).error).toBeNull();
    expect((await adjust(manager.client, c, 1, "Regalo")).error).toBeNull();
    expect((await adjust(waiter.client, c, 1, "Regalo")).error?.message).toBe("forbidden");
    expect(await balance(c)).toBe(3);
  });
});

describe("loyalty_sale_stamps", () => {
  const saleStamps = (client: SupabaseClient, o: FreshOrder) =>
    client.rpc("loyalty_sale_stamps", { p_org: shop.org.orgId, p_branch: o.branch, p_order: o.orderId });

  it("venta con cliente: {customer: true, stamps: 3, required: 10} y el mismo número tras un ajuste posterior", async () => {
    const c = await newCustomer(shop);
    const o = await linkedOrder(shop, c);
    await addQuesadillas(shop, o, 3);
    await payCash(shop.org, o);
    expect((await saleStamps(cashier.client, o)).data).toEqual({ customer: true, stamps: 3, required: 10 });
    await shop.org.client.rpc("loyalty_adjust", {
      p_org: shop.org.orgId,
      p_customer: c,
      p_delta: 5,
      p_reason: "Regalo",
      p_request_id: randomUUID(),
      p_authorization: null,
    });
    expect((await saleStamps(cashier.client, o)).data).toEqual({ customer: true, stamps: 3, required: 10 });
  });

  it("venta con cliente sin earn: el saldo al cierre", async () => {
    const c = await newCustomer(shop);
    const first = await linkedOrder(shop, c);
    await addQuesadillas(shop, first, 2);
    await payCash(shop.org, first);
    const o = await linkedOrder(shop, c);
    await addOk(shop.org.orgId, shop.org.client, o, shop.mk.refresco, 1, []);
    await payCash(shop.org, o);
    expect((await saleStamps(cashier.client, o)).data).toEqual({ customer: true, stamps: 2, required: 10 });
  });

  it("venta sin cliente → {customer: false}; cuenta abierta o de otra sucursal → not_found; mesero → forbidden", async () => {
    const o = await linkedOrder(shop, null);
    await addQuesadillas(shop, o, 1);
    const open = await saleStamps(cashier.client, o);
    expect(open.error?.message).toBe("not_found");
    await payCash(shop.org, o);
    expect((await saleStamps(cashier.client, o)).data).toEqual({ customer: false });
    expect((await saleStamps(cashier.client, { ...o, branch: shop.org.branchId })).error?.message).toBe("not_found");
    expect((await saleStamps(waiter.client, o)).error?.message).toBe("forbidden");
  });
});
