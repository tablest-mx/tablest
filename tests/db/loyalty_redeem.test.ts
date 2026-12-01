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
 * Clientes y sellos, Etapa 2 (0059, sección 3): `redeem_reward`, `remove_reward` y la llave
 * `redeem` de `loyalty_order_state`.
 *   * Canjear pide `order.manage` y además `reward.redeem` (cajero sí, mesero no) o un
 *     comprobante de gerente atado a la cuenta, su versión, el motivo y el importe del canje.
 *   * La fila `reward` reserva `stamps_cost` sellos del cliente mientras la cuenta esté abierta:
 *     disponible = saldo − reservas, leído bajo el candado del cliente (dos cajas no reservan
 *     los mismos sellos). Los sellos de la venta en curso no cuentan (`same_sale_redeem` se
 *     ignora): solo el libro.
 *   * Todo rechazo de negocio → `conflict`; idempotente por `p_request_id`.
 *
 * Programa: suma y regala la categoría "Mary Kekas" (pambazo, quesadilla, agua de cortesía),
 * 10 sellos, sin tope. El refresco se pasa a "Bebidas": no se regala. Cada prueba usa su propio
 * cliente (el saldo se carga con `loyalty_adjust` del dueño), así sus reservas no se cruzan.
 */

const env = loadLocalEnv();

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember;
let waiter: OrgMember;
let cook: OrgMember;
let mk: MaryKekasCatalog;
let freebie: string; // producto de la categoría canjeable con precio 0 y sin opciones obligatorias
let program: string;
const users: string[] = [];
const orgs: string[] = [];

type J = Record<string, unknown>;
type Order = FreshOrder & { item: string };
type Redeemed = {
  version: number;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  discount_cents: number;
  reward_id: string;
  amount_cents: number;
};

let phoneSeq = 0;

