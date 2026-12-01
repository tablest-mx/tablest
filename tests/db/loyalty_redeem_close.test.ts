import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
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
 * Clientes y sellos, Etapa 2 (0059, sección 4): el cobro descuenta los sellos canjeados con
 * FALLA CERRADA (si el débito no entra, la cuenta no se cobra); la pieza regalada no suma sello
 * (salvo `reward_items_earn`); el reembolso total devuelve lo canjeado en UNA fila
 * `redeem_reversal` aunque la venta tenga varios canjes; la acumulación y las reversas siguen en
 * falla abierta; el recibo muestra los sellos ya descontados aunque la venta no gane ninguno.
 *
 * Programa de cada negocio: la categoría "Mary Kekas" suma y se regala, 10 sellos, sin tope;
 * promociones apagadas (el dinero del canje con promociones está en `loyalty_recalc*.test.ts`).
 * El refresco va a "Bebidas": ni suma ni se regala. Cada prueba usa su propio cliente.
 * `broken` es un negocio aparte para las fallas forzadas: sus restricciones de prueba solo
 * tocan su `org_id` (otros archivos corren a la vez) y su `loyalty_reconcile` solo ve sus fallas.
 */

const env = loadLocalEnv();

let pg: Client;
const users: string[] = [];
const orgs: string[] = [];

interface Shop {
  org: OrgWithOwner;
  mk: MaryKekasCatalog;
  program: string;
  cashier: OrgMember;
  waiter: OrgMember;
}
let shop: Shop;
let broken: Shop;

type Order = FreshOrder & { item: string };

let phoneSeq = 0;

async function setupShop(label: string): Promise<Shop> {
  const org = await createOrgWithOwner(`${label} ${randomUUID().slice(0, 8)}`);
  orgs.push(org.orgId);
  users.push(org.userId);
  const cashier = await createOrgMember(org.orgId, "cashier");
  const waiter = await createOrgMember(org.orgId, "waiter");
  users.push(cashier.userId, waiter.userId);
  const mk = await seedMaryKekasPromos(org.orgId);
  // Sin promociones: aquí se prueba el sello, no el dinero. Con el 3x2 activo, el canje de uno de
  // 3 pambazos no ahorraría nada y se rechazaría (un canje solo se acepta si baja el total).
  await pg.query("update public.promotions set active = false where org_id = $1", [org.orgId]);
  const drinks = await ins("categories", { org_id: org.orgId, name: "Bebidas", sort_order: 10 }, "categoría Bebidas");
  await pg.query("update public.products set category_id = $2 where id = $1", [mk.refresco, drinks]);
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
    `insert into public.loyalty_targets (org_id, program_id, role, category_id)
     values ($1, $2, 'earn', $3), ($1, $2, 'reward', $3)`,
    [org.orgId, program, kekas],
  );
  return { org, mk, program, cashier, waiter };
}

