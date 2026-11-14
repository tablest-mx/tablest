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
import {
  addOk,
  closeShiftIn,
  freshOrder,
  ins,
  one,
  payCash,
  seedKitchenCatalog,
  seedMaryKekasPromos,
  type KitchenCatalog,
  type MaryKekasCatalog,
} from "./helpers/orders";

/**
 * Bloque 3B, Tarea 5 (migración 0027): pagos, folio y cobro atómico (`pay_order`).
 *
 * Es dinero real: cada cobro que sale bien se compara contra las filas que quedaron
 * (`paidState`): pagos, cambio, propina de la cuenta, folio, estado e inmutabilidad. Cada
 * rechazo comprueba además que NO quedó nada (ni pagos, ni folio, ni versión nueva).
 */

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember; // payment.take
let cashier2: OrgMember;
let waiter: OrgMember; // sin payment.take
let cat: KitchenCatalog;
let mk: MaryKekasCatalog;
let p10575: string; // IVA 16 %
let p21150: string; // IVA 16 %
let pg: Client;
const orgIds: string[] = [];
const userIds: string[] = [];

const db = () => adminClient();

type Ord = { orderId: string; version: number; branch: string; shift: string };

interface PaymentIn {
  method: string;
  amount_cents: number;
  tip_cents: number;
  received_cents: number | null;
  reference: string | null;
}

const cash = (amount: number, received: number, tip = 0): PaymentIn => ({
  method: "cash",
  amount_cents: amount,
  tip_cents: tip,
  received_cents: received,
  reference: null,
});
const card = (amount: number, tip = 0, reference: string | null = null): PaymentIn => ({
  method: "card",
  amount_cents: amount,
  tip_cents: tip,
  received_cents: null,
  reference,
});
const transfer = (amount: number, tip = 0, reference: string | null = null): PaymentIn => ({
  ...card(amount, tip, reference),
  method: "transfer",
});

const payRaw = (
  client: SupabaseClient,
  o: Ord,
  payments: unknown,
  requestId: string | null = randomUUID(),
  over: Record<string, unknown> = {},
) =>
  client.rpc("pay_order", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_payments: payments,
    p_request_id: requestId,
    ...over,
  });

interface Paid {
  order_id: string;
  folio: number;
  version: number;
  total_cents: number;
  tip_cents: number;
  change_cents: number;
  sent_round: number | null;
  closed_at: string;
}

async function payOk(client: SupabaseClient, o: Ord, payments: PaymentIn[], requestId = randomUUID()): Promise<Paid> {
  const res = await payRaw(client, o, payments, requestId);
  if (res.error) throw new Error(`pay_order: ${res.error.message}`);
  return res.data as Paid;
}

interface OrderRow {
  status: string;
  version: number;
  folio: number | null;
  tip_cents: number;
  closed_at: string | null;
  closed_by: string | null;
  payment_request_id: string | null;
  gross_cents: number;
  discount_cents: number;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  table_id: string | null;
}
interface PaymentRow {
  id: string;
  org_id: string;
  branch_id: string;
  shift_id: string;
  order_id: string;
  method: string;
  amount_cents: number;
  tip_cents: number;
  received_cents: number | null;
  change_cents: number;
  reference: string | null;
  created_by: string;
}

const orderRow = (id: string) => one(db().from("orders").select("*").eq("id", id).single<OrderRow>(), "cuenta");

async function paymentsOf(id: string): Promise<PaymentRow[]> {
  const res = await db().from("payments").select("*").eq("order_id", id).order("position");
  if (res.error) throw new Error(`pagos: ${res.error.message}`);
  return res.data as PaymentRow[];
}

async function linesOf(id: string) {
  const res = await db().from("order_items").select("*").eq("order_id", id).order("created_at").order("id");
  if (res.error) throw new Error(`líneas: ${res.error.message}`);
  return res.data as { id: string; status: string; sent_at: string | null; round: number | null; discount_cents: number }[];
}

/** Lo que queda de una cuenta cobrada, comparado con el retorno de `pay_order`. */
async function paidState(o: Ord, out: Paid) {
  const row = await orderRow(o.orderId);
  const pays = await paymentsOf(o.orderId);
  expect(row.status).toBe("closed");
  expect(row.folio).toBe(out.folio);
  expect(row.version).toBe(out.version);
  expect(row.total_cents).toBe(out.total_cents);
  expect(row.tip_cents).toBe(out.tip_cents);
  expect(new Date(row.closed_at!).getTime()).toBe(new Date(out.closed_at).getTime());
  expect(pays.reduce((s, p) => s + p.amount_cents, 0), "Σ importes = total").toBe(row.total_cents);
  expect(pays.reduce((s, p) => s + p.tip_cents, 0), "Σ propinas = propina de la cuenta").toBe(row.tip_cents);
  expect(pays.reduce((s, p) => s + p.change_cents, 0), "Σ cambio").toBe(out.change_cents);
  for (const p of pays) {
    expect(p).toMatchObject({ org_id: a.orgId, branch_id: o.branch, shift_id: o.shift });
    if (p.method === "cash") {
      expect(p.change_cents).toBe(p.received_cents! - p.amount_cents - p.tip_cents);
    } else {
      expect(p).toMatchObject({ received_cents: null, change_cents: 0 });
    }
  }
  // Nada pendiente de cocina en una venta cerrada.
  expect((await linesOf(o.orderId)).filter((l) => l.status === "active" && l.sent_at === null)).toEqual([]);
  return { row, pays };
}

/** Un rechazo no deja nada: la cuenta sigue abierta en su versión, sin pagos ni folio. */
async function untouched(o: Ord) {
  const row = await orderRow(o.orderId);
  expect(row).toMatchObject({ status: "open", version: o.version, folio: null, tip_cents: 0, payment_request_id: null, closed_by: null });
  expect(await paymentsOf(o.orderId)).toEqual([]);
}

/** Cuenta para llevar nueva (sucursal y turno nuevos) con una línea del producto dado. */
async function orderWith(product: string, qty = 1, client: SupabaseClient = a.client): Promise<Ord> {
  const o = await freshOrder(a, client);
  await addOk(a.orgId, client, o, product, qty, []);
  return o;
}

async function rpcOk(o: Ord, fn: string, args: Record<string, unknown> = {}, client: SupabaseClient = a.client) {
  const res = await client.rpc(fn, { p_org: a.orgId, p_order: o.orderId, p_expected_version: o.version, ...args });
  if (res.error) throw new Error(`${fn}: ${res.error.message}`);
  const out = res.data as { version: number } & Record<string, unknown>;
  o.version = out.version;
  return out;
}

async function discountOk(o: Ord, kind: "percent" | "amount", value: number) {
  const res = await a.client.rpc("apply_discount", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_kind: kind,
    p_value: value,
    p_reason: "Cortesía de la casa",
  });
  if (res.error) throw new Error(`apply_discount: ${res.error.message}`);
  o.version = (res.data as { version: number }).version;
}

