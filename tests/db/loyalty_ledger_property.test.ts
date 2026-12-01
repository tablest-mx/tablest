import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import { cleanup, createOrgMember, createOrgWithOwner, type OrgMember, type OrgWithOwner } from "./helpers";
import { freshOrder, ins, seedMaryKekasPromos, type MaryKekasCatalog } from "./helpers/orders";
import { chance, int, mulberry32, pick, propertyRuns, propertySeed, type Rng } from "./helpers/prng";

/**
 * Propiedades del libro de sellos con canjes (Clientes, Etapa 2, plan Tarea 4: P9–P11).
 * Secuencias aleatorias con semilla fija sobre 3 clientes: abrir cuentas, ligar, agregar y
 * quitar líneas, canjear cuando `can_redeem`, quitar canjes, cobrar, reembolsar (total o
 * parcial) y ajustar. Al fallar se imprime la semilla y el caso: se reproduce con
 * `PROPERTY_SEED=<semilla> npx vitest run tests/db/loyalty_ledger_property.test.ts`.
 *
 *   P9  saldo de cada cliente = Σ earn − Σ stamps_cost de canjes con importe > 0 en ventas
 *       cobradas + reversas + ajustes, recomputado aquí desde `orders`, `order_items`,
 *       `order_adjustments`, `refunds` y los ajustes hechos; `loyalty_reconcile` no inserta nada.
 *  P10  en secuencias sin reembolsos ni ajustes negativos, ningún saldo baja de 0 y
 *       reservado ≤ saldo después de cada operación.
 *  P11  repetir `pay_order`, `refund_order` y `loyalty_adjust` con el mismo identificador no
 *       cambia el libro.
 *
 * Programa: kekas suman y se regalan, 3 sellos por premio, hasta 2 canjes por cuenta, tope de
 * 10 sellos por venta, sin tope de importe. Solo guisado tinga (con crema opcional): ningún
 * canje puede subir el total, así que `redeem_reward` con opción ofrecida siempre sale bien.
 */

const env = loadLocalEnv();

const STAMPS = 3;
const MAX_STAMPS = 10;

let pg: Client;
let a: OrgWithOwner;
let cashier: OrgMember;
let mk: MaryKekasCatalog;
let branch: string;
const users: string[] = [];
const orgs: string[] = [];

type J = Record<string, unknown>;
interface Open {
  id: string;
  customer: string | null;
  status: "open" | "closed";
}

const stats = { redeem: 0, pay: 0, fullRefund: 0 };

const fail = (ctx: string, msg: string): never => {
  throw new Error(`[${ctx}] ${msg}`);
};

const version = async (orderId: string) =>
  (await pg.query<{ version: number }>("select version from public.orders where id = $1", [orderId])).rows[0].version;

const ledgerSnapshot = async () =>
  (
    await pg.query<{ n: number; s: number }>(
      "select count(*)::int as n, coalesce(sum(delta), 0)::int as s from public.loyalty_ledger where org_id = $1",
      [a.orgId],
    )
  ).rows[0];

const balanceOf = async (customer: string) =>
  (
    await pg.query<{ n: number }>(
      "select coalesce(sum(delta), 0)::int as n from public.loyalty_ledger where customer_id = $1",
      [customer],
    )
  ).rows[0].n;

const reservedOf = async (customer: string) =>
  (
    await pg.query<{ n: number }>(
      `select coalesce(sum(j.stamps_cost), 0)::int as n
         from public.order_adjustments j join public.orders o on o.id = j.order_id
        where j.customer_id = $1 and j.kind = 'reward' and o.status = 'open'`,
      [customer],
    )
  ).rows[0].n;

let phoneSeq = 0;