/** Cliente nuevo con `balance` sellos (ajuste del dueño). */
async function newCustomer(balance: number): Promise<string> {
  phoneSeq += 1;
  const phone = `+52998${String(Date.now() % 100000).padStart(5, "0")}${String(phoneSeq).padStart(3, "0")}`;
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.customers (org_id, phone_e164, display_name, consent_at, consent_notice_version,
                                   consent_by, created_by)
     values ($1, $2, 'Cliente', now(), '2026-11-30', $3, $3) returning id`,
    [a.orgId, phone, a.membershipId],
  );
  const id = rows[0].id;
  if (balance !== 0) {
    const res = await a.client.rpc("loyalty_adjust", {
      p_org: a.orgId,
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

const link = async (o: FreshOrder, customer: string | null) => {
  const res = await a.client.rpc("set_order_customer_link", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_customer: customer,
  });
  if (res.error) throw new Error(`set_order_customer_link: ${res.error.message}`);
  o.version = (res.data as { version: number }).version;
};

/** Cuenta abierta con un pambazo tinga (7000) ligada a `customer` (o sin cliente). */
async function openOrder(customer: string | null, mods: string[] = [mk.tinga], product = mk.pambazo, qty = 1): Promise<Order> {
  const f = await freshOrder(a);
  const line = await addOk(a.orgId, a.client, f, product, qty, mods);
  const o: Order = { ...f, item: line.item_id };
  if (customer) await link(o, customer);
  return o;
}

const redeem = (
  client: SupabaseClient,
  o: { orderId: string; branch: string; version: number },
  item: string,
  opts: { reason?: string | null; authorization?: string | null; requestId?: string | null; org?: string; branch?: string; version?: number } = {},
) =>
  client.rpc("redeem_reward", {
    p_org: opts.org ?? a.orgId,
    p_branch: opts.branch ?? o.branch,
    p_order: o.orderId,
    p_expected_version: opts.version ?? o.version,
    p_item: item,
    p_request_id: opts.requestId === undefined ? randomUUID() : opts.requestId,
    p_reason: opts.reason ?? null,
    p_authorization: opts.authorization ?? null,
  });

/** Canje que debe salir bien; actualiza `o.version`. */
async function redeemOk(client: SupabaseClient, o: Order, item = o.item, opts: Parameters<typeof redeem>[3] = {}): Promise<Redeemed> {
  const res = await redeem(client, o, item, opts);
  if (res.error) throw new Error(`redeem_reward: ${res.error.message}`);
  const out = res.data as Redeemed;
  o.version = out.version;
  return out;
}

const removeReward = (client: SupabaseClient, o: Order, reward: string, version = o.version) =>
  client.rpc("remove_reward", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: version,
    p_reward: reward,
  });

const state = async (o: { orderId: string; branch: string }, client: SupabaseClient = a.client): Promise<J> => {
  const res = await client.rpc("loyalty_order_state", { p_org: a.orgId, p_branch: o.branch, p_order: o.orderId });
  if (res.error) throw new Error(`loyalty_order_state: ${res.error.message}`);
  return res.data as J;
};

const orderRow = async (o: { orderId: string }) =>
  (
    await pg.query<{ version: number; total_cents: number; discount_cents: number; status: string }>(
      "select version, total_cents, discount_cents, status from public.orders where id = $1",
      [o.orderId],
    )
  ).rows[0];

const rewards = async (o: { orderId: string }) =>
  (
    await pg.query(
      `select id, item_id, customer_id, stamps_cost, cap_cents, amount_cents, name_snapshot, reason,
              created_by, authorized_by
         from public.order_adjustments where order_id = $1 and kind = 'reward' order by created_at, id`,
      [o.orderId],
    )
  ).rows;

async function setProgram(patch: Record<string, unknown>): Promise<void> {
  const cols = Object.keys(patch);
  await pg.query(
    `update public.loyalty_programs set ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} where id = $1`,
    [program, ...cols.map((c) => patch[c])],
  );
}

const DEFAULTS = { active: true, stamps_required: 10, reward_cap_cents: null, max_rewards_per_order: 1 };

async function withProgram(patch: Record<string, unknown>, fn: () => Promise<void>): Promise<void> {
  await setProgram(patch);
  try {
    await fn();
  } finally {
    await setProgram(DEFAULTS);
  }
}

const receiptUsed = async (id: string) =>
  (await pg.query<{ used_at: string | null }>("select used_at from public.pin_authorizations where id = $1", [id])).rows[0]
    .used_at;

/** Rechazo sin efectos: ni fila nueva ni versión nueva. */
async function expectRejected(o: Order, p: PromiseLike<{ error: { message: string } | null }>, message: string) {
  const before = { order: await orderRow(o), rewards: await rewards(o) };
  const res = await p;
  expect(res.error?.message).toBe(message);
  expect(await orderRow(o)).toEqual(before.order);
  expect(await rewards(o)).toEqual(before.rewards);
}

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Canje A ${run}`);
  b = await createOrgWithOwner(`Canje B ${run}`);
  orgs.push(a.orgId, b.orgId);
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  cook = await createOrgMember(a.orgId, "cook");
  users.push(a.userId, b.userId, cashier.userId, waiter.userId, cook.userId);
  mk = await seedMaryKekasPromos(a.orgId);

  const { rows: cat } = await pg.query<{ category_id: string }>("select category_id from public.products where id = $1", [
    mk.pambazo,
  ]);
  const category = cat[0].category_id;
  const drinks = await ins("categories", { org_id: a.orgId, name: "Bebidas", sort_order: 10 }, "categoría Bebidas");
  await pg.query("update public.products set category_id = $2 where id = $1", [mk.refresco, drinks]);
  const { rows: tax } = await pg.query<{ tax_id: string }>("select tax_id from public.products where id = $1", [mk.pambazo]);
  freebie = await ins(
    "products",
    { org_id: a.orgId, category_id: category, tax_id: tax[0].tax_id, name: "Agua de cortesía", base_price_cents: 0, active: true },
    "agua de cortesía",
  );

  const { rows: prog } = await pg.query<{ id: string }>(
    "insert into public.loyalty_programs (org_id, active, stamps_required) values ($1, true, 10) returning id",
    [a.orgId],
  );
  program = prog[0].id;
  await pg.query(
    `insert into public.loyalty_targets (org_id, program_id, role, category_id)
     values ($1, $2, 'earn', $3), ($1, $2, 'reward', $3)`,
    [a.orgId, program, category],
  );
}, 180_000);

afterAll(async () => {
  try {
    await cleanup(orgs, users);
  } finally {
    await pg?.end();
  }
}, 60_000);

