import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  adminClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { ins, receipt, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";
import { punch, seedStaff } from "./helpers/clock";

/**
 * Capa de aplicación del cobro (Bloque 3B, Tarea 8) contra Supabase local con sesiones reales:
 * servicio, lecturas de ventas y acciones de servidor. Lo único simulado es de dónde salen la
 * sesión y la cookie de vinculación.
 */

const sess = vi.hoisted(() => ({
  session: null as unknown,
  device: null as { orgId: string; branchId: string } | null,
}));

vi.mock("@/lib/supabase/server", async () => {
  const { adminClient: admin } = await import("./helpers");
  return { createServerClient: async () => sess.session, createAdminClient: () => admin() };
});
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => sess.device }));
const revalidate = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));

import {
  addItem,
  applyDiscount,
  closeShift,
  findSaleByFolio,
  getOrder,
  getClockedMembers,
  getSale,
  getShiftSummary,
  listShiftSales,
  openOrder,
  openShift,
  payOrder,
  refundOrder,
  removeDiscount,
  setOrderCustomer,
  type OrderCtx,
} from "@/lib/orders/service";
import type { OrderResult } from "@/lib/orders/errors";
import type { PaymentInput } from "@/lib/orders/payments";
import {
  applyDiscountAction,
  findSaleByFolioAction,
  getSaleAction,
  getShiftSummaryAction,
  getTipContextAction,
  listShiftSalesAction,
  payOrderAction,
  refundOrderAction,
  removeDiscountAction,
  removePromotionAction,
  setOrderCustomerAction,
} from "@/app/caja/checkout-actions";
import { getOrderAction } from "@/app/caja/orders-actions";

let a: OrgWithOwner;
let cashier: OrgMember;
let waiter: OrgMember;
let cat: KitchenCatalog;
const orgIds: string[] = [];
const userIds: string[] = [];

const db = () => adminClient();
const ctxFor = (client: SupabaseClient, branch: string): OrderCtx => ({ db: client, orgId: a.orgId, branchId: branch });
function data<T>(r: OrderResult<T>): T {
  if (!r.ok) throw new Error(`esperaba ok, llegó ${r.error}`);
  return r.data;
}
const asCashier = (branch: string) => {
  sess.session = cashier.client;
  sess.device = { orgId: a.orgId, branchId: branch };
};

/** Sucursal nueva con turno abierto y una cuenta para llevar con `qty` bebidas de 3500 (IVA incluido). */
async function setup(qty = 2) {
  const branch = await ins("branches", { org_id: a.orgId, name: `Caja ${crypto.randomUUID().slice(0, 6)}` }, "sucursal");
  const ctx = ctxFor(cashier.client, branch);
  const shift = data(await openShift(ctx, 10000));
  const order = data(await openOrder(ctx, { kind: "takeout", tableId: null, customerName: null }));
  const added = data(
    await addItem(ctx, {
      orderId: order.order_id,
      expectedVersion: order.version,
      productId: cat.bebida,
      qty,
      note: null,
      modifierIds: [],
    }),
  );
  return { branch, ctx, shiftId: shift.shift_id, orderId: order.order_id, version: added.version, total: added.total_cents };
}

const cashPay = (amount: number, tip = 0, received = amount + tip): PaymentInput => ({
  method: "cash",
  amountCents: amount,
  tipCents: tip,
  receivedCents: received,
  reference: null,
});
const cardPay = (amount: number, tip = 0, reference: string | null = null): PaymentInput => ({
  method: "card",
  amountCents: amount,
  tipCents: tip,
  receivedCents: null,
  reference,
});