async function newCustomer(): Promise<string> {
  phoneSeq += 1;
  const phone = `+52996${String(phoneSeq).padStart(7, "0")}`;
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.customers (org_id, phone_e164, display_name, consent_at, consent_notice_version,
                                   consent_by, created_by)
     values ($1, $2, 'Cliente', now(), '2026-11-30', $3, $3) returning id`,
    [a.orgId, phone, a.membershipId],
  );
  return rows[0].id;
}

/** Saldo esperado de un cliente, recomputado desde las ventas cobradas y los ajustes hechos. */
async function expectedBalance(customer: string, adjusted: number): Promise<number> {
  const { rows: sales } = await pg.query<{ id: string; total_cents: number; refunded: number }>(
    `select o.id, o.total_cents,
            coalesce((select sum(r.amount_cents) from public.refunds r where r.order_id = o.id), 0)::int as refunded
       from public.orders o
      where o.org_id = $1 and o.customer_id = $2 and o.status = 'closed'`,
    [a.orgId, customer],
  );
  let sum = adjusted;
  for (const sale of sales) {
    const { rows: lines } = await pg.query<{ id: string; product_id: string; qty: number }>(
      "select id, product_id, qty from public.order_items where order_id = $1 and status = 'active'",
      [sale.id],
    );
    const { rows: rewards } = await pg.query<{ item_id: string; amount_cents: number; stamps_cost: number }>(
      "select item_id, amount_cents, stamps_cost from public.order_adjustments where order_id = $1 and kind = 'reward'",
      [sale.id],
    );
    const given = rewards.filter((r) => r.amount_cents > 0);
    let qty = 0;
    for (const l of lines) {
      if (l.product_id !== mk.pambazo && l.product_id !== mk.quesadilla) continue;
      qty += Math.max(0, l.qty - given.filter((r) => r.item_id === l.id).length);
    }
    const earned = Math.min(qty, MAX_STAMPS);
    const redeemed = given.reduce((t, r) => t + r.stamps_cost, 0);
    sum += earned - redeemed;
    if (sale.total_cents > 0 && sale.refunded >= sale.total_cents) sum += -earned + redeemed;
  }
  return sum;
}

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  a = await createOrgWithOwner(`Libro ${randomUUID().slice(0, 8)}`);
  orgs.push(a.orgId);
  cashier = await createOrgMember(a.orgId, "cashier");
  users.push(a.userId, cashier.userId);
  mk = await seedMaryKekasPromos(a.orgId);
  const drinks = await ins("categories", { org_id: a.orgId, name: "Bebidas", sort_order: 10 }, "categoría Bebidas");
  await pg.query("update public.products set category_id = $2 where id = $1", [mk.refresco, drinks]);
  const kekas = (
    await pg.query<{ category_id: string }>("select category_id from public.products where id = $1", [mk.pambazo])
  ).rows[0].category_id;
  const program = (
    await pg.query<{ id: string }>(
      `insert into public.loyalty_programs (org_id, active, stamps_required, max_rewards_per_order, max_stamps_per_order)
       values ($1, true, $2, 2, $3) returning id`,
      [a.orgId, STAMPS, MAX_STAMPS],
    )
  ).rows[0].id;
  await pg.query(
    `insert into public.loyalty_targets (org_id, program_id, role, category_id)
     values ($1, $2, 'earn', $3), ($1, $2, 'reward', $3)`,
    [a.orgId, program, kekas],
  );
  branch = (await freshOrder(a)).branch;
}, 180_000);

afterAll(async () => {
  try {
    await cleanup(orgs, users);
  } finally {
    await pg?.end();
  }
}, 120_000);

async function runSequence(rnd: Rng, ctx: string, safe: boolean): Promise<void> {
  const customers = [await newCustomer(), await newCustomer(), await newCustomer()];
  const adjusted = new Map<string, number>(customers.map((c) => [c, 0]));
  const orders: Open[] = [];

  const adjust = async (customer: string, delta: number, requestId = randomUUID()) => {
    const res = await a.client.rpc("loyalty_adjust", {
      p_org: a.orgId,
      p_customer: customer,
      p_delta: delta,
      p_reason: "Prueba",
      p_request_id: requestId,
      p_authorization: null,
    });
    if (res.error) fail(ctx, `loyalty_adjust: ${res.error.message}`);
  };

  for (const c of customers) {
    const d = int(rnd, 0, 8);
    if (d > 0) {
      await adjust(c, d);
      adjusted.set(c, d);
    }
  }

  const link = async (here: string, o: Open, customer: string | null) => {
    const res = await a.client.rpc("set_order_customer_link", {
      p_org: a.orgId,
      p_branch: branch,
      p_order: o.id,
      p_expected_version: await version(o.id),
      p_customer: customer,
    });
    if (res.error) fail(here, `set_order_customer_link: ${res.error.message}`);
    o.customer = customer;
  };

  const addLine = async (here: string, o: Open) => {
    const product = pick(rnd, [mk.pambazo, mk.pambazo, mk.quesadilla, mk.refresco]);
    const mods = product === mk.refresco ? [] : chance(rnd, 0.3) ? [mk.tinga, mk.crema] : [mk.tinga];
    const res = await a.client.rpc("add_item", {
      p_org: a.orgId,
      p_order: o.id,
      p_expected_version: await version(o.id),
      p_product: product,
      p_qty: int(rnd, 1, 3),
      p_note: null,
      p_modifier_ids: mods,
    });
    if (res.error) fail(here, `add_item: ${res.error.message}`);
  };

  const open = () => orders.filter((o) => o.status === "open");
  const steps = int(rnd, 14, 24);
  for (let step = 0; step < steps; step++) {
    const here = `${ctx} paso ${step}`;
    const op = pick(rnd, [
      "open", "open", "link", "add", "add", "remove", "redeem", "redeem", "redeem", "unredeem",
      "pay", "pay", "pay", "refund", "refund", "adjust",
    ] as const);

    if (op === "open" || open().length === 0) {
      // Cuenta nueva, casi siempre ligada a un cliente y con una primera línea.
      const res = await a.client.rpc("open_order", {
        p_org: a.orgId,
        p_branch: branch,
        p_kind: "takeout",
        p_table: null,
        p_customer_name: null,
      });
      if (res.error) fail(here, `open_order: ${res.error.message}`);
      const o: Open = { id: (res.data as { order_id: string }).order_id, customer: null, status: "open" };
      orders.push(o);
      if (chance(rnd, 0.85)) await link(here, o, pick(rnd, customers));
      await addLine(here, o);
    } else if (op === "link") {
      const o = pick(rnd, open());
      const { rows } = await pg.query("select 1 from public.order_adjustments where order_id = $1 and kind = 'reward'", [o.id]);
      if (rows.length > 0) continue;
      await link(here, o, chance(rnd, 0.85) ? pick(rnd, customers) : null);
    } else if (op === "add") {
      await addLine(here, pick(rnd, open()));
    } else if (op === "remove") {
      const o = pick(rnd, open());
      const { rows } = await pg.query<{ id: string }>(
        "select id from public.order_items where order_id = $1 and status = 'active' order by created_at, id",
        [o.id],
      );
      if (rows.length === 0) continue;
      const res = await a.client.rpc("remove_item", {
        p_org: a.orgId,
        p_order: o.id,
        p_item: pick(rnd, rows).id,
        p_expected_version: await version(o.id),
      });
      if (res.error) fail(here, `remove_item: ${res.error.message}`);
    } else if (op === "redeem") {
      const candidates = open().filter((o) => o.customer !== null);
      if (candidates.length === 0) continue;
      const o = pick(rnd, candidates);
      const st = await cashier.client.rpc("loyalty_order_state", { p_org: a.orgId, p_branch: branch, p_order: o.id });
      if (st.error) fail(here, `loyalty_order_state: ${st.error.message}`);
      const redeem = (st.data as J).redeem as { can_redeem: boolean; options: { item_id: string }[] } | undefined;
      if (!redeem?.can_redeem || redeem.options.length === 0) continue;
      const res = await cashier.client.rpc("redeem_reward", {
        p_org: a.orgId,
        p_branch: branch,
        p_order: o.id,
        p_expected_version: await version(o.id),
        p_item: pick(rnd, redeem.options).item_id,
        p_request_id: randomUUID(),
        p_reason: null,
        p_authorization: null,
      });
      if (res.error) fail(here, `redeem_reward: ${res.error.message}`);
      stats.redeem += 1;
    } else if (op === "unredeem") {
      const o = pick(rnd, open());
      const { rows } = await pg.query<{ id: string }>(
        "select id from public.order_adjustments where order_id = $1 and kind = 'reward' order by created_at, id",
        [o.id],
      );
      if (rows.length === 0) continue;
      const res = await a.client.rpc("remove_reward", {
        p_org: a.orgId,
        p_branch: branch,
        p_order: o.id,
        p_expected_version: await version(o.id),
        p_reward: pick(rnd, rows).id,
      });
      if (res.error) fail(here, `remove_reward: ${res.error.message}`);
    } else if (op === "pay") {
      const o = pick(rnd, open());
      const { rows } = await pg.query<{ total_cents: number; n: number }>(
        `select o.total_cents,
                (select count(*)::int from public.order_items i where i.order_id = o.id and i.status = 'active') as n
           from public.orders o where o.id = $1`,
        [o.id],
      );
      if (rows[0].n === 0) continue;
      const total = rows[0].total_cents;
      const payments =
        total === 0 ? [] : [{ method: "cash", amount_cents: total, tip_cents: 0, received_cents: total, reference: null }];
      const requestId = randomUUID();
      const v = await version(o.id);
      const payOnce = () =>
        a.client.rpc("pay_order", {
          p_org: a.orgId,
          p_branch: branch,
          p_order: o.id,
          p_expected_version: v,
          p_payments: payments,
          p_request_id: requestId,
        });
      const res = await payOnce();
      if (res.error) fail(here, `pay_order: ${res.error.message}`);
      o.status = "closed";
      stats.pay += 1;
      if (chance(rnd, 0.4)) {
        const before = await ledgerSnapshot();
        const again = await payOnce();
        if (again.error) fail(here, `pay_order repetido: ${again.error.message}`);
        expect(await ledgerSnapshot(), `${here}: P11 pay_order`).toEqual(before);
      }
    } else if (op === "refund") {
      if (safe) continue;
      const closed = orders.filter((o) => o.status === "closed");
      if (closed.length === 0) continue;
      const o = pick(rnd, closed);
      const { rows } = await pg.query<{ total_cents: number; refunded: number }>(
        `select o.total_cents,
                coalesce((select sum(r.amount_cents) from public.refunds r where r.order_id = o.id), 0)::int as refunded
           from public.orders o where o.id = $1`,
        [o.id],
      );
      const left = rows[0].total_cents - rows[0].refunded;
      if (left <= 0) continue;
      const amount = left > 1 && chance(rnd, 0.35) ? int(rnd, 1, left - 1) : left;
      const requestId = randomUUID();
      const refundOnce = () =>
        a.client.rpc("refund_order", {
          p_org: a.orgId,
          p_branch: branch,
          p_order: o.id,
          p_amount_cents: amount,
          p_tip_cents: 0,
          p_method: "cash",
          p_reason: "Prueba",
          p_request_id: requestId,
          p_authorization: null,
        });
      const res = await refundOnce();
      if (res.error) fail(here, `refund_order: ${res.error.message}`);
      if (amount === left) stats.fullRefund += 1;
      if (chance(rnd, 0.4)) {
        const before = await ledgerSnapshot();
        const again = await refundOnce();
        if (again.error) fail(here, `refund_order repetido: ${again.error.message}`);
        expect(await ledgerSnapshot(), `${here}: P11 refund_order`).toEqual(before);
      }
    } else if (op === "adjust") {
      const c = pick(rnd, customers);
      let delta = safe ? int(rnd, 1, 5) : int(rnd, -5, 5);
      if (delta === 0) delta = 1;
      const requestId = randomUUID();
      await adjust(c, delta, requestId);
      adjusted.set(c, (adjusted.get(c) ?? 0) + delta);
      if (chance(rnd, 0.4)) {
        const before = await ledgerSnapshot();
        await adjust(c, delta, requestId);
        expect(await ledgerSnapshot(), `${here}: P11 loyalty_adjust`).toEqual(before);
      }
    }

    if (safe) {
      for (const c of customers) {
        const bal = await balanceOf(c);
        const res = await reservedOf(c);
        expect(bal, `${here} (${op}): P10 saldo ≥ 0`).toBeGreaterThanOrEqual(0);
        expect(res, `${here} (${op}): P10 reservado ≤ saldo`).toBeLessThanOrEqual(bal);
      }
    }
  }

  for (const c of customers) {
    expect(await balanceOf(c), `${ctx}: P9 saldo del cliente ${customers.indexOf(c) + 1}`).toBe(
      await expectedBalance(c, adjusted.get(c) ?? 0),
    );
  }
  const before = await ledgerSnapshot();
  const rec = await a.client.rpc("loyalty_reconcile", { p_org: a.orgId });
  if (rec.error) fail(ctx, `loyalty_reconcile: ${rec.error.message}`);
  expect(rec.data, `${ctx}: P9 reconciliar no inserta nada`).toEqual({ earned: 0, reversed: 0 });
  expect(await ledgerSnapshot(), `${ctx}: P9 libro sin cambios tras reconciliar`).toEqual(before);

  // Las cuentas que quedaron abiertas se cancelan: liberan reservas sin tocar el libro.
  for (const o of open()) {
    const res = await a.client.rpc("cancel_order", {
      p_org: a.orgId,
      p_order: o.id,
      p_expected_version: await version(o.id),
      p_reason: "Fin de la secuencia",
      p_authorization: null,
    });
    if (res.error) fail(ctx, `cancel_order: ${res.error.message}`);
  }
}

describe("propiedades del libro de sellos con canjes (P9–P11)", () => {
  it(
    "secuencias aleatorias: saldo recomputado, sin sobregiro e idempotencia",
    async () => {
      const seed = propertySeed();
      const runs = propertyRuns(60);
      const rnd = mulberry32(seed);
      for (let i = 0; i < runs; i++) {
        const ctx = `semilla ${seed}, caso ${i}`;
        try {
          await runSequence(rnd, ctx, i % 2 === 0);
        } catch (e) {
          console.error(`Falla en ${ctx}`);
          throw e;
        }
      }
      // El generador de verdad ejercita canjes, cobros y reembolsos totales.
      if (runs >= 20) {
        expect(stats.redeem, JSON.stringify(stats)).toBeGreaterThan(runs / 4);
        expect(stats.pay, JSON.stringify(stats)).toBeGreaterThan(runs);
        expect(stats.fullRefund, JSON.stringify(stats)).toBeGreaterThan(runs / 10);
      }
    },
    1_800_000,
  );
});