async function product(name: string, cents: number): Promise<string> {
  const category = (
    await one(db().from("categories").select("id").eq("org_id", a.orgId).limit(1).single<{ id: string }>(), "categoría")
  ).id;
  const tax = (
    await one(db().from("taxes").select("id").eq("org_id", a.orgId).eq("name", "IVA 16 %").single<{ id: string }>(), "IVA")
  ).id;
  return ins("products", { org_id: a.orgId, category_id: category, tax_id: tax, name, base_price_cents: cents, active: true }, name);
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Cobro A ${run}`);
  b = await createOrgWithOwner(`Cobro B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  cashier2 = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(cashier.userId, cashier2.userId, waiter.userId);
  cat = await seedKitchenCatalog(a.orgId);
  mk = await seedMaryKekasPromos(a.orgId);
  p10575 = await product("Paquete 10575", 10575);
  p21150 = await product("Paquete 21150", 21150);
  pg = new Client({ connectionString: loadLocalEnv().dbUrl });
  await pg.connect();
}, 120_000);

afterAll(async () => {
  await pg?.end();
  await cleanup(orgIds, userIds);
});

// ---------------------------------------------------------------------------
// Permisos y forma de los pagos
// ---------------------------------------------------------------------------

describe("pay_order: permisos y forma de los pagos", () => {
  it("un mesero sin payment.take recibe forbidden", async () => {
    const o = await orderWith(p10575);
    const res = await payRaw(waiter.client, o, [cash(10575, 10575)]);
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
    await untouched(o);
  });

  it("pago único en efectivo: recibido 20000 sobre 10575 + propina 1000 da cambio 8425 y la cuenta queda closed con folio 1, closed_by y tip_cents 1000", async () => {
    const o = await orderWith(p10575);
    await rpcOk(o, "send_to_kitchen");
    const requestId = randomUUID();
    const out = await payOk(cashier.client, o, [cash(10575, 20000, 1000)], requestId);
    expect(Object.keys(out).sort()).toEqual(
      ["order_id", "folio", "version", "total_cents", "tip_cents", "change_cents", "sent_round", "closed_at"].sort(),
    );
    expect(out).toMatchObject({
      order_id: o.orderId,
      folio: 1,
      version: o.version + 1,
      total_cents: 10575,
      tip_cents: 1000,
      change_cents: 8425,
      sent_round: null,
    });
    const { row, pays } = await paidState(o, out);
    expect(row).toMatchObject({ closed_by: cashier.membershipId, payment_request_id: requestId, tip_cents: 1000 });
    expect(pays).toHaveLength(1);
    expect(pays[0]).toMatchObject({
      method: "cash",
      amount_cents: 10575,
      tip_cents: 1000,
      received_cents: 20000,
      change_cents: 8425,
      reference: null,
      created_by: cashier.membershipId,
    });
    // Los importes de la venta no cambiaron al cobrar.
    expect(row).toMatchObject({ gross_cents: 10575, discount_cents: 0, total_cents: 10575 });
  });

  it("recibido menor que importe + propina: invalid", async () => {
    const o = await orderWith(p10575);
    for (const p of [
      cash(10575, 11574, 1000),
      cash(10575, 10574),
      { ...cash(10575, 10575), received_cents: null },
    ]) {
      const res = await payRaw(cashier.client, o, [p]);
      expect(res.error?.message, JSON.stringify(p)).toBe("invalid");
      expect(res.error?.code).toBe("P0001");
    }
    await untouched(o);
    // Recibido exacto (sin cambio) sí entra.
    const out = await payOk(cashier.client, o, [cash(10575, 11575, 1000)]);
    expect(out.change_cents).toBe(0);
  });

  it("tarjeta con received_cents o con cambio: invalid; reference de 61 caracteres: invalid", async () => {
    const o = await orderWith(p10575);
    const bad: [string, unknown][] = [
      ["tarjeta con recibido", [{ ...card(10575), received_cents: 10575 }]],
      ["tarjeta con recibido de más (cambio)", [{ ...card(10575), received_cents: 20000 }]],
      ["transferencia con recibido", [{ ...transfer(10575), received_cents: 10575 }]],
      ["tarjeta con cambio", [{ ...card(10575), change_cents: 100 }]],
      ["referencia de 61", [card(10575, 0, "x".repeat(61))]],
      ["referencia que no es texto", [{ ...card(10575), reference: 123 }]],
      ["efectivo con referencia", [{ ...cash(10575, 10575), reference: "ABC" }]],
      ["método desconocido", [{ ...card(10575), method: "vales" }]],
      ["llave desconocida", [{ ...card(10575), tip: 100 }]],
      ["importe negativo", [card(-1), card(10576)]],
      ["propina negativa", [card(10575, -1)]],
      ["importe y propina en 0", [card(0), card(10575)]],
      ["importe con decimales", [card(10574.5), card(0.5, 1)]],
      ["importe como texto", [{ ...card(10575), amount_cents: "10575" }]],
      ["propina nula", [{ ...card(10575), tip_cents: null }]],
      ["propina ausente", [{ method: "card", amount_cents: 10575, received_cents: null, reference: null }]],
      ["importe mayor que el tope", [card(100_000_001)]],
      ["propina mayor que el tope", [card(10575, 100_000_001)]],
      ["recibido mayor que el tope", [cash(10575, 100_000_001)]],
      ["importe que no cabe en un entero", [card(2 ** 31), card(10575 - 2 ** 31)]],
      ["un pago que no es objeto", [10575]],
      ["un objeto en lugar de arreglo", card(10575)],
      ["nulo", null],
    ];
    for (const [what, payments] of bad) {
      const res = await payRaw(cashier.client, o, payments);
      expect(res.error?.message, what).toBe("invalid");
    }
    for (const [what, over] of [
      ["sin request_id", { p_request_id: null }],
      ["sin versión", { p_expected_version: null }],
    ] as const) {
      const res = await payRaw(cashier.client, o, [card(10575)], randomUUID(), over);
      expect(res.error?.message, what).toBe("invalid");
    }
    // Caracteres de control en la referencia (tabulador, saltos de línea, etc.): invalid,
    // aunque estén en las orillas (el recorte solo quita espacios, como en el resto).
    for (const ref of ["\tAUT", "AUT\n", "A\r\nB", "\t\n", "A\u0007B", "A\u007fB", "A\u0085B", " AUT\t "]) {
      const res = await payRaw(cashier.client, o, [card(10575, 0, ref)]);
      expect(res.error?.message, JSON.stringify(ref)).toBe("invalid");
    }
    await untouched(o);
    // Tampoco entran por la tabla, ni con el rol de servicio.
    for (const ref of ["A\tB", "AUT\n"]) {
      const res = await db().from("payments").insert({
        org_id: a.orgId, branch_id: o.branch, shift_id: o.shift, order_id: o.orderId, position: 1, method: "card",
        amount_cents: 10575, tip_cents: 0, received_cents: null, change_cents: 0, reference: ref, created_by: a.membershipId,
      });
      expect(res.error?.code, JSON.stringify(ref)).toBe("23514");
    }
    await untouched(o);
    // Con 60 caracteres (recortados) sí entra, y una referencia vacía es nula.
    const t = await orderWith(p10575);
    const ref = "  " + "R".repeat(60) + "  ";
    await payOk(cashier.client, t, [card(5000, 0, ref), transfer(5575, 0, "   ")]);
    expect((await paymentsOf(t.orderId)).map((p) => [p.method, p.reference])).toEqual([
      ["card", "R".repeat(60)],
      ["transfer", null],
    ]);
  });

  it("la suma de importes distinta del total (de más o de menos): invalid y no queda ningún pago", async () => {
    const o = await orderWith(p10575);
    for (const payments of [
      [cash(10574, 20000)],
      [cash(10576, 20000)],
      [card(5000), card(5574)],
      [card(5000), card(5576)],
      // Pagar de más con tarjeta no es propina: la propina va en tip_cents.
      [card(11575)],
    ]) {
      const res = await payRaw(cashier.client, o, payments);
      expect(res.error?.message, JSON.stringify(payments)).toBe("invalid");
    }
    await untouched(o);
  });

  it("20 pagos se aceptan y 21 no", async () => {
    const o = await orderWith(p10575);
    // 19 × 529 + 524 = 10575.
    const twenty = [...Array.from({ length: 19 }, () => card(529)), card(524)];
    const twentyOne = [...Array.from({ length: 19 }, () => card(529)), card(523), card(1)];
    expect((await payRaw(cashier.client, o, twentyOne)).error?.message).toBe("invalid");
    await untouched(o);
    const out = await payOk(cashier.client, o, twenty);
    const { pays } = await paidState(o, out);
    expect(pays).toHaveLength(20);
  });

  it("arreglo vacío con total mayor que 0: invalid", async () => {
    const o = await orderWith(p10575);
    expect((await payRaw(cashier.client, o, [])).error?.message).toBe("invalid");
    await untouched(o);
  });
});