describe("redeem_reward: canje del cajero", () => {
  it("regala un pambazo tinga: 7000, autor cajero, 10 sellos, bitácora con el id de la fila", async () => {
    const ana = await newCustomer(10);
    const o = await openOrder(ana);
    const v0 = o.version;
    const out = await redeemOk(cashier.client, o);
    expect(out).toEqual({
      version: v0 + 1,
      subtotal_cents: 0,
      tax_cents: 0,
      total_cents: 0,
      discount_cents: 7000,
      reward_id: expect.any(String),
      amount_cents: 7000,
    });
    expect(await rewards(o)).toEqual([
      {
        id: out.reward_id,
        item_id: o.item,
        customer_id: ana,
        stamps_cost: 10,
        cap_cents: null,
        amount_cents: 7000,
        name_snapshot: "Pambazo",
        reason: null,
        created_by: cashier.membershipId,
        authorized_by: null,
      },
    ]);
    expect(await orderRow(o)).toMatchObject({ version: v0 + 1, total_cents: 0, discount_cents: 7000 });
    const { rows: log } = await pg.query(
      "select event, detail from public.access_log where org_id = $1 and membership_id = $2 and event = 'reward_redeemed'",
      [a.orgId, cashier.membershipId],
    );
    expect(log).toContainEqual({ event: "reward_redeemed", detail: out.reward_id });
    expect(JSON.stringify(log)).not.toContain("+52");
  });

  it("los extras se cobran: pambazo tinga con crema → canje 7000 y se paga la crema", async () => {
    const ana = await newCustomer(10);
    const o = await openOrder(ana, [mk.tinga, mk.crema]);
    const out = await redeemOk(cashier.client, o);
    expect(out.amount_cents).toBe(7000);
    expect(out.total_cents).toBe(800);
  });

  it("con tope de 5000 el canje vale 5000 y la fila copia el tope", async () => {
    await withProgram({ reward_cap_cents: 5000 }, async () => {
      const ana = await newCustomer(10);
      const o = await openOrder(ana);
      expect(((await state(o)).redeem as J).options).toEqual([{ item_id: o.item, amount_cents: 5000 }]);
      const out = await redeemOk(cashier.client, o);
      expect(out).toMatchObject({ amount_cents: 5000, total_cents: 2000 });
      expect((await rewards(o))[0]).toMatchObject({ cap_cents: 5000, amount_cents: 5000 });
    });
  });

  it("el programa se copia al canjear: cambiarlo después no cambia la fila", async () => {
    const ana = await newCustomer(10);
    const o = await openOrder(ana);
    await redeemOk(cashier.client, o);
    await withProgram({ stamps_required: 8, reward_cap_cents: 3000 }, async () => {
      expect((await rewards(o))[0]).toMatchObject({ stamps_cost: 10, cap_cents: null, amount_cents: 7000 });
    });
  });

  it("el dueño con un comprobante de sobra: lo ignora (tiene el permiso) y no lo gasta", async () => {
    const ana = await newCustomer(10);
    const o = await openOrder(ana);
    const auth = await receipt(a, "reward.redeem", o.orderId, o.version, "Cumpleaños", 7000);
    const out = await redeemOk(a.client, o, o.item, { reason: "Cumpleaños", authorization: auth });
    expect(out.amount_cents).toBe(7000);
    expect((await rewards(o))[0]).toMatchObject({ authorized_by: null, reason: "Cumpleaños" });
    expect(await receiptUsed(auth)).toBeNull();
  });
});