beforeAll(async () => {
  a = await createOrgWithOwner("Cobro A");
  orgIds.push(a.orgId);
  userIds.push(a.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(cashier.userId, waiter.userId);
  cat = await seedKitchenCatalog(a.orgId);
});

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

afterEach(() => {
  vi.restoreAllMocks();
  revalidate.mockClear();
  sess.session = null;
  sess.device = null;
});

describe("cobro por acciones de servidor", () => {
  it("un cajero cobra en dos partes, lee la venta con getSale (folio, pagos, ajustes) y la encuentra por folio", async () => {
    const s = await setup(); // 2 x 3500 = 7000
    expect(s.total).toBe(7000);
    asCashier(s.branch);

    const pay = await payOrderAction({
      orderId: s.orderId,
      expectedVersion: s.version,
      requestId: crypto.randomUUID(),
      payments: [
        { method: "cash", amountCents: 3500, tipCents: 200, receivedCents: 5000, reference: null },
        { method: "card", amountCents: 3500, tipCents: 0, receivedCents: null, reference: "  A-77  " },
      ],
    });
    const paid = data(pay);
    expect(paid).toMatchObject({ order_id: s.orderId, folio: 1, total_cents: 7000, tip_cents: 200, change_cents: 1300 });

    const sale = data(await getSaleAction(s.orderId));
    expect(sale).toMatchObject({ folio: 1, status: "closed", total_cents: 7000, tip_cents: 200, refunded_cents: 0 });
    expect(
      sale.payments.map((p) => [p.position, p.method, p.amount_cents, p.tip_cents, p.received_cents, p.change_cents, p.reference]),
    ).toEqual([
      [1, "cash", 3500, 200, 5000, 1300, null],
      [2, "card", 3500, 0, null, 0, "A-77"],
    ]);
    expect(sale.adjustments).toEqual([]);
    expect(sale.lines).toHaveLength(1);

    const found = data(await findSaleByFolioAction(1));
    expect(found).toMatchObject({ id: s.orderId, folio: 1, total_cents: 7000, tip_cents: 200, refunded_cents: 0, table_name: null });
    expect(data(await findSaleByFolioAction(999))).toBeNull();
    const list = data(await listShiftSalesAction(s.shiftId));
    expect(list.map((r) => r.id)).toEqual([s.orderId]);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it("repetir payOrder con el mismo requestId devuelve el mismo folio; con otro cuerpo, conflict", async () => {
    const s = await setup();
    const requestId = crypto.randomUUID();
    const first = data(await payOrder(s.ctx, s.orderId, s.version, [cashPay(7000)], requestId));
    const again = data(await payOrder(s.ctx, s.orderId, s.version, [cashPay(7000)], requestId));
    expect(again).toEqual(first);
    expect(await payOrder(s.ctx, s.orderId, s.version, [cardPay(7000)], requestId)).toEqual({ ok: false, error: "conflict" });
    const pays = await db().from("payments").select("id", { count: "exact", head: true }).eq("order_id", s.orderId);
    expect(pays.count).toBe(1);
  });

  it("mesero: forbidden al cobrar y al leer ventas", async () => {
    const s = await setup();
    sess.session = waiter.client;
    sess.device = { orgId: a.orgId, branchId: s.branch };
    const bad = { ok: false, error: "forbidden" };
    expect(
      await payOrderAction({ orderId: s.orderId, expectedVersion: s.version, requestId: crypto.randomUUID(), payments: [cashPay(7000)] }),
    ).toEqual(bad);
    expect(await getSaleAction(s.orderId)).toEqual(bad);
    expect(await listShiftSalesAction(s.shiftId)).toEqual(bad);
    expect(await findSaleByFolioAction(1)).toEqual(bad);
    expect(await getShiftSummaryAction(s.shiftId)).toEqual(bad);
    // La base también lo niega si el servicio se llama directo.
    expect(await payOrder(ctxFor(waiter.client, s.branch), s.orderId, s.version, [cashPay(7000)], crypto.randomUUID())).toEqual(bad);
    const row = await db().from("orders").select("status").eq("id", s.orderId).single();
    expect(row.data?.status).toBe("open");
  });

  it("sin caja vinculada: no_device (y con la de otro negocio)", async () => {
    const s = await setup();
    sess.session = cashier.client;
    sess.device = null;
    const input = { orderId: s.orderId, expectedVersion: s.version, requestId: crypto.randomUUID(), payments: [cashPay(7000)] };
    const noDevice = { ok: false, error: "no_device" };
    expect(await payOrderAction(input)).toEqual(noDevice);
    expect(await getSaleAction(s.orderId)).toEqual(noDevice);
    expect(
      await applyDiscountAction({ orderId: s.orderId, expectedVersion: s.version, kind: "amount", value: 100, reason: "x" }),
    ).toEqual(noDevice);
    sess.device = { orgId: crypto.randomUUID(), branchId: s.branch };
    expect(await payOrderAction(input)).toEqual(noDevice);
  });

  it("la sucursal sale de la caja: una cuenta de otra sucursal es not_found", async () => {
    const s = await setup();
    const other = await setup();
    asCashier(other.branch);
    expect(
      await payOrderAction({ orderId: s.orderId, expectedVersion: s.version, requestId: crypto.randomUUID(), payments: [cashPay(7000)] }),
    ).toEqual({ ok: false, error: "not_found" });
    expect(await getSaleAction(s.orderId)).toEqual({ ok: false, error: "not_found" });
  });

  it("getSale de una cuenta abierta es not_found", async () => {
    const s = await setup();
    expect(await getSale(s.ctx, s.orderId)).toEqual({ ok: false, error: "not_found" });
  });

  it("entrada mal formada (UUID, enteros, arreglo de 21) es invalid sin llegar a la base", async () => {
    asCashier(a.branchId);
    const rpc = vi.spyOn(cashier.client, "rpc");
    const from = vi.spyOn(cashier.client, "from");
    const getUser = vi.spyOn(cashier.client.auth, "getUser");
    const id = crypto.randomUUID();
    const good = { orderId: id, expectedVersion: 1, requestId: id, payments: [cashPay(100)] };
    const big = "x".repeat(201);
    const discount = { orderId: id, expectedVersion: 1, kind: "percent", value: 1000, reason: "r", authorizationId: null };
    const refund = { orderId: id, amountCents: 100, tipCents: 0, method: "cash", reason: "r", requestId: id, authorizationId: null };
    const calls: Promise<unknown>[] = [
      payOrderAction("no es objeto"),
      payOrderAction({ ...good, orderId: "no-uuid" }),
      payOrderAction({ ...good, requestId: "no-uuid" }),
      payOrderAction({ ...good, expectedVersion: 0 }),
      payOrderAction({ ...good, expectedVersion: 1.5 }),
      payOrderAction({ ...good, expectedVersion: 2 ** 31 }),
      payOrderAction({ ...good, payments: "x" }),
      payOrderAction({ ...good, payments: Array.from({ length: 21 }, () => cardPay(1)) }),
      payOrderAction({ ...good, payments: [{ ...cashPay(100), method: "bitcoin" }] }),
      payOrderAction({ ...good, payments: [{ ...cashPay(100), amountCents: 1.5 }] }),
      payOrderAction({ ...good, payments: [{ ...cashPay(100), amountCents: -1 }] }),
      payOrderAction({ ...good, payments: [{ ...cashPay(100), amountCents: 2 ** 31 }] }),
      payOrderAction({ ...good, payments: [{ ...cashPay(100), tipCents: "5" }] }),
      payOrderAction({ ...good, payments: [cashPay(0, 0, 0)] }),
      payOrderAction({ ...good, payments: [cashPay(100, 0, 99)] }),
      payOrderAction({ ...good, payments: [{ ...cashPay(100), receivedCents: null }] }),
      payOrderAction({ ...good, payments: [{ ...cashPay(100), reference: "x" }] }),
      payOrderAction({ ...good, payments: [{ ...cardPay(100), receivedCents: 100 }] }),
      payOrderAction({ ...good, payments: [cardPay(100, 0, "x".repeat(61))] }),
      payOrderAction({ ...good, payments: [cardPay(100, 0, "a\nb")] }),
      payOrderAction({ ...good, payments: [{ ...cardPay(100), reference: 5 }] }),
      payOrderAction({ ...good, payments: [null] }),
      applyDiscountAction({ ...discount, orderId: "no-uuid" }),
      applyDiscountAction({ ...discount, kind: "x" }),
      applyDiscountAction({ ...discount, value: 0 }),
      applyDiscountAction({ ...discount, value: 10001 }),
      applyDiscountAction({ ...discount, value: 1.5 }),
      applyDiscountAction({ ...discount, kind: "amount", value: 0 }),
      applyDiscountAction({ ...discount, kind: "amount", value: 2 ** 31 }),
      applyDiscountAction({ ...discount, reason: "   " }),
      applyDiscountAction({ ...discount, reason: big }),
      applyDiscountAction({ ...discount, authorizationId: "no-uuid" }),
      applyDiscountAction({ ...discount, expectedVersion: 0 }),
      removeDiscountAction({ orderId: "no-uuid", expectedVersion: 1 }),
      removeDiscountAction({ orderId: id, expectedVersion: 2 ** 31 }),
      removePromotionAction({ orderId: id, expectedVersion: 1, promotionId: "no-uuid", reason: "r" }),
      removePromotionAction({ orderId: id, expectedVersion: 1, promotionId: id, reason: "" }),
      removePromotionAction({ orderId: id, expectedVersion: 1, promotionId: id, reason: "r", authorizationId: 5 }),
      setOrderCustomerAction({ orderId: id, expectedVersion: 1, customerName: "x".repeat(121) }),
      setOrderCustomerAction({ orderId: id, expectedVersion: 1, customerName: 7 }),
      setOrderCustomerAction({ orderId: "no-uuid", expectedVersion: 1, customerName: null }),
      refundOrderAction("x"),
      refundOrderAction({ ...refund, orderId: "no-uuid" }),
      refundOrderAction({ ...refund, amountCents: 0, tipCents: 0 }),
      refundOrderAction({ ...refund, amountCents: -1 }),
      refundOrderAction({ ...refund, amountCents: 1.5 }),
      refundOrderAction({ ...refund, tipCents: 2 ** 31 }),
      refundOrderAction({ ...refund, method: "x" }),
      refundOrderAction({ ...refund, reason: "" }),
      refundOrderAction({ ...refund, reason: big }),
      refundOrderAction({ ...refund, requestId: "no-uuid" }),
      refundOrderAction({ ...refund, authorizationId: "no-uuid" }),
      getSaleAction("no-uuid"),
      getSaleAction(undefined),
      listShiftSalesAction("no-uuid"),
      findSaleByFolioAction(0),
      findSaleByFolioAction(1.5),
      findSaleByFolioAction("1"),
      findSaleByFolioAction(2 ** 31),
      getShiftSummaryAction("no-uuid"),
    ];
    for (const r of await Promise.all(calls)) expect(r).toEqual({ ok: false, error: "invalid" });
    expect(rpc).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(getUser).not.toHaveBeenCalled();
    expect(revalidate).not.toHaveBeenCalled();
  });
});

describe("servicio: descuentos, cliente, reembolsos y resumen", () => {
  it("getOrder trae ajustes e importes nuevos; el descuento se aplica y se quita", async () => {
    const s = await setup(); // 7000
    const before = data(await getOrder(s.ctx, s.orderId));
    expect(before).toMatchObject({ gross_cents: 7000, discount_cents: 0, adjustments: [] });
    expect(before.lines[0]).toMatchObject({ discount_cents: 0 });

    // El cajero no tiene discount.apply: sin comprobante, forbidden; con el del gerente (importe 700 de esta versión), sí.
    expect(await applyDiscount(s.ctx, s.orderId, s.version, "percent", 1000, "Cortesía", null)).toEqual({ ok: false, error: "forbidden" });
    const auth = await receipt(a, "discount.apply", s.orderId, s.version, "Cortesía", 700, cashier.membershipId);
    const d = data(await applyDiscount(s.ctx, s.orderId, s.version, "percent", 1000, "Cortesía", auth));
    expect(d).toMatchObject({ discount_cents: 700, total_cents: 6300, version: s.version + 1 });
    const after = data(await getOrder(s.ctx, s.orderId));
    expect(after).toMatchObject({ gross_cents: 7000, discount_cents: 700, total_cents: 6300 });
    expect(after.lines[0].discount_cents).toBe(700);
    expect(after.adjustments).toHaveLength(1);
    expect(after.adjustments[0]).toMatchObject({
      kind: "discount",
      name: null,
      amount_cents: 700,
      percent_bps: 1000,
      value_cents: null,
      reason: "Cortesía",
      promotion_id: null,
    });

    const removed = data(await removeDiscount(s.ctx, s.orderId, d.version));
    expect(removed.version).toBe(d.version + 1);
    expect(removed).toMatchObject({ discount_cents: 0, total_cents: 7000 });
    expect(data(await getOrder(s.ctx, s.orderId)).adjustments.filter((x) => x.kind === "discount")).toEqual([]);
  });

  it("setOrderCustomer y su acción", async () => {
    const s = await setup();
    const r = data(await setOrderCustomer(s.ctx, s.orderId, s.version, "Ana"));
    expect(r).toMatchObject({ customer_name: "Ana", version: s.version + 1 });
    asCashier(s.branch);
    const r2 = data(await setOrderCustomerAction({ orderId: s.orderId, expectedVersion: r.version, customerName: "   " }));
    expect(r2.customer_name).toBeNull();
    expect(await setOrderCustomerAction({ orderId: s.orderId, expectedVersion: 1, customerName: "Luis" })).toEqual({
      ok: false,
      error: "stale",
    });
  });

  it("reembolso: parcial, repetido con el mismo requestId, excedido y con otro cuerpo", async () => {
    const s = await setup();
    data(await payOrder(s.ctx, s.orderId, s.version, [cashPay(7000, 300)], crypto.randomUUID()));
    const requestId = crypto.randomUUID();
    const input = { amountCents: 1000, tipCents: 0, method: "cash" as const, reason: "Producto frío", requestId, authorizationId: null };
    // El cajero no tiene sale.refund: sin comprobante, forbidden. Lo hace el dueño (todos los permisos).
    expect(await refundOrder(s.ctx, s.orderId, input)).toEqual({ ok: false, error: "forbidden" });
    const owner = ctxFor(a.client, s.branch);
    const first = data(await refundOrder(owner, s.orderId, input));
    expect(first).toMatchObject({ order_id: s.orderId, refunded_cents: 1000, refunded_tip_cents: 0, remaining_cents: 6000 });
    expect(data(await refundOrder(owner, s.orderId, input))).toEqual(first);
    expect(await refundOrder(owner, s.orderId, { ...input, amountCents: 1500 })).toEqual({ ok: false, error: "conflict" });
    const over = await refundOrder(owner, s.orderId, { ...input, requestId: crypto.randomUUID(), amountCents: 7000 });
    expect(over.ok).toBe(false);
    sess.session = a.client;
    sess.device = { orgId: a.orgId, branchId: s.branch };
    const viaAction = await refundOrderAction({
      orderId: s.orderId,
      amountCents: 500,
      tipCents: 0,
      method: "cash",
      reason: "Otro",
      requestId: crypto.randomUUID(),
    });
    expect(data(viaAction)).toMatchObject({ refunded_cents: 1500, remaining_cents: 5500 });

    const sale = data(await getSale(s.ctx, s.orderId));
    expect(sale.refunds.map((r) => [r.position, r.amount_cents, r.reason])).toEqual([
      [1, 1000, "Producto frío"],
      [2, 500, "Otro"],
    ]);
    expect(sale.refunded_cents).toBe(1500);
    expect(sale.refunded_tip_cents).toBe(0);
    expect(data(await findSaleByFolio(s.ctx, sale.folio))).toMatchObject({ id: s.orderId, refunded_cents: 1500 });
  });

  it("getShiftSummary: ventas, propinas y esperado por forma de pago; el corte lo confirma", async () => {
    const s = await setup();
    data(await payOrder(s.ctx, s.orderId, s.version, [cashPay(3000, 100), cardPay(4000, 200)], crypto.randomUUID()));
    const sum = data(await getShiftSummary(s.ctx, s.shiftId));
    expect(sum).toMatchObject({
      shift_id: s.shiftId,
      status: "open",
      opening_cash_cents: 10000,
      sales_count: 1,
      refunds_count: 0,
      tips_cents: 300,
    });
    expect(sum.methods.cash).toEqual({ sales_cents: 3000, tips_cents: 100, refunds_cents: 0, expected_cents: 13100 });
    expect(sum.methods.card).toEqual({ sales_cents: 4000, tips_cents: 200, refunds_cents: 0, expected_cents: 4200 });
    expect(sum.methods.transfer).toEqual({ sales_cents: 0, tips_cents: 0, refunds_cents: 0, expected_cents: 0 });

    asCashier(s.branch);
    expect(data(await getShiftSummaryAction(s.shiftId)).sales_count).toBe(1);
    expect(await getShiftSummary(s.ctx, crypto.randomUUID())).toEqual({ ok: false, error: "not_found" });

    const closed = data(await closeShift(s.ctx, s.shiftId, { cashCents: 13100, cardCents: 4200, transferCents: 0 }, null, []));
    expect(closed).toMatchObject({
      expected_cash_cents: 13100,
      difference_cents: 0,
      expected_card_cents: 4200,
      difference_card_cents: 0,
      tips_cents: 300,
    });
  });
});

describe("lectura de la cuenta para la pantalla de cobro", () => {
  it("getOrderAction la lee con order.manage o con solo payment.take, y no sin ninguno", async () => {
    const s = await setup();
    const rp = () => adminClient().from("role_permissions");
    const { data: before } = await rp().select("org_id, role, permission_key").eq("org_id", a.orgId).eq("role", "waiter");
    const set = async (keys: string[]) => {
      await rp().delete().eq("org_id", a.orgId).eq("role", "waiter");
      if (keys.length) {
        const { error } = await rp().insert(keys.map((k) => ({ org_id: a.orgId, role: "waiter", permission_key: k })));
        if (error) throw new Error(error.message);
      }
    };
    sess.session = waiter.client;
    sess.device = { orgId: a.orgId, branchId: s.branch };
    try {
      await set(["order.manage"]);
      expect((await getOrderAction(s.orderId)).ok).toBe(true);
      await set(["payment.take"]);
      expect((await getOrderAction(s.orderId)).ok).toBe(true);
      await set([]);
      expect(await getOrderAction(s.orderId)).toEqual({ ok: false, error: "forbidden" });
    } finally {
      await rp().delete().eq("org_id", a.orgId).eq("role", "waiter");
      if (before?.length) await rp().insert(before);
    }
  });
});

describe("listShiftSales: paginación", () => {
  it("lee todas las páginas con orden único (folio, id) y filtra por negocio, sucursal y turno", async () => {
    const N = 2503;
    const sales = Array.from({ length: N }, (_, i) => ({
      id: `id-${i}`,
      folio: i + 1,
      kind: "takeout",
      table_id: null,
      takeout_number: i + 1,
      customer_name: null,
      total_cents: 100,
      tip_cents: 0,
      closed_at: "2026-11-13T10:00:00Z",
    }));
    const calls: { table: string; eq: [string, unknown][]; order: string[] }[] = [];
    const fake = {
      from(table: string) {
        const call = { table, eq: [] as [string, unknown][], order: [] as string[] };
        calls.push(call);
        const q = {
          select: () => q,
          eq: (k: string, v: unknown) => (call.eq.push([k, v]), q),
          in: () => q,
          order: (k: string) => (call.order.push(k), q),
          range: async (from: number, to: number) => ({
            data: table === "orders" ? sales.slice(from, to + 1) : [],
            error: null,
          }),
        };
        return q;
      },
    };
    const ctx = { db: fake as unknown as SupabaseClient, orgId: "org-1", branchId: "br-1" };
    const r = await listShiftSales(ctx, "shift-1");
    const rows = data(r);
    expect(rows).toHaveLength(N);
    expect(rows.map((x) => x.folio)).toEqual(Array.from({ length: N }, (_, i) => i + 1));
    expect(new Set(rows.map((x) => x.id)).size).toBe(N);
    const orders = calls.filter((c) => c.table === "orders");
    expect(orders).toHaveLength(3); // 1000 + 1000 + 503
    for (const c of orders) {
      expect(c.order).toEqual(["folio", "id"]);
      expect(c.eq).toEqual(
        expect.arrayContaining([
          ["org_id", "org-1"],
          ["branch_id", "br-1"],
          ["shift_id", "shift-1"],
          ["status", "closed"],
        ]),
      );
    }
  });
});

describe("presentes del corte desde las checadas (Bloque 4, Tarea 11)", () => {
  const pin = () => String(1000 + Math.floor(Math.random() * 9000));

  it("getTipContextAction de un cajero trae clocked con Ana tras checar", async () => {
    const s = await setup();
    const br = { orgId: a.orgId, branchId: s.branch };
    asCashier(s.branch);
    // Sin personas enlazadas: la sucursal no usa el reloj y se conserva el comportamiento de 3B.
    const before = data(await getTipContextAction(s.shiftId));
    expect(before.clocked).toEqual({ uses_clock: false, membership_ids: [] });
    expect(before.config.mode).toBe("business");

    const anaPin = pin();
    await seedStaff(br, { name: "Ana", pin: anaPin, membershipId: cashier.membershipId });
    const noOne = data(await getTipContextAction(s.shiftId));
    expect(noOne.clocked).toEqual({ uses_clock: true, membership_ids: [] });

    const res = await punch(br, anaPin);
    expect(res.error).toBeNull();
    const after = data(await getTipContextAction(s.shiftId));
    expect(after.clocked).toEqual({ uses_clock: true, membership_ids: [cashier.membershipId] });
    expect(after.members.some((m) => m.membership_id === cashier.membershipId)).toBe(true);
    expect(data(await getClockedMembers(s.ctx, s.shiftId)).membership_ids).toEqual([cashier.membershipId]);
  });

  it("una persona sin cuenta que checa no entra a la lista de membresías", async () => {
    const s = await setup();
    const br = { orgId: a.orgId, branchId: s.branch };
    const p = pin();
    await seedStaff(br, { name: "Sin cuenta", pin: p });
    await punch(br, p);
    asCashier(s.branch);
    // Hay personas, pero ninguna enlazada a una cuenta: no usa el reloj para el reparto.
    expect(data(await getTipContextAction(s.shiftId)).clocked).toEqual({ uses_clock: false, membership_ids: [] });
  });

  it("mesero: forbidden; turno de otra sucursal o id mal formado: not_found e invalid", async () => {
    const s = await setup();
    const other = await setup();
    asCashier(s.branch);
    expect(await getTipContextAction("no-es-uuid")).toEqual({ ok: false, error: "invalid" });
    expect(await getClockedMembers(s.ctx, other.shiftId)).toEqual({ ok: false, error: "not_found" });
    expect(await getClockedMembers(ctxFor(waiter.client, s.branch), s.shiftId)).toEqual({ ok: false, error: "forbidden" });
    sess.session = waiter.client;
    sess.device = { orgId: a.orgId, branchId: s.branch };
    expect(await getTipContextAction(s.shiftId)).toEqual({ ok: false, error: "forbidden" });
  });

  it("si solo falla la lectura del reloj, la acción devuelve clocked nulo y el resto intacto", async () => {
    const s = await setup();
    asCashier(s.branch);
    // Un turno que no es de esta sucursal hace fallar solo `shift_clocked_members`.
    const r = data(await getTipContextAction(crypto.randomUUID()));
    expect(r.clocked).toBeNull();
    expect(r.config.mode).toBe("business");
  });
});