/** Cliente nuevo con `balance` sellos (ajuste del dueño). */
async function newCustomer(s: Shop, balance: number): Promise<string> {
  phoneSeq += 1;
  const phone = `+52997${String(Date.now() % 100000).padStart(5, "0")}${String(phoneSeq).padStart(3, "0")}`;
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.customers (org_id, phone_e164, display_name, consent_at, consent_notice_version,
                                   consent_by, created_by)
     values ($1, $2, 'Cliente', now(), '2026-11-30', $3, $3) returning id`,
    [s.org.orgId, phone, s.org.membershipId],
  );
  const id = rows[0].id;
  if (balance !== 0) {
    const res = await s.org.client.rpc("loyalty_adjust", {
      p_org: s.org.orgId,
      p_customer: id,
      p_delta: balance,
      p_reason: "Saldo de prueba",
      p_request_id: randomUUID(),
      p_authorization: null,
    });
    if (res.error) throw new Error(`loyalty_adjust: ${res.error.message}`);
  }
  return id;
}

/** Cuenta abierta con una línea (por omisión un pambazo tinga, 7000) ligada a `customer`. */
async function openOrder(
  s: Shop,
  customer: string | null,
  opts: { product?: string; qty?: number; mods?: string[] } = {},
): Promise<Order> {
  const f = await freshOrder(s.org);
  const line = await addOk(s.org.orgId, s.org.client, f, opts.product ?? s.mk.pambazo, opts.qty ?? 1, opts.mods ?? [s.mk.tinga]);
  const o: Order = { ...f, item: line.item_id };
  if (customer) {
    const res = await s.org.client.rpc("set_order_customer_link", {
      p_org: s.org.orgId,
      p_branch: o.branch,
      p_order: o.orderId,
      p_expected_version: o.version,
      p_customer: customer,
    });
    if (res.error) throw new Error(`set_order_customer_link: ${res.error.message}`);
    o.version = (res.data as { version: number }).version;
  }
  return o;
}

const redeem = (
  s: Shop,
  client: SupabaseClient,
  o: { orderId: string; branch: string; version: number },
  item: string,
  opts: { reason?: string | null; authorization?: string | null } = {},
) =>
  client.rpc("redeem_reward", {
    p_org: s.org.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_item: item,
    p_request_id: randomUUID(),
    p_reason: opts.reason ?? null,
    p_authorization: opts.authorization ?? null,
  });

async function redeemOk(
  s: Shop,
  client: SupabaseClient,
  o: Order,
  item = o.item,
  opts: Parameters<typeof redeem>[4] = {},
): Promise<string> {
  const res = await redeem(s, client, o, item, opts);
  if (res.error) throw new Error(`redeem_reward: ${res.error.message}`);
  const out = res.data as { version: number; reward_id: string };
  o.version = out.version;
  return out.reward_id;
}

const pay = (s: Shop, o: { orderId: string; branch: string; version: number }, payments: unknown[], requestId = randomUUID()) =>
  s.org.client.rpc("pay_order", {
    p_org: s.org.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_payments: payments,
    p_request_id: requestId,
  });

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

type LedgerRow = {
  kind: string;
  delta: number;
  adjustment_id: string | null;
  refund_id: string | null;
  created_by: string | null;
  authorized_by: string | null;
};

/** Movimientos de una venta, en orden de inserción. */
const ledgerOf = async (orderId: string) =>
  (
    await pg.query<LedgerRow>(
      `select kind, delta, adjustment_id, refund_id, created_by, authorized_by
         from public.loyalty_ledger where order_id = $1 order by created_at, id`,
      [orderId],
    )
  ).rows;

const kinds = async (orderId: string) => (await ledgerOf(orderId)).map((r) => [r.kind, r.delta]);

const balance = async (customer: string) =>
  (
    await pg.query<{ n: number }>(
      "select coalesce(sum(delta), 0)::int as n from public.loyalty_ledger where customer_id = $1",
      [customer],
    )
  ).rows[0].n;

const orderRow = async (orderId: string) =>
  (
    await pg.query<{ status: string; folio: number | null; total_cents: number; version: number }>(
      "select status, folio, total_cents, version from public.orders where id = $1",
      [orderId],
    )
  ).rows[0];

const paymentsOf = async (orderId: string) =>
  (await pg.query("select id from public.payments where order_id = $1", [orderId])).rows;

async function setProgram(s: Shop, patch: Record<string, unknown>): Promise<void> {
  const cols = Object.keys(patch);
  await pg.query(
    `update public.loyalty_programs set ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} where id = $1`,
    [s.program, ...cols.map((c) => patch[c])],
  );
}

const DEFAULTS = {
  active: true,
  stamps_required: 10,
  reward_cap_cents: null,
  max_rewards_per_order: 1,
  reward_items_earn: false,
};

async function withProgram(s: Shop, patch: Record<string, unknown>, fn: () => Promise<void>): Promise<void> {
  await setProgram(s, patch);
  try {
    await fn();
  } finally {
    await setProgram(s, DEFAULTS);
  }
}

/** Restricción de prueba sobre el libro, solo para el negocio `broken`. */
async function breakLedger(condition: string): Promise<void> {
  await pg.query(
    `alter table public.loyalty_ledger add constraint t_redeem_close_fail
       check (org_id <> '${broken.org.orgId}'::uuid or (${condition})) not valid`,
  );
}
async function fixLedger(): Promise<void> {
  await pg.query("alter table public.loyalty_ledger drop constraint if exists t_redeem_close_fail");
}

const saleStamps = (s: Shop, o: FreshOrder) =>
  s.cashier.client.rpc("loyalty_sale_stamps", { p_org: s.org.orgId, p_branch: o.branch, p_order: o.orderId });

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  shop = await setupShop("Canje cobro");
  broken = await setupShop("Canje cobro falla");
}, 180_000);

afterAll(async () => {
  try {
    await fixLedger();
    await cleanup(orgs, users);
  } finally {
    await pg?.end();
  }
}, 60_000);

describe("débito del canje al cobrar", () => {
  it("3 pambazos + canje: redeem −10 de la fila con el autor del canje; earn 2 (la pieza regalada no suma)", async () => {
    const ana = await newCustomer(shop, 10);
    const o = await openOrder(shop, ana, { qty: 3 });
    const reward = await redeemOk(shop, shop.cashier.client, o);
    const paid = await payCash(shop.org, o);
    expect(paid.total_cents).toBe(14000);
    expect(await ledgerOf(o.orderId)).toEqual([
      {
        kind: "redeem",
        delta: -10,
        adjustment_id: reward,
        refund_id: null,
        created_by: shop.cashier.membershipId,
        authorized_by: null,
      },
      {
        kind: "earn",
        delta: 2,
        adjustment_id: null,
        refund_id: null,
        created_by: shop.org.membershipId,
        authorized_by: null,
      },
    ]);
    expect(await balance(ana)).toBe(2);
    expect((await saleStamps(shop, o)).data).toEqual({ customer: true, stamps: 2, required: 10 });
  });

  it("con reward_items_earn la pieza regalada sí suma: earn 3", async () => {
    await withProgram(shop, { reward_items_earn: true }, async () => {
      const ana = await newCustomer(shop, 10);
      const o = await openOrder(shop, ana, { qty: 3 });
      await redeemOk(shop, shop.cashier.client, o);
      await payCash(shop.org, o);
      expect(await kinds(o.orderId)).toEqual([
        ["redeem", -10],
        ["earn", 3],
      ]);
    });
  });

  it("canje con PIN de gerente: el redeem copia authorized_by", async () => {
    const ana = await newCustomer(shop, 10);
    const o = await openOrder(shop, ana, { mods: [shop.mk.tinga, shop.mk.crema] });
    const auth = await receipt(shop.org, "reward.redeem", o.orderId, o.version, "Cumpleaños", 7000, shop.waiter.membershipId);
    const reward = await redeemOk(shop, shop.waiter.client, o, o.item, { reason: "Cumpleaños", authorization: auth });
    await payCash(shop.org, o);
    expect((await ledgerOf(o.orderId)).filter((r) => r.kind === "redeem")).toEqual([
      {
        kind: "redeem",
        delta: -10,
        adjustment_id: reward,
        refund_id: null,
        created_by: shop.waiter.membershipId,
        authorized_by: shop.org.membershipId,
      },
    ]);
  });

  it("total 0: solo la pieza gratis se cobra sin pagos, con folio, descuenta y el recibo ya trae 0", async () => {
    const ana = await newCustomer(shop, 10);
    const o = await openOrder(shop, ana);
    await redeemOk(shop, shop.cashier.client, o);
    expect((await orderRow(o.orderId)).total_cents).toBe(0);
    const res = await pay(shop, o, []);
    expect(res.error, res.error?.message).toBeNull();
    const row = await orderRow(o.orderId);
    expect(row.status).toBe("closed");
    expect(row.folio).toBeGreaterThan(0);
    expect(await kinds(o.orderId)).toEqual([["redeem", -10]]);
    expect(await balance(ana)).toBe(0);
    expect((await saleStamps(shop, o)).data).toEqual({ customer: true, stamps: 0, required: 10 });
  });

  it("una venta de total 0 no se reembolsa por monto: invalid y el libro no cambia", async () => {
    const ana = await newCustomer(shop, 10);
    const o = await openOrder(shop, ana);
    await redeemOk(shop, shop.cashier.client, o);
    await payCash(shop.org, o);
    const before = await ledgerOf(o.orderId);
    expect((await refund(shop, o, 0)).error?.message).toBe("invalid");
    expect(await ledgerOf(o.orderId)).toEqual(before);
    expect(await balance(ana)).toBe(0);
  });

  it("canje sin efecto (línea anulada, importe 0) y otra línea pagada: sin redeem", async () => {
    const ana = await newCustomer(shop, 10);
    const o = await openOrder(shop, ana);
    await redeemOk(shop, shop.cashier.client, o);
    await addOk(shop.org.orgId, shop.org.client, o, shop.mk.quesadilla, 1, [shop.mk.tinga]);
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
      p_item: o.item,
      p_expected_version: o.version,
      p_reason: "Se equivocó",
      p_authorization: null,
    });
    expect(voided.error, voided.error?.message).toBeNull();
    o.version = (voided.data as { version: number }).version;
    await payCash(shop.org, o);
    expect(await kinds(o.orderId)).toEqual([["earn", 1]]);
    expect(await balance(ana)).toBe(11);
  });

  it("cambiar stamps_required o apagar el programa entre el canje y el cobro: se debita lo copiado (−10)", async () => {
    for (const patch of [{ stamps_required: 8 }, { active: false }]) {
      const ana = await newCustomer(shop, 10);
      const o = await openOrder(shop, ana, { mods: [shop.mk.tinga, shop.mk.crema] });
      await redeemOk(shop, shop.cashier.client, o);
      await withProgram(shop, patch, async () => {
        await payCash(shop.org, o);
      });
      expect((await ledgerOf(o.orderId)).filter((r) => r.kind === "redeem").map((r) => r.delta), JSON.stringify(patch)).toEqual([
        -10,
      ]);
    }
  });
});

describe("falla cerrada del débito; la acumulación sigue en falla abierta", () => {
  it("si el redeem no entra, la cuenta no se cobra; otra cuenta del cliente sin canje sí, con su earn", async () => {
    const ana = await newCustomer(broken, 10);
    const withReward = await openOrder(broken, ana, { mods: [broken.mk.tinga, broken.mk.crema] });
    await redeemOk(broken, broken.cashier.client, withReward);
    const plain = await openOrder(broken, ana, { product: broken.mk.quesadilla });
    await breakLedger("kind <> 'redeem'");
    let failed;
    try {
      failed = await pay(broken, withReward, [
        { method: "cash", amount_cents: 800, tip_cents: 0, received_cents: 800, reference: null },
      ]);
      await payCash(broken.org, plain);
    } finally {
      await fixLedger();
    }
    expect(failed.error).not.toBeNull();
    expect(await orderRow(withReward.orderId)).toMatchObject({ status: "open", folio: null });
    expect(await paymentsOf(withReward.orderId)).toEqual([]);
    expect(await kinds(withReward.orderId)).toEqual([]);
    expect(await kinds(plain.orderId)).toEqual([["earn", 1]]);
    // Sin la restricción, la misma cuenta se cobra y descuenta.
    await payCash(broken.org, withReward);
    expect(await kinds(withReward.orderId)).toEqual([["redeem", -10]]);
  });

  it("si el earn no entra, la venta con canje se cobra igual, descuenta y queda la falla para reconciliar", async () => {
    const ana = await newCustomer(broken, 10);
    const o = await openOrder(broken, ana, { qty: 3 });
    await redeemOk(broken, broken.cashier.client, o);
    await breakLedger("kind <> 'earn'");
    try {
      await payCash(broken.org, o);
    } finally {
      await fixLedger();
    }
    expect((await orderRow(o.orderId)).status).toBe("closed");
    expect(await kinds(o.orderId)).toEqual([["redeem", -10]]);
    const f = await pg.query("select stage from public.loyalty_failures where order_id = $1", [o.orderId]);
    expect(f.rows).toEqual([{ stage: "earn" }]);
    const r = await broken.org.client.rpc("loyalty_reconcile", { p_org: broken.org.orgId });
    expect(r.error, r.error?.message).toBeNull();
    expect(r.data).toEqual({ earned: 1, reversed: 0 });
    expect(await balance(ana)).toBe(2);
  });

  it("defensa: canjes de otro cliente o sin cliente (disparador de bloqueo apagado) → conflict y la cuenta sigue abierta", async () => {
    for (const other of [await newCustomer(shop, 0), null]) {
      const ana = await newCustomer(shop, 10);
      const o = await openOrder(shop, ana, { mods: [shop.mk.tinga, shop.mk.crema] });
      await redeemOk(shop, shop.cashier.client, o);
      await pg.query("begin");
      try {
        await pg.query("alter table public.orders disable trigger orders_reward_customer_lock");
        await pg.query("update public.orders set customer_id = $2 where id = $1", [o.orderId, other]);
        await pg.query("alter table public.orders enable trigger orders_reward_customer_lock");
        await pg.query("commit");
      } catch (e) {
        await pg.query("rollback");
        throw e;
      }
      const res = await pay(shop, o, [
        { method: "cash", amount_cents: 800, tip_cents: 0, received_cents: 800, reference: null },
      ]);
      expect(res.error?.message, String(other)).toBe("conflict");
      expect((await orderRow(o.orderId)).status).toBe("open");
      expect(await kinds(o.orderId)).toEqual([]);
    }
  });
});

describe("devolución en reembolso total", () => {
  it("parcial no toca; completar devuelve earn y canje (saldo como antes de la venta); repetir no duplica", async () => {
    const ana = await newCustomer(shop, 10);
    const o = await openOrder(shop, ana, { qty: 3 });
    await redeemOk(shop, shop.cashier.client, o);
    await payCash(shop.org, o);
    expect(await balance(ana)).toBe(2);
    expect((await refund(shop, o, 4000)).error).toBeNull();
    expect(await kinds(o.orderId)).toEqual([
      ["redeem", -10],
      ["earn", 2],
    ]);
    const requestId = randomUUID();
    const res = await refund(shop, o, 10000, requestId);
    expect(res.error, res.error?.message).toBeNull();
    const refundId = (await pg.query<{ id: string }>("select id from public.refunds where request_id = $1", [requestId]))
      .rows[0].id;
    const rows = await ledgerOf(o.orderId);
    expect(rows.slice(2).sort((x, y) => x.kind.localeCompare(y.kind))).toEqual([
      {
        kind: "earn_reversal",
        delta: -2,
        adjustment_id: null,
        refund_id: refundId,
        created_by: shop.org.membershipId,
        authorized_by: null,
      },
      {
        kind: "redeem_reversal",
        delta: 10,
        adjustment_id: null,
        refund_id: refundId,
        created_by: shop.org.membershipId,
        authorized_by: null,
      },
    ]);
    expect(await balance(ana)).toBe(10);
    expect((await refund(shop, o, 10000, requestId)).error).toBeNull();
    expect(await ledgerOf(o.orderId)).toHaveLength(4);
    expect(await balance(ana)).toBe(10);
  });

  it("dos canjes en la venta y nada que sume: una sola fila redeem_reversal +20", async () => {
    await withProgram(shop, { max_rewards_per_order: 2 }, async () => {
      const ana = await newCustomer(shop, 20);
      const o = await openOrder(shop, ana, { qty: 2 });
      await redeemOk(shop, shop.cashier.client, o);
      await redeemOk(shop, shop.cashier.client, o);
      await addOk(shop.org.orgId, shop.org.client, o, shop.mk.refresco, 1, []);
      await payCash(shop.org, o);
      expect(await kinds(o.orderId)).toEqual([
        ["redeem", -10],
        ["redeem", -10],
      ]);
      expect(await balance(ana)).toBe(0);
      expect((await refund(shop, o, 3500)).error).toBeNull();
      expect(await kinds(o.orderId)).toEqual([
        ["redeem", -10],
        ["redeem", -10],
        ["redeem_reversal", 20],
      ]);
      expect(await balance(ana)).toBe(20);
    });
  });

  it("falla forzada en la reversa: reembolso hecho, falla 'reversal' y la reconciliación devuelve las dos", async () => {
    const ana = await newCustomer(broken, 10);
    const o = await openOrder(broken, ana, { qty: 3 });
    await redeemOk(broken, broken.cashier.client, o);
    await payCash(broken.org, o);
    expect(await balance(ana)).toBe(2);
    await breakLedger("kind <> 'redeem_reversal'");
    let res;
    try {
      res = await refund(broken, o, 14000);
    } finally {
      await fixLedger();
    }
    expect(res.error, res.error?.message).toBeNull();
    const refundId = (await pg.query<{ id: string }>("select id from public.refunds where order_id = $1", [o.orderId]))
      .rows[0].id;
    const f = await pg.query("select stage, refund_id from public.loyalty_failures where order_id = $1", [o.orderId]);
    expect(f.rows).toEqual([{ stage: "reversal", refund_id: refundId }]);
    expect(await balance(ana)).toBe(2);
    const r1 = await broken.org.client.rpc("loyalty_reconcile", { p_org: broken.org.orgId });
    expect(r1.error, r1.error?.message).toBeNull();
    expect(r1.data).toEqual({ earned: 0, reversed: 2 });
    expect(await balance(ana)).toBe(10);
    expect((await broken.org.client.rpc("loyalty_reconcile", { p_org: broken.org.orgId })).data).toEqual({
      earned: 0,
      reversed: 0,
    });
    expect(await balance(ana)).toBe(10);
  });
});

describe("concurrencia", () => {
  it("canjear en la cuenta A mientras se cobra la B (con canje) del mismo cliente: sin interbloqueo y saldo exacto", async () => {
    for (let round = 0; round < 5; round++) {
      const ana = await newCustomer(shop, 20);
      const b = await openOrder(shop, ana);
      await addOk(shop.org.orgId, shop.org.client, b, shop.mk.quesadilla, 1, [shop.mk.tinga]);
      await redeemOk(shop, shop.cashier.client, b);
      const a = await openOrder(shop, ana);
      const { total_cents } = await orderRow(b.orderId);
      const [r1, r2] = await Promise.all([
        redeem(shop, shop.cashier.client, a, a.item),
        pay(shop, b, [{ method: "cash", amount_cents: total_cents, tip_cents: 0, received_cents: total_cents, reference: null }]),
      ]);
      expect(r1.error, `ronda ${round}: ${r1.error?.message}`).toBeNull();
      expect(r2.error, `ronda ${round}: ${r2.error?.message}`).toBeNull();
      // 20 − 10 (canje de B) + 1 (quesadilla de B); el canje de A queda reservado.
      expect(await balance(ana)).toBe(11);
      expect(await kinds(b.orderId)).toEqual([
        ["redeem", -10],
        ["earn", 1],
      ]);
    }
  });
});