describe("loyalty_order_state: llave redeem", () => {
  it("antes: disponible 10 y la línea con su importe; después: reservados 10, disponible 0", async () => {
    const ana = await newCustomer(10);
    const o = await openOrder(ana);
    const before = await state(o, cashier.client);
    expect(before.redeem).toEqual({
      available: 10,
      reserved: 0,
      rewards_in_order: 0,
      max_rewards_per_order: 1,
      can_redeem: true,
      options: [{ item_id: o.item, amount_cents: 7000 }],
    });
    await redeemOk(cashier.client, o);
    const after = await state(o, cashier.client);
    expect(after.redeem).toEqual({
      available: 0,
      reserved: 10,
      rewards_in_order: 1,
      max_rewards_per_order: 1,
      can_redeem: false,
      options: [],
    });
    // Las llaves de la Etapa 1 siguen iguales.
    expect(after).toMatchObject({ program_active: true, stamps_required: 10 });
    expect((after.customer as J).balance).toBe(10);
  });

  it("opciones: solo líneas activas canjeables con pieza libre y precio > 0, en orden de alta", async () => {
    await withProgram({ max_rewards_per_order: 3 }, async () => {
      const ana = await newCustomer(30);
      const o = await openOrder(ana, [mk.tinga], mk.pambazo, 2);
      const soda = await addOk(a.orgId, a.client, o, mk.refresco, 1, []);
      const zero = await addOk(a.orgId, a.client, o, freebie, 1, []);
      const quesa = await addOk(a.orgId, a.client, o, mk.quesadilla, 1, [mk.rajas]);
      void soda;
      void zero;
      expect(((await state(o)).redeem as J).options).toEqual([
        { item_id: o.item, amount_cents: 7000 },
        { item_id: quesa.item_id, amount_cents: 4000 },
      ]);
      await redeemOk(cashier.client, o);
      await redeemOk(cashier.client, o, quesa.item_id);
      // El pambazo (qty 2) todavía tiene una pieza; la quesadilla ya no.
      const s = (await state(o)).redeem as J;
      expect(s).toMatchObject({ reserved: 20, available: 10, rewards_in_order: 2, can_redeem: true });
      expect(s.options).toEqual([{ item_id: o.item, amount_cents: 7000 }]);
    });
  });

  it("sin cliente, con cliente anonimizado o con el programa apagado: sin llave redeem", async () => {
    const none = await openOrder(null);
    expect((await state(none)).redeem).toBeUndefined();
    const ana = await newCustomer(10);
    const o = await openOrder(ana);
    await withProgram({ active: false }, async () => {
      expect((await state(o)).redeem).toBeUndefined();
    });
    await pg.query(
      "update public.customers set phone_e164 = null, display_name = null, anonymized_at = now() where id = $1",
      [ana],
    );
    expect((await state(o)).redeem).toBeUndefined();
  });

  it("saldo negativo: disponible negativo y no se puede canjear", async () => {
    const ana = await newCustomer(-3);
    const o = await openOrder(ana);
    expect((await state(o)).redeem).toMatchObject({ available: -3, can_redeem: false });
  });

  it("cuenta cobrada: no ofrece canje", async () => {
    const ana = await newCustomer(10);
    const o = await openOrder(ana);
    await payCash(a, o);
    expect((await state(o)).redeem).toMatchObject({ can_redeem: false, options: [] });
  });
});