// ---------------------------------------------------------------------------
// Casos de cobro
// ---------------------------------------------------------------------------

describe("pay_order: casos de cobro", () => {
  it("caso §0: dos partes de 10575, efectivo y terminal con propina 1500", async () => {
    const o = await freshOrder(a);
    await addOk(a.orgId, a.client, o, mk.pambazo, 3, [mk.rajas]);
    await addOk(a.orgId, a.client, o, mk.quesadilla, 3, [mk.chicharron]);
    await addOk(a.orgId, a.client, o, mk.refresco, 1, []);
    await discountOk(o, "percent", 1000);
    expect(await orderRow(o.orderId)).toMatchObject({ gross_cents: 30500, discount_cents: 9350, total_cents: 21150 });

    const out = await payOk(cashier.client, o, [cash(10575, 20000, 1000), card(10575, 1500, "AUT-123456")]);
    expect(out).toMatchObject({ folio: 1, total_cents: 21150, tip_cents: 2500, change_cents: 8425, sent_round: 1 });
    const { row, pays } = await paidState(o, out);
    expect(pays.map((p) => [p.method, p.amount_cents, p.tip_cents, p.received_cents, p.change_cents, p.reference])).toEqual([
      ["cash", 10575, 1000, 20000, 8425, null],
      ["card", 10575, 1500, null, 0, "AUT-123456"],
    ]);
    // Promociones y descuento quedaron como estaban, y se congelan.
    expect(row).toMatchObject({ gross_cents: 30500, discount_cents: 9350, total_cents: 21150, tip_cents: 2500 });
    const adj = await db().from("order_adjustments").select("kind, amount_cents").eq("order_id", o.orderId).order("kind").order("amount_cents");
    expect(adj.data).toEqual([
      { kind: "discount", amount_cents: 2350 },
      { kind: "promotion", amount_cents: 2000 },
      { kind: "promotion", amount_cents: 5000 },
    ]);
  });

  it("total 0 (cortesía) se cierra sin pagos y con folio", async () => {
    const o = await orderWith(p10575);
    await discountOk(o, "percent", 10000);
    expect((await orderRow(o.orderId)).total_cents).toBe(0);
    const out = await payOk(cashier.client, o, []);
    expect(out).toMatchObject({ folio: 1, total_cents: 0, tip_cents: 0, change_cents: 0, sent_round: 1 });
    const { pays } = await paidState(o, out);
    expect(pays).toEqual([]);

    // Cortesía con propina: un pago de importe 0 que solo lleva la propina.
    const t = await orderWith(p10575);
    await discountOk(t, "amount", 10575);
    const withTip = await payOk(cashier.client, t, [card(0, 500)]);
    expect(withTip).toMatchObject({ total_cents: 0, tip_cents: 500 });
    await paidState(t, withTip);
  });

  it("versión vieja: stale", async () => {
    const o = await orderWith(p10575);
    const old = { ...o };
    await addOk(a.orgId, a.client, o, cat.bebida, 1, []);
    const res = await payRaw(cashier.client, old, [cash(10575, 10575)]);
    expect(res.error?.message).toBe("stale");
    await untouched(o);
    // Con la versión y el total nuevos, sí.
    await payOk(cashier.client, o, [cash(14075, 15000)]);
  });

  it("las líneas pendientes quedan enviadas con la ronda siguiente y sent_round la informa", async () => {
    const o = await orderWith(p10575);
    await rpcOk(o, "send_to_kitchen"); // ronda 1
    await addOk(a.orgId, a.client, o, cat.bebida, 2, []);
    await rpcOk(o, "send_to_kitchen"); // ronda 2
    await addOk(a.orgId, a.client, o, cat.bebida, 1, []);
    const voided = await addOk(a.orgId, a.client, o, cat.bebida, 1, []);
    await rpcOk(o, "remove_item", { p_item: voided.item_id });
    const pending = await addOk(a.orgId, a.client, o, cat.quesadilla, 1, [cat.rajas]);
    const total = (await orderRow(o.orderId)).total_cents;
    const out = await payOk(cashier.client, o, [card(total)]);
    expect(out.sent_round).toBe(3);
    const lines = await linesOf(o.orderId);
    expect(lines.map((l) => l.round)).toEqual([1, 2, 3, 3]);
    expect(lines.find((l) => l.id === pending.item_id)!.sent_at).not.toBeNull();
    // Todas las de la ronda 3 llevan la misma hora, que es la del cobro.
    const third = lines.filter((l) => l.round === 3);
    expect(new Set(third.map((l) => new Date(l.sent_at!).getTime())).size).toBe(1);
    expect(new Date(third[0].sent_at!).getTime()).toBe(new Date(out.closed_at).getTime());
    await paidState(o, out);
  });

  it("cuenta cancelada o sin líneas activas: conflict", async () => {
    const empty = await freshOrder(a);
    expect((await payRaw(cashier.client, empty, [])).error?.message).toBe("conflict");
    await untouched(empty);

    const removed = await orderWith(p10575);
    const line = (await linesOf(removed.orderId))[0];
    await rpcOk(removed, "remove_item", { p_item: line.id });
    expect((await payRaw(cashier.client, removed, [])).error?.message).toBe("conflict");
    await untouched(removed);

    const voided = await orderWith(p10575);
    await rpcOk(voided, "send_to_kitchen");
    await rpcOk(voided, "void_item", { p_item: (await linesOf(voided.orderId))[0].id, p_reason: "Se cayó" });
    expect((await payRaw(cashier.client, voided, [])).error?.message).toBe("conflict");
    await untouched(voided);

    const cancelled = await orderWith(p10575);
    await rpcOk(cancelled, "cancel_order", { p_reason: "Se fueron" });
    const res = await payRaw(cashier.client, cancelled, [cash(10575, 10575)]);
    expect(res.error?.message).toBe("conflict");
    const row = await orderRow(cancelled.orderId);
    expect(row).toMatchObject({ status: "cancelled", folio: null, tip_cents: 0, payment_request_id: null });
    expect(await paymentsOf(cancelled.orderId)).toEqual([]);
  });

  it("turno cerrado con la cuenta abierta (solo alcanzable con el rol de servicio): no_open_shift", async () => {
    const o = await orderWith(p10575);
    const closed = await db()
      .from("shifts")
      .update({ status: "closed", closed_by: a.membershipId, closed_at: new Date().toISOString(), expected_cash_cents: 0, counted_cash_cents: 0, difference_cents: 0, expected_card_cents: 0, counted_card_cents: 0, difference_card_cents: 0, expected_transfer_cents: 0, counted_transfer_cents: 0, difference_transfer_cents: 0, tips_cents: 0 })
      .eq("id", o.shift);
    expect(closed.error).toBeNull();
    const res = await payRaw(cashier.client, o, [cash(10575, 10575)]);
    expect(res.error?.message).toBe("no_open_shift");
    await untouched(o);
  });

  it("la mesa queda libre: open_order abre una cuenta nueva", async () => {
    const { branch } = await freshOrder(a);
    const shift = (
      await one(db().from("shifts").select("id").eq("branch_id", branch).eq("status", "open").single<{ id: string }>(), "turno")
    ).id;
    const table = await ins("dining_tables", { org_id: a.orgId, branch_id: branch, name: "Mesa 7", sort_order: 7 }, "mesa");
    const open = () =>
      a.client.rpc("open_order", { p_org: a.orgId, p_branch: branch, p_kind: "dine_in", p_table: table, p_customer_name: null });
    const first = (await open()).data as { order_id: string; version: number; existing: boolean };
    expect(first.existing).toBe(false);
    const o: Ord = { orderId: first.order_id, version: first.version, branch, shift };
    await addOk(a.orgId, a.client, o, p10575, 1, []);
    expect(((await open()).data as { order_id: string }).order_id).toBe(o.orderId);
    await payOk(cashier.client, o, [cash(10575, 10575)]);
    const next = (await open()).data as { order_id: string; existing: boolean };
    expect(next.existing).toBe(false);
    expect(next.order_id).not.toBe(o.orderId);
  });

  it("otra sucursal: not_found; otro negocio: forbidden", async () => {
    const o = await orderWith(p10575);
    const elsewhere = await freshOrder(a);
    for (const [what, over] of [
      ["otra sucursal del mismo negocio", { p_branch: elsewhere.branch }],
      ["cuenta inexistente", { p_order: randomUUID() }],
    ] as const) {
      const res = await payRaw(cashier.client, o, [cash(10575, 10575)], randomUUID(), over);
      expect(res.error?.message, what).toBe("not_found");
      expect(res.error?.code, what).toBe("P0001");
    }
    for (const [what, client, over] of [
      ["p_org de otro negocio", cashier.client, { p_org: b.orgId }],
      ["sucursal de otro negocio", cashier.client, { p_branch: b.branchId }],
      ["dueño de otro negocio", b.client, {}],
    ] as const) {
      const res = await payRaw(client, o, [cash(10575, 10575)], randomUUID(), over);
      expect(res.error?.message, what).toBe("forbidden");
      expect(res.error?.code, what).toBe("42501");
    }
    await untouched(o);
  });
});