describe("redeem_reward: rechazos de negocio → conflict sin efectos", () => {
  it("cuenta sin cliente", async () => {
    const o = await openOrder(null);
    await expectRejected(o, redeem(cashier.client, o, o.item), "conflict");
  });

  it("cliente con 9 sellos", async () => {
    const o = await openOrder(await newCustomer(9));
    await expectRejected(o, redeem(cashier.client, o, o.item), "conflict");
  });

  it("los sellos de la venta en curso no sirven: 0 sellos y 10 pambazos en la cuenta", async () => {
    await withProgram({ same_sale_redeem: true }, async () => {
      const o = await openOrder(await newCustomer(0), [mk.tinga], mk.pambazo, 10);
      await expectRejected(o, redeem(cashier.client, o, o.item), "conflict");
    });
  });

  it("producto que no se regala (refresco)", async () => {
    const o = await openOrder(await newCustomer(10), [], mk.refresco);
    await expectRejected(o, redeem(cashier.client, o, o.item), "conflict");
  });

  it("programa apagado o sin programa", async () => {
    const o = await openOrder(await newCustomer(10));
    await withProgram({ active: false }, async () => {
      await expectRejected(o, redeem(cashier.client, o, o.item), "conflict");
    });
  });

  it("segundo canje con max_rewards_per_order 1", async () => {
    const o = await openOrder(await newCustomer(20), [mk.tinga], mk.pambazo, 2);
    await redeemOk(cashier.client, o);
    await expectRejected(o, redeem(cashier.client, o, o.item), "conflict");
  });

  it("más canjes que piezas en la línea (max 2, qty 1)", async () => {
    await withProgram({ max_rewards_per_order: 2 }, async () => {
      const o = await openOrder(await newCustomer(20));
      await redeemOk(cashier.client, o);
      await expectRejected(o, redeem(cashier.client, o, o.item), "conflict");
    });
  });

  it("los sellos ya están reservados en otra cuenta abierta del mismo cliente", async () => {
    const ana = await newCustomer(10);
    const first = await openOrder(ana);
    await redeemOk(cashier.client, first);
    const second = await openOrder(ana);
    await expectRejected(second, redeem(cashier.client, second, second.item), "conflict");
  });

  it("un canje nunca sube lo que paga el cliente: 3 quesadillas en 3x$100 con tope $10 ($100 → $110)", async () => {
    await withProgram({ reward_cap_cents: 1000 }, async () => {
      const o = await openOrder(await newCustomer(10), [mk.rajas], mk.quesadilla, 3);
      expect((await orderRow(o)).total_cents).toBe(10000);
      await expectRejected(o, redeem(cashier.client, o, o.item), "conflict");
      expect((await orderRow(o)).total_cents).toBe(10000);
    });
  });

  it("cliente anonimizado después de ligarlo", async () => {
    const ana = await newCustomer(10);
    const o = await openOrder(ana);
    await pg.query(
      "update public.customers set phone_e164 = null, display_name = null, anonymized_at = now() where id = $1",
      [ana],
    );
    await expectRejected(o, redeem(cashier.client, o, o.item), "conflict");
  });

  it("cuenta cobrada", async () => {
    const o = await openOrder(await newCustomer(20), [mk.tinga, mk.crema]);
    await payCash(a, o);
    const res = await redeem(cashier.client, o, o.item);
    expect(res.error?.message).toBe("conflict");
    expect(await rewards(o)).toEqual([]);
  });

  it("un canje que no ahorra nada: 3 pambazos en 3x2 + canje → conflict y no se ofrece la línea", async () => {
    const o = await openOrder(await newCustomer(10), [mk.tinga], mk.pambazo, 3);
    expect((await orderRow(o)).total_cents).toBe(14000);
    expect(((await state(o)).redeem as J).options).toEqual([]);
    await expectRejected(o, redeem(cashier.client, o, o.item), "conflict");
    expect((await orderRow(o)).total_cents).toBe(14000);
  });

  it("4 pambazos en 3x2 sí ahorran con el canje: se ofrecen y se canjean (21000 → 14000)", async () => {
    const o = await openOrder(await newCustomer(10), [mk.tinga], mk.pambazo, 4);
    expect((await orderRow(o)).total_cents).toBe(21000);
    expect(((await state(o)).redeem as J).options).toEqual([{ item_id: o.item, amount_cents: 7000 }]);
    const out = await redeemOk(cashier.client, o);
    expect(out).toMatchObject({ amount_cents: 7000, total_cents: 14000 });
  });

  it("descuento manual que ya deja la cuenta en 0: el canje no ahorra → conflict", async () => {
    const o = await openOrder(await newCustomer(10));
    const res = await a.client.rpc("apply_discount", {
      p_org: a.orgId,
      p_branch: o.branch,
      p_order: o.orderId,
      p_expected_version: o.version,
      p_kind: "amount",
      p_value: 7000,
      p_reason: "Cortesía",
    });
    if (res.error) throw new Error(`apply_discount: ${res.error.message}`);
    o.version = (res.data as { version: number }).version;
    expect((await orderRow(o)).total_cents).toBe(0);
    expect(((await state(o)).redeem as J).options).toEqual([]);
    await expectRejected(o, redeem(cashier.client, o, o.item), "conflict");
  });
});

describe("un canje nunca hace pagar más que sin canjear, en ningún recálculo posterior", () => {
  const updateItem = async (o: Order, item: string, qty: number, mods: string[]) => {
    const res = await a.client.rpc("update_item", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_expected_version: o.version,
      p_item: item,
      p_qty: qty,
      p_note: null,
      p_modifier_ids: mods,
    });
    if (res.error) throw new Error(`update_item: ${res.error.message}`);
    o.version = (res.data as { version: number }).version;
  };
  const removeItem = async (o: Order, item: string) => {
    const res = await a.client.rpc("remove_item", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_expected_version: o.version,
      p_item: item,
    });
    if (res.error) throw new Error(`remove_item: ${res.error.message}`);
    o.version = (res.data as { version: number }).version;
  };
  const promotions = async (o: Order) =>
    (
      await pg.query<{ n: number }>(
        "select count(*)::int as n from public.order_adjustments where order_id = $1 and kind = 'promotion'",
        [o.orderId],
      )
    ).rows[0].n;
  const redeemDebits = async (o: Order) =>
    (
      await pg.query(
        "select delta from public.loyalty_ledger where order_id = $1 and kind = 'redeem'",
        [o.orderId],
      )
    ).rows;

  it("tope $10 y 3x$100: 2 quesadillas $80 → canje $70; agregar la 3a cobra $100 y no debita sellos", async () => {
    await withProgram({ reward_cap_cents: 1000 }, async () => {
      const ana = await newCustomer(10);
      const o = await openOrder(ana, [mk.rajas], mk.quesadilla, 2);
      expect((await orderRow(o)).total_cents).toBe(8000);
      const out = await redeemOk(cashier.client, o);
      expect(out).toMatchObject({ amount_cents: 1000, total_cents: 7000 });

      await addOk(a.orgId, a.client, o, mk.quesadilla, 1, [mk.rajas]);
      expect((await orderRow(o)).total_cents).toBe(10000);
      expect((await rewards(o))[0]).toMatchObject({ id: out.reward_id, amount_cents: 0 });
      expect(await promotions(o)).toBe(1);
      // El canje en $0 sigue apartando sus sellos (puede volver a valer si cambia la cuenta) y se
      // puede quitar: la cuenta lo muestra como "sin efecto".
      expect((await state(o)).redeem).toMatchObject({ reserved: 10, available: 0, rewards_in_order: 1 });

      const paid = await payCash(a, o);
      expect(paid.total_cents).toBe(10000);
      expect(await redeemDebits(o)).toEqual([]);
    });
  });

  it("subir la qty de 2 a 3 con update_item: total 10000 y canje 0; bajarla otra vez lo reactiva", async () => {
    await withProgram({ reward_cap_cents: 1000 }, async () => {
      const o = await openOrder(await newCustomer(10), [mk.rajas], mk.quesadilla, 2);
      const out = await redeemOk(cashier.client, o);
      expect(out.total_cents).toBe(7000);
      await updateItem(o, o.item, 3, [mk.rajas]);
      expect((await orderRow(o)).total_cents).toBe(10000);
      expect((await rewards(o))[0]).toMatchObject({ amount_cents: 0 });
      await updateItem(o, o.item, 2, [mk.rajas]);
      expect((await orderRow(o)).total_cents).toBe(7000);
      expect((await rewards(o))[0]).toMatchObject({ amount_cents: 1000 });
    });
  });

  it("quitar la línea que completaba la promoción devuelve el canje", async () => {
    await withProgram({ reward_cap_cents: 1000 }, async () => {
      const o = await openOrder(await newCustomer(10), [mk.rajas], mk.quesadilla, 2);
      await redeemOk(cashier.client, o);
      const third = await addOk(a.orgId, a.client, o, mk.quesadilla, 1, [mk.rajas]);
      expect((await orderRow(o)).total_cents).toBe(10000);
      await removeItem(o, third.item_id);
      expect((await orderRow(o)).total_cents).toBe(7000);
      expect((await rewards(o))[0]).toMatchObject({ amount_cents: 1000 });
    });
  });

  it("3x2 después del canje: 2 pambazos + canje (7000) y luego 1 más → el canje deja de ahorrar y vale 0", async () => {
    const o = await openOrder(await newCustomer(10), [mk.tinga], mk.pambazo, 2);
    const out = await redeemOk(cashier.client, o);
    expect(out.total_cents).toBe(7000);
    await updateItem(o, o.item, 3, [mk.tinga]);
    // Sin canje: 3x2 → 14000. Con canje: 21000 − 7000 = 14000: no ahorra → canje 0, paga 14000.
    expect((await orderRow(o)).total_cents).toBe(14000);
    expect((await rewards(o))[0]).toMatchObject({ amount_cents: 0 });
    await payCash(a, o);
    expect(await redeemDebits(o)).toEqual([]);
  });
});

describe("redeem_reward: otros errores", () => {
  it("línea de otra cuenta → not_found; versión vieja → stale", async () => {
    const ana = await newCustomer(10);
    const o = await openOrder(ana);
    const other = await openOrder(null);
    await expectRejected(o, redeem(cashier.client, o, other.item), "not_found");
    await expectRejected(o, redeem(cashier.client, o, randomUUID()), "not_found");
    await expectRejected(o, redeem(cashier.client, o, o.item, { version: o.version - 1 }), "stale");
  });

  it("pieza de $0 (sin opciones obligatorias) → invalid", async () => {
    const o = await openOrder(await newCustomer(10), [], freebie);
    await expectRejected(o, redeem(cashier.client, o, o.item), "invalid");
  });

  it("forma: sin línea, sin request_id, motivo con control o de 201 → invalid", async () => {
    const o = await openOrder(await newCustomer(10));
    await expectRejected(o, redeem(cashier.client, o, null as unknown as string), "invalid");
    await expectRejected(o, redeem(cashier.client, o, o.item, { requestId: null }), "invalid");
    await expectRejected(o, redeem(cashier.client, o, o.item, { reason: "Cumple\taños" }), "invalid");
    await expectRejected(o, redeem(cashier.client, o, o.item, { reason: "a".repeat(201) }), "invalid");
  });

  it("cocinero → forbidden; otro negocio → forbidden; cuenta ajena desde otro negocio → not_found", async () => {
    const o = await openOrder(await newCustomer(10));
    await expectRejected(o, redeem(cook.client, o, o.item), "forbidden");
    await expectRejected(o, redeem(b.client, o, o.item), "forbidden");
    await expectRejected(o, redeem(b.client, o, o.item, { org: b.orgId, branch: b.branchId }), "not_found");
  });
});