// ---------------------------------------------------------------------------
// Idempotencia y concurrencia
// ---------------------------------------------------------------------------

describe("pay_order: idempotencia y cobros simultáneos", () => {
  it("segunda llamada con el mismo request_id devuelve el mismo folio y no duplica pagos, también tras cerrar el turno", async () => {
    const o = await orderWith(p21150);
    const requestId = randomUUID();
    const payments = [cash(10575, 20000, 1000), card(10575, 1500)];
    const first = await payOk(cashier.client, o, payments, requestId);
    // Reintento idéntico (la versión que vio la pantalla ya no es la de la cuenta).
    const again = await payRaw(cashier.client, o, payments, requestId);
    expect(again.error).toBeNull();
    expect(again.data).toEqual(first);
    // Otra caja con permiso que reintenta el mismo identificador recibe lo mismo.
    expect((await payRaw(cashier2.client, o, payments, requestId)).data).toEqual(first);
    expect(await paymentsOf(o.orderId)).toHaveLength(2);

    const closed = await closeShiftIn(a.client, a.orgId, o.shift, 0);
    expect(closed.error).toBeNull();
    const late = await payRaw(cashier.client, o, payments, requestId);
    expect(late.error).toBeNull();
    expect(late.data).toEqual(first);
    expect(await paymentsOf(o.orderId)).toHaveLength(2);
    // Un reintento sin permiso no recibe nada.
    expect((await payRaw(waiter.client, o, payments, requestId)).error?.message).toBe("forbidden");
  });

  it("dos llamadas simultáneas con distinto request_id: una gana y la otra recibe conflict", async () => {
    for (let round = 0; round < 5; round++) {
      const o = await orderWith(p10575);
      const [x, y] = await Promise.all([
        payRaw(cashier.client, o, [cash(10575, 20000)]),
        payRaw(cashier2.client, o, [card(10575, 500)]),
      ]);
      const ok = [x, y].filter((r) => r.error === null);
      const bad = [x, y].filter((r) => r.error !== null);
      expect(ok, `ronda ${round}`).toHaveLength(1);
      expect(bad.map((r) => r.error?.message), `ronda ${round}`).toEqual(["conflict"]);
      const { pays } = await paidState(o, ok[0].data as Paid);
      expect(pays).toHaveLength(1);
      expect((ok[0].data as Paid).folio).toBe(1);
    }
  });

  it("doble clic: dos llamadas simultáneas con el mismo request_id dan el mismo resultado y un solo cobro", async () => {
    for (let round = 0; round < 5; round++) {
      const o = await orderWith(p10575);
      const requestId = randomUUID();
      const [x, y] = await Promise.all([
        payRaw(cashier.client, o, [cash(10575, 20000, 300)], requestId),
        payRaw(cashier.client, o, [cash(10575, 20000, 300)], requestId),
      ]);
      expect(x.error, `ronda ${round}`).toBeNull();
      expect(y.error, `ronda ${round}`).toBeNull();
      expect(x.data).toEqual(y.data);
      const { pays } = await paidState(o, x.data as Paid);
      expect(pays).toHaveLength(1);
    }
  });

  it("el mismo request_id en otra cuenta: conflict", async () => {
    const o = await orderWith(p10575);
    const other = await orderWith(p10575);
    const requestId = randomUUID();
    await payOk(cashier.client, o, [cash(10575, 10575)], requestId);
    const res = await payRaw(cashier.client, other, [cash(10575, 10575)], requestId);
    expect(res.error?.message).toBe("conflict");
    await untouched(other);

    // Y al mismo tiempo sobre dos cuentas abiertas: una gana, la otra conflict.
    const x = await orderWith(p10575);
    const y = await orderWith(p10575);
    const shared = randomUUID();
    const both = await Promise.all([
      payRaw(cashier.client, x, [card(10575)], shared),
      payRaw(cashier2.client, y, [card(10575)], shared),
    ]);
    expect(both.filter((r) => r.error === null)).toHaveLength(1);
    expect(both.filter((r) => r.error !== null).map((r) => r.error?.message)).toEqual(["conflict"]);
    const statuses = [(await orderRow(x.orderId)).status, (await orderRow(y.orderId)).status].sort();
    expect(statuses).toEqual(["closed", "open"]);
  });

  it("el mismo request_id con otro cuerpo (recibido, método, propina, número u orden de pagos, referencia): conflict y nada cambia, también tras cerrar el turno", async () => {
    const o = await orderWith(p21150);
    const requestId = randomUUID();
    const payments = [cash(10575, 20000, 1000), card(10575, 1500, "AUT-1")];
    const first = await payOk(cashier.client, o, payments, requestId);
    const before = { order: await orderRow(o.orderId), pays: await paymentsOf(o.orderId) };
    const counter = (await db().from("folio_counters").select("*").eq("branch_id", o.branch)).data;

    const variants: [string, PaymentIn[]][] = [
      ["otro recibido", [cash(10575, 50000, 1000), card(10575, 1500, "AUT-1")]],
      ["otro método", [card(10575, 1000), card(10575, 1500, "AUT-1")]],
      ["transferencia en lugar de terminal", [cash(10575, 20000, 1000), transfer(10575, 1500, "AUT-1")]],
      ["otra propina", [cash(10575, 20000, 900), card(10575, 1500, "AUT-1")]],
      ["otra referencia", [cash(10575, 20000, 1000), card(10575, 1500, "AUT-2")]],
      ["sin referencia", [cash(10575, 20000, 1000), card(10575, 1500)]],
      ["otro reparto del importe", [cash(10574, 20000, 1000), card(10576, 1500, "AUT-1")]],
      ["orden invertido", [card(10575, 1500, "AUT-1"), cash(10575, 20000, 1000)]],
      ["un pago menos", [cash(21150, 30000, 2500)]],
      ["un pago más", [cash(10575, 20000, 1000), card(5000, 1500, "AUT-1"), card(5575)]],
      ["sin pagos", []],
    ];
    const check = async (when: string) => {
      for (const [what, body] of variants) {
        const res = await payRaw(cashier.client, o, body, requestId);
        expect(res.error?.message, `${when}: ${what}`).toBe("conflict");
        expect(res.error?.code, `${when}: ${what}`).toBe("P0001");
      }
      expect(await orderRow(o.orderId)).toEqual(before.order);
      expect(await paymentsOf(o.orderId)).toEqual(before.pays);
      expect((await db().from("folio_counters").select("*").eq("branch_id", o.branch)).data).toEqual(counter);
      // El reintento idéntico sigue dando lo guardado (la referencia se compara ya recortada).
      const same = await payRaw(cashier.client, o, [cash(10575, 20000, 1000), card(10575, 1500, "  AUT-1 ")], requestId);
      expect(same.error, when).toBeNull();
      expect(same.data, when).toEqual(first);
    };
    await check("turno abierto");
    const closed = await closeShiftIn(a.client, a.orgId, o.shift, 0);
    expect(closed.error).toBeNull();
    await check("turno cerrado");
  });

  it("doble clic con el mismo request_id y cuerpos distintos al mismo tiempo: uno cobra y el otro recibe conflict", async () => {
    for (let round = 0; round < 3; round++) {
      const o = await orderWith(p10575);
      const requestId = randomUUID();
      const [x, y] = await Promise.all([
        payRaw(cashier.client, o, [cash(10575, 20000)], requestId),
        payRaw(cashier.client, o, [cash(10575, 50000)], requestId),
      ]);
      const ok = [x, y].filter((r) => r.error === null);
      expect(ok, `ronda ${round}`).toHaveLength(1);
      expect([x, y].filter((r) => r.error !== null).map((r) => r.error?.message), `ronda ${round}`).toEqual(["conflict"]);
      const { pays } = await paidState(o, ok[0].data as Paid);
      expect(pays).toHaveLength(1);
      expect(pays[0].change_cents).toBe((ok[0].data as Paid).change_cents);
    }
  });

  it("pay_order contra close_shift al mismo tiempo: sin interbloqueo; el cobro sale y el corte espera o da open_orders", async () => {
    for (let round = 0; round < 5; round++) {
      const o = await orderWith(p10575);
      const [pay, close] = await Promise.all([
        payRaw(cashier.client, o, [cash(10575, 20000)]),
        closeShiftIn(a.client, a.orgId, o.shift, 50000),
      ]);
      expect(pay.error, `ronda ${round}`).toBeNull();
      expect([null, "open_orders"], `ronda ${round}`).toContain(close.error?.message ?? null);
      await paidState(o, pay.data as Paid);
      const shift = await one(db().from("shifts").select("status").eq("id", o.shift).single<{ status: string }>(), "turno");
      expect(shift.status, `ronda ${round}`).toBe(close.error ? "open" : "closed");
    }
  });

  it("pay_order contra add_item sobre la misma versión: sin interbloqueo; uno gana y nunca se cobra el total viejo con la línea nueva", async () => {
    for (let round = 0; round < 5; round++) {
      const o = await orderWith(p10575);
      const [pay, add] = await Promise.all([
        payRaw(cashier.client, o, [card(10575)]),
        a.client.rpc("add_item", {
          p_org: a.orgId, p_order: o.orderId, p_expected_version: o.version, p_product: cat.bebida, p_qty: 1, p_note: null, p_modifier_ids: [],
        }),
      ]);
      const ok = [pay, add].filter((r) => r.error === null);
      expect(ok, `ronda ${round}`).toHaveLength(1);
      const lines = (await linesOf(o.orderId)).filter((l) => l.status === "active");
      if (pay.error === null) {
        expect(["conflict", "stale"], `ronda ${round}`).toContain(add.error?.message);
        await paidState(o, pay.data as Paid);
        expect(lines).toHaveLength(1);
      } else {
        expect(pay.error.message, `ronda ${round}`).toBe("stale");
        o.version = (add.data as { version: number }).version;
        await untouched(o);
        expect(lines).toHaveLength(2);
      }
    }
  });

  it("una cuenta ya cobrada con otro request_id: conflict y nada cambia", async () => {
    const o = await orderWith(p10575);
    const first = await payOk(cashier.client, o, [cash(10575, 10575)]);
    const res = await payRaw(cashier.client, { ...o, version: first.version }, [cash(10575, 10575)]);
    expect(res.error?.message).toBe("conflict");
    expect(await paymentsOf(o.orderId)).toHaveLength(1);
    expect((await orderRow(o.orderId)).version).toBe(first.version);
  });
});

// ---------------------------------------------------------------------------
// Inmutabilidad y disparadores
// ---------------------------------------------------------------------------

describe("venta cerrada: inmutable para todos", () => {
  it("tras cerrar, ni service_role cambia la cuenta, sus líneas, opciones, ajustes o pagos; add_item, apply_discount y cancel_order responden conflict", async () => {
    const o = await freshOrder(a);
    await addOk(a.orgId, a.client, o, mk.pambazo, 3, [mk.rajas, mk.crema]);
    await addOk(a.orgId, a.client, o, mk.refresco, 1, []);
    await discountOk(o, "percent", 500);
    const total = (await orderRow(o.orderId)).total_cents;
    const out = await payOk(cashier.client, o, [cash(total, total + 1000, 200)]);
    const closed = { ...o, version: out.version };

    const before = {
      order: await orderRow(o.orderId),
      lines: await linesOf(o.orderId),
      pays: await paymentsOf(o.orderId),
      adj: (await db().from("order_adjustments").select("*").eq("order_id", o.orderId).order("id")).data,
    };
    const line = before.lines[0];
    const mod = (await db().from("order_item_modifiers").select("*").eq("item_id", line.id).order("id")).data!;
    expect(mod.length).toBeGreaterThan(0);
    const adjId = (before.adj as { id: string }[])[0].id;

    const writes: [string, PromiseLike<{ error: { message: string } | null }>][] = [
      ["cuenta: nota del cliente", db().from("orders").update({ customer_name: "Otro" }).eq("id", o.orderId)],
      ["cuenta: total", db().from("orders").update({ total_cents: 1, gross_cents: 1, discount_cents: 0 }).eq("id", o.orderId)],
      ["cuenta: propina", db().from("orders").update({ tip_cents: 0 }).eq("id", o.orderId)],
      ["cuenta: folio", db().from("orders").update({ folio: 99 }).eq("id", o.orderId)],
      ["cuenta: reabrir", db().from("orders").update({ status: "open", folio: null, closed_at: null, closed_by: null, payment_request_id: null, tip_cents: 0 }).eq("id", o.orderId)],
      ["cuenta: borrar", db().from("orders").delete().eq("id", o.orderId)],
      ["línea: cantidad", db().from("order_items").update({ qty: 9 }).eq("id", line.id)],
      ["línea: descuento", db().from("order_items").update({ discount_cents: 0 }).eq("id", line.id)],
      ["línea: anular", db().from("order_items").update({ status: "void", voided_by: a.membershipId, void_reason: "x", voided_at: new Date().toISOString() }).eq("id", line.id)],
      ["línea: borrar", db().from("order_items").delete().eq("id", line.id)],
      ["opción: borrar", db().from("order_item_modifiers").delete().eq("id", mod[0].id)],
      ["opción: insertar", db().from("order_item_modifiers").insert({ ...mod[0], id: randomUUID() })],
      ["ajuste: importe", db().from("order_adjustments").update({ amount_cents: 0 }).eq("id", adjId)],
      ["ajuste: borrar", db().from("order_adjustments").delete().eq("id", adjId)],
      ["pago: importe", db().from("payments").update({ amount_cents: 1 }).eq("id", before.pays[0].id)],
      ["pago: borrar", db().from("payments").delete().eq("id", before.pays[0].id)],
      [
        "pago: insertar otro",
        db().from("payments").insert({ ...before.pays[0], id: randomUUID(), position: 2, amount_cents: 0, tip_cents: 100, received_cents: 100, change_cents: 0 }),
      ],
    ];
    for (const [what, q] of writes) {
      const res = await q;
      expect(res.error?.message, what).toBe("conflict");
    }
    const line2 = await db().from("order_items").insert({
      org_id: a.orgId, order_id: o.orderId, product_id: mk.refresco, name_snapshot: "Colado", base_price_cents: 1,
      tax_rate_bps: 0, tax_kind: "exempt", qty: 1, added_by: a.membershipId, line_total_cents: 1, tax_cents: 0,
    });
    expect(line2.error?.message).toBe("conflict");

    for (const [what, res] of [
      ["add_item", await a.client.rpc("add_item", { p_org: a.orgId, p_order: o.orderId, p_expected_version: closed.version, p_product: mk.refresco, p_qty: 1, p_note: null, p_modifier_ids: [] })],
      ["apply_discount", await a.client.rpc("apply_discount", { p_org: a.orgId, p_branch: o.branch, p_order: o.orderId, p_expected_version: closed.version, p_kind: "percent", p_value: 1000, p_reason: "x" })],
      ["remove_discount", await a.client.rpc("remove_discount", { p_org: a.orgId, p_branch: o.branch, p_order: o.orderId, p_expected_version: closed.version })],
      ["cancel_order", await a.client.rpc("cancel_order", { p_org: a.orgId, p_order: o.orderId, p_expected_version: closed.version, p_reason: "x" })],
      ["void_item", await a.client.rpc("void_item", { p_org: a.orgId, p_order: o.orderId, p_item: line.id, p_expected_version: closed.version, p_reason: "x" })],
      ["send_to_kitchen", await a.client.rpc("send_to_kitchen", { p_org: a.orgId, p_order: o.orderId, p_expected_version: closed.version })],
      ["set_order_customer", await a.client.rpc("set_order_customer", { p_org: a.orgId, p_branch: o.branch, p_order: o.orderId, p_expected_version: closed.version, p_customer_name: "x" })],
      ["_recalc_order", await db().rpc("_recalc_order", { p_org: a.orgId, p_order: o.orderId, p_version: closed.version + 1 })],
    ] as const) {
      expect(res.error?.message, what).toBe("conflict");
    }

    expect(await orderRow(o.orderId)).toEqual(before.order);
    expect(await linesOf(o.orderId)).toEqual(before.lines);
    expect(await paymentsOf(o.orderId)).toEqual(before.pays);
    expect((await db().from("order_adjustments").select("*").eq("order_id", o.orderId).order("id")).data).toEqual(before.adj);
    expect((await db().from("order_item_modifiers").select("*").eq("item_id", line.id).order("id")).data).toEqual(mod);
  });

  it("no se puede cerrar por UPDATE directo sin pagos (disparador)", async () => {
    const o = await orderWith(p10575);
    await rpcOk(o, "send_to_kitchen");
    const closeDirect = (extra: Record<string, unknown> = {}) =>
      db()
        .from("orders")
        .update({
          status: "closed",
          folio: 1,
          closed_at: new Date().toISOString(),
          closed_by: a.membershipId,
          payment_request_id: randomUUID(),
          version: o.version + 1,
          ...extra,
        })
        .eq("id", o.orderId);
    expect((await closeDirect()).error?.message, "sin pagos").toBe("conflict");
    // Sin folio, sin quién ni identificador lo rechaza además el check, aun sin disparador
    // (se prueba con los disparadores apagados, en una transacción que se revierte).
    for (const k of ["folio", "closed_by", "payment_request_id", "closed_at"]) {
      await pg.query("begin");
      try {
        await pg.query("set local session_replication_role = replica");
        const fields: Record<string, string> = {
          folio: "1",
          closed_at: "clock_timestamp()",
          closed_by: "$2::uuid",
          payment_request_id: "gen_random_uuid()",
        };
        fields[k] = "null";
        const sets = Object.entries(fields).map(([c, v]) => `${c} = ${v}`).join(", ");
        const err = await pg
          .query(`update public.orders set status = 'closed', ${sets} where id = $1 and $2::uuid is not null`, [
            o.orderId,
            a.membershipId,
          ])
          .then(() => null, (e: { code?: string }) => e.code);
        expect(err, k).toBe("23514");
      } finally {
        await pg.query("rollback");
      }
    }
    // Y una cuenta abierta o cancelada no lleva datos de cierre ni propina.
    for (const set of ["folio = 1", "closed_by = $2", "payment_request_id = gen_random_uuid()", "tip_cents = 1"]) {
      await pg.query("begin");
      try {
        await pg.query("set local session_replication_role = replica");
        const err = await pg
          .query(`update public.orders set ${set} where id = $1 and $2::uuid is not null`, [o.orderId, a.membershipId])
          .then(() => null, (e: { code?: string }) => e.code);
        expect(err, set).toBe("23514");
      } finally {
        await pg.query("rollback");
      }
    }
    await untouched(o);

    // Un pago metido a mano en la cuenta abierta no basta si no suma el total, ni si la
    // propina de la cuenta no es la de sus pagos, ni si el cierre cambia los importes.
    const pay = await db().from("payments").insert({
      org_id: a.orgId, branch_id: o.branch, shift_id: o.shift, order_id: o.orderId, position: 1, method: "card",
      amount_cents: 10000, tip_cents: 300, received_cents: null, change_cents: 0, reference: null, created_by: a.membershipId,
    });
    expect(pay.error).toBeNull();
    expect((await closeDirect({ tip_cents: 300 })).error?.message, "suma menor").toBe("conflict");
    const pay2 = await db().from("payments").insert({
      org_id: a.orgId, branch_id: o.branch, shift_id: o.shift, order_id: o.orderId, position: 2, method: "cash",
      amount_cents: 575, tip_cents: 0, received_cents: 1000, change_cents: 425, reference: null, created_by: a.membershipId,
    });
    expect(pay2.error).toBeNull();
    expect((await closeDirect({ tip_cents: 0 })).error?.message, "propina distinta").toBe("conflict");
    expect((await closeDirect({ tip_cents: 300, total_cents: 10574, discount_cents: 1 })).error?.message, "cambia importes").toBe("conflict");
    // Folio que no salió del contador de la sucursal.
    expect((await closeDirect({ tip_cents: 300 })).error?.message, "folio sin contador").toBe("conflict");
    expect((await orderRow(o.orderId)).status).toBe("open");

    // Un pago mal formado lo rechaza la tabla, también con el rol de servicio.
    const badPays: [string, Record<string, unknown>][] = [
      ["efectivo sin recibido", { method: "cash", amount_cents: 100, received_cents: null, change_cents: 0 }],
      ["efectivo con cambio mal calculado", { method: "cash", amount_cents: 100, received_cents: 200, change_cents: 0 }],
      ["tarjeta con cambio", { method: "card", amount_cents: 100, received_cents: null, change_cents: 5 }],
      ["tarjeta con recibido", { method: "card", amount_cents: 100, received_cents: 100, change_cents: 0 }],
      ["importe y propina en 0", { method: "card", amount_cents: 0, tip_cents: 0, received_cents: null, change_cents: 0 }],
    ];
    for (const [what, p] of badPays) {
      const res = await db().from("payments").insert({
        org_id: a.orgId, branch_id: o.branch, shift_id: o.shift, order_id: o.orderId, position: 3, tip_cents: 0, reference: null,
        created_by: a.membershipId, ...p,
      });
      expect(res.error?.code, what).toBe("23514");
    }
    // Pago en otro turno o sucursal que no son los de la cuenta.
    const other = await freshOrder(a);
    const misplaced = await db().from("payments").insert({
      org_id: a.orgId, branch_id: other.branch, shift_id: other.shift, order_id: o.orderId, position: 3, method: "card",
      amount_cents: 1, tip_cents: 0, received_cents: null, change_cents: 0, reference: null, created_by: a.membershipId,
    });
    expect(misplaced.error?.message).toBe("invalid");
    // Una cuenta con pagos no se cancela.
    expect((await a.client.rpc("cancel_order", { p_org: a.orgId, p_order: o.orderId, p_expected_version: o.version, p_reason: "x" })).error?.message).toBe("conflict");
  });

  it("antes de cobrar se verifica que el descuento de las líneas sea el de la cuenta (conflict, sin pagos ni folio)", async () => {
    const o = await orderWith(p10575);
    await addOk(a.orgId, a.client, o, cat.bebida, 1, []);
    const lines = await linesOf(o.orderId);
    // Solo alcanzable con el rol de servicio: una línea sin enviar con descuento propio.
    await pg.query(
      `update public.order_items
          set discount_cents = 100,
              tax_cents = public._line_tax(line_total_cents - 100, tax_rate_bps, tax_kind)
        where id = $1`,
      [lines[0].id],
    );
    const total = (await orderRow(o.orderId)).total_cents;
    const res = await payRaw(cashier.client, o, [card(total)]);
    expect(res.error?.message).toBe("conflict");
    await untouched(o);
    expect((await linesOf(o.orderId)).every((l) => l.sent_at === null)).toBe(true);
  });

  it("cierre directo (disparador): con una línea pendiente de cocina o con gross, descuento o impuesto descuadrados contra las líneas, conflict", async () => {
    const o = await orderWith(p10575);
    await rpcOk(o, "send_to_kitchen");
    await addOk(a.orgId, a.client, o, cat.bebida, 1, []); // pendiente
    const total = (await orderRow(o.orderId)).total_cents;
    // Todo lo demás cuadra: pagos que suman el total y el contador en 1.
    const pay = await db().from("payments").insert({
      org_id: a.orgId, branch_id: o.branch, shift_id: o.shift, order_id: o.orderId, position: 1, method: "card",
      amount_cents: total, tip_cents: 0, received_cents: null, change_cents: 0, reference: null, created_by: a.membershipId,
    });
    expect(pay.error).toBeNull();
    const counter = await db().from("folio_counters").insert({ org_id: a.orgId, branch_id: o.branch, last_folio: 1 });
    expect(counter.error).toBeNull();

    const closeSql = `update public.orders
                         set status = 'closed', folio = 1, closed_at = clock_timestamp(), closed_by = $2,
                             payment_request_id = gen_random_uuid(), version = version + 1
                       where id = $1`;
    // Cada intento en su transacción, que se revierte.
    const attempt = async (what: string, prep: string | null) => {
      await pg.query("begin");
      try {
        if (prep) await pg.query(prep, [o.orderId]);
        const err = await pg
          .query(closeSql, [o.orderId, a.membershipId])
          .then(() => null, (e: { message?: string }) => e.message);
        expect(err, what).toBe("conflict");
      } finally {
        await pg.query("rollback");
      }
    };
    await attempt("línea pendiente", null);
    await rpcOk(o, "send_to_kitchen");
    const mismatches: [string, string][] = [
      // gross y descuento suben juntos (el total no cambia y los pagos siguen cuadrando).
      ["gross y descuento", "update public.orders set gross_cents = gross_cents + 100, discount_cents = discount_cents + 100 where id = $1"],
      // impuesto de la cuenta distinto de Σ impuestos de las líneas (subtotal + impuesto = total).
      ["impuesto de más", "update public.orders set tax_cents = tax_cents + 1, subtotal_cents = subtotal_cents - 1 where id = $1"],
      ["impuesto de menos", "update public.orders set tax_cents = tax_cents - 1, subtotal_cents = subtotal_cents + 1 where id = $1"],
    ];
    for (const [what, prep] of mismatches) await attempt(what, prep);
    expect((await orderRow(o.orderId)).status).toBe("open");

    // Control: con todo cuadrado el mismo cierre directo sí pasa.
    const ok = await pg.query(closeSql, [o.orderId, a.membershipId]).then(() => null, (e: { message?: string }) => e.message);
    expect(ok).toBeNull();
    expect((await orderRow(o.orderId)).status).toBe("closed");
  });

  it("una violación del índice de folio no se disfraza de conflict (solo la del request_id lo es)", async () => {
    const x = await orderWith(p10575);
    // Solo alcanzable apagando los disparadores: una cuenta de la sucursal ya cerrada con el
    // folio 1 sin contador. El siguiente cobro de la sucursal toma el folio 1 y choca.
    await pg.query("begin");
    try {
      await pg.query("set local session_replication_role = replica");
      await pg.query(
        `update public.orders
            set status = 'closed', folio = 1, closed_at = clock_timestamp(), closed_by = $2,
                payment_request_id = gen_random_uuid(), version = version + 1
          where id = $1`,
        [x.orderId, a.membershipId],
      );
      await pg.query("commit");
    } catch (e) {
      await pg.query("rollback");
      throw e;
    }
    const opened = await a.client.rpc("open_order", {
      p_org: a.orgId, p_branch: x.branch, p_kind: "takeout", p_table: null, p_customer_name: null,
    });
    expect(opened.error).toBeNull();
    const y: Ord = { orderId: (opened.data as { order_id: string }).order_id, version: (opened.data as { version: number }).version, branch: x.branch, shift: x.shift };
    await addOk(a.orgId, a.client, y, p10575, 1, []);
    const res = await payRaw(cashier.client, y, [card(10575)]);
    expect(res.error?.code).toBe("23505");
    expect(res.error?.message).not.toBe("conflict");
    expect(res.error?.message).toContain("orders_branch_folio_idx");
    await untouched(y);
    expect((await db().from("folio_counters").select("*").eq("branch_id", x.branch)).data).toEqual([]);
  });

  it("nadie inserta pagos ni toca folio_counters directamente (42501)", async () => {
    const o = await orderWith(p10575);
    await payCash(a, o);
    const pay = (await paymentsOf(o.orderId))[0];
    const counter = await one(
      db().from("folio_counters").select("*").eq("branch_id", o.branch).single<Record<string, unknown>>(),
      "contador",
    );
    for (const client of [a.client, cashier.client]) {
      const attempts: [string, PromiseLike<{ error: { code?: string } | null }>][] = [
        ["insertar pago", client.from("payments").insert({ ...pay, id: randomUUID(), position: 2 })],
        ["cambiar pago", client.from("payments").update({ amount_cents: 1 }).eq("id", pay.id)],
        ["borrar pago", client.from("payments").delete().eq("id", pay.id)],
        ["insertar contador", client.from("folio_counters").insert({ org_id: a.orgId, branch_id: a.branchId, last_folio: 1 })],
        ["cambiar contador", client.from("folio_counters").update({ last_folio: 0 }).eq("branch_id", o.branch)],
        ["borrar contador", client.from("folio_counters").delete().eq("branch_id", o.branch)],
      ];
      for (const [what, q] of attempts) {
        expect((await q).error?.code, what).toBe("42501");
      }
    }
    // Leer sí: lo que la caja necesita para el recibo.
    const read = await cashier.client.from("payments").select("id, amount_cents").eq("order_id", o.orderId);
    expect(read.data).toEqual([{ id: pay.id, amount_cents: pay.amount_cents }]);
    expect(await paymentsOf(o.orderId)).toEqual([pay]);
    expect(await one(db().from("folio_counters").select("*").eq("branch_id", o.branch).single(), "contador")).toEqual(counter);
    // Las internas no son de la API.
    expect((await a.client.rpc("_paid_result", { p_org: a.orgId, p_order: o.orderId })).error?.code).toBe("42501");
  });
});