describe("redeem_reward: mesero con PIN de gerente", () => {
  it("sin comprobante → forbidden", async () => {
    const o = await openOrder(await newCustomer(10));
    await expectRejected(o, redeem(waiter.client, o, o.item), "forbidden");
    await expectRejected(o, redeem(waiter.client, o, o.item, { reason: "Cumpleaños" }), "forbidden");
  });

  it("comprobante sin motivo → invalid y no se gasta", async () => {
    const o = await openOrder(await newCustomer(10));
    const auth = await receipt(a, "reward.redeem", o.orderId, o.version, "Cumpleaños", 7000, waiter.membershipId);
    await expectRejected(o, redeem(waiter.client, o, o.item, { authorization: auth }), "invalid");
    await expectRejected(o, redeem(waiter.client, o, o.item, { authorization: auth, reason: "   " }), "invalid");
    expect(await receiptUsed(auth)).toBeNull();
  });

  it("comprobante con otro importe, otra versión u otro motivo → forbidden y no se gasta", async () => {
    const o = await openOrder(await newCustomer(10));
    const bad = [
      await receipt(a, "reward.redeem", o.orderId, o.version, "Cumpleaños", 6999, waiter.membershipId),
      await receipt(a, "reward.redeem", o.orderId, o.version - 1, "Cumpleaños", 7000, waiter.membershipId),
      await receipt(a, "reward.redeem", o.orderId, o.version, "Otro motivo", 7000, waiter.membershipId),
      await receipt(a, "discount.apply", o.orderId, o.version, "Cumpleaños", 7000, waiter.membershipId),
    ];
    for (const auth of bad) {
      await expectRejected(o, redeem(waiter.client, o, o.item, { authorization: auth, reason: "Cumpleaños" }), "forbidden");
      expect(await receiptUsed(auth)).toBeNull();
    }
  });

  it("comprobante correcto → canje con autorizador, motivo y comprobante gastado", async () => {
    const o = await openOrder(await newCustomer(10));
    const auth = await receipt(a, "reward.redeem", o.orderId, o.version, "Cumpleaños", 7000, waiter.membershipId);
    const out = await redeemOk(waiter.client, o, o.item, { authorization: auth, reason: " Cumpleaños " });
    expect(out.amount_cents).toBe(7000);
    expect(await rewards(o)).toEqual([
      expect.objectContaining({
        id: out.reward_id,
        amount_cents: 7000,
        reason: "Cumpleaños",
        created_by: waiter.membershipId,
        authorized_by: a.membershipId,
      }),
    ]);
    expect(await receiptUsed(auth)).not.toBeNull();
  });

  it("un rechazo de negocio después del comprobante no lo gasta (saldo 9)", async () => {
    const o = await openOrder(await newCustomer(9));
    const auth = await receipt(a, "reward.redeem", o.orderId, o.version, "Cumpleaños", 7000, waiter.membershipId);
    await expectRejected(o, redeem(waiter.client, o, o.item, { authorization: auth, reason: "Cumpleaños" }), "conflict");
    expect(await receiptUsed(auth)).toBeNull();
  });
});

describe("redeem_reward: idempotencia por request_id", () => {
  it("repetir la misma petición devuelve el mismo canje sin fila ni versión nueva", async () => {
    const o = await openOrder(await newCustomer(10));
    const requestId = randomUUID();
    const v0 = o.version;
    const first = await redeemOk(cashier.client, o, o.item, { requestId });
    const again = await redeem(cashier.client, { ...o, version: v0 }, o.item, { requestId });
    expect(again.error, again.error?.message).toBeNull();
    expect(again.data).toEqual(first);
    expect(await rewards(o)).toHaveLength(1);
    expect((await orderRow(o)).version).toBe(v0 + 1);
  });

  it("el mismo request_id para otra línea, otra cuenta u otra persona → conflict", async () => {
    await withProgram({ max_rewards_per_order: 2 }, async () => {
      const o = await openOrder(await newCustomer(30), [mk.tinga], mk.pambazo, 1);
      const quesa = await addOk(a.orgId, a.client, o, mk.quesadilla, 1, [mk.rajas]);
      const requestId = randomUUID();
      await redeemOk(cashier.client, o, o.item, { requestId });
      await expectRejected(o, redeem(cashier.client, o, quesa.item_id, { requestId }), "conflict");
      await expectRejected(o, redeem(a.client, o, o.item, { requestId }), "conflict");
      const other = await openOrder(await newCustomer(10));
      await expectRejected(other, redeem(cashier.client, other, other.item, { requestId }), "conflict");
    });
  });
});

describe("remove_reward", () => {
  it("borra el canje, el total vuelve, libera la reserva y deja bitácora; el mesero también puede", async () => {
    const ana = await newCustomer(10);
    const o = await openOrder(ana, [mk.tinga, mk.crema]);
    const before = await orderRow(o);
    const out = await redeemOk(cashier.client, o);
    const res = await removeReward(waiter.client, o, out.reward_id);
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({
      version: out.version + 1,
      subtotal_cents: expect.any(Number),
      tax_cents: expect.any(Number),
      total_cents: before.total_cents,
      discount_cents: 0,
    });
    expect(await rewards(o)).toEqual([]);
    expect(((await state(o)).redeem as J)).toMatchObject({ reserved: 0, available: 10, can_redeem: true });
    const { rows: log } = await pg.query(
      "select event, detail from public.access_log where org_id = $1 and membership_id = $2 and event = 'reward_removed'",
      [a.orgId, waiter.membershipId],
    );
    expect(log).toContainEqual({ event: "reward_removed", detail: out.reward_id });
  });

  it("canje inexistente o de otra cuenta → conflict; versión vieja → stale; cocinero → forbidden", async () => {
    const ana = await newCustomer(20);
    const o = await openOrder(ana);
    const other = await openOrder(ana);
    const theirs = await redeemOk(cashier.client, other);
    for (const id of [randomUUID(), theirs.reward_id]) {
      const before = await orderRow(o);
      expect((await removeReward(cashier.client, o, id)).error?.message).toBe("conflict");
      expect(await orderRow(o)).toEqual(before);
    }
    expect(await rewards(other)).toHaveLength(1);
    const mine = await redeemOk(cashier.client, o);
    expect((await removeReward(cashier.client, o, mine.reward_id, o.version - 1)).error?.message).toBe("stale");
    expect((await removeReward(cook.client, o, mine.reward_id)).error?.message).toBe("forbidden");
    expect(await rewards(o)).toHaveLength(1);
  });

  it("cancelar la cuenta libera la reserva (las filas quedan en la cuenta cancelada)", async () => {
    const ana = await newCustomer(10);
    const o = await openOrder(ana);
    await redeemOk(cashier.client, o);
    const res = await a.client.rpc("cancel_order", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_expected_version: o.version,
      p_reason: "Se fue",
      p_authorization: null,
    });
    expect(res.error, res.error?.message).toBeNull();
    expect(await rewards(o)).toHaveLength(1);
    const next = await openOrder(ana);
    expect(((await state(next)).redeem as J)).toMatchObject({ reserved: 0, available: 10, can_redeem: true });
    await redeemOk(cashier.client, next);
  });
});

describe("redeem_reward: concurrencia", () => {
  it("dos cajas, mismo cliente con saldo para un premio: exactamente una gana", async () => {
    for (let round = 0; round < 5; round++) {
      const ana = await newCustomer(10);
      const o1 = await openOrder(ana);
      const o2 = await openOrder(ana);
      const [r1, r2] = await Promise.all([redeem(cashier.client, o1, o1.item), redeem(a.client, o2, o2.item)]);
      const outcomes = [r1.error?.message ?? "ok", r2.error?.message ?? "ok"].sort();
      expect(outcomes, `ronda ${round}`).toEqual(["conflict", "ok"]);
      expect((await rewards(o1)).length + (await rewards(o2)).length).toBe(1);
      expect(((await state(o1)).redeem as J)).toMatchObject({ reserved: 10, available: 0 });
    }
  });
});
