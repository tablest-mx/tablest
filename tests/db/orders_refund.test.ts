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
import { addOk, freshOrder, ins, one, payCash, receipt } from "./helpers/orders";

/**
 * Bloque 3B, Tarea 6 (migración 0028): reembolsos por monto de ventas cobradas
 * (`refund_order`, tabla `refunds`).
 *
 * Es dinero que SALE de la caja: cada reembolso que sale bien se compara con la fila que
 * quedó (turno en el que sale, importes, impuesto, autor y autorizador) y con la venta,
 * que no cambia. Cada rechazo comprueba además que no quedó ninguna fila y que el
 * comprobante de gerente, si lo había, sigue sin gastar.
 */

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember; // payment.take, sin sale.refund
let cashier2: OrgMember;
let manager: OrgMember; // payment.take y sale.refund
let waiter: OrgMember; // sin payment.take
let p21150: string; // IVA 16 %
let p100: string; // IVA 16 %: venta chica para el redondeo
let pg: Client;
const orgIds: string[] = [];
const userIds: string[] = [];

const db = () => adminClient();
const REASON = "Cliente inconforme";

type Sale = { orderId: string; version: number; branch: string; shift: string };

interface Refunded {
  refund_id: string;
  order_id: string;
  refunded_cents: number;
  refunded_tip_cents: number;
  remaining_cents: number;
}

interface RefundRow {
  id: string;
  org_id: string;
  branch_id: string;
  shift_id: string;
  order_id: string;
  position: number;
  method: string;
  amount_cents: number;
  tip_cents: number;
  tax_cents: number;
  reason: string;
  request_id: string;
  created_by: string;
  authorized_by: string | null;
}

interface Opts {
  method?: string;
  reason?: string | null;
  requestId?: string | null;
  authorization?: string | null;
  over?: Record<string, unknown>;
}

const refundRaw = (client: SupabaseClient, s: Sale, amount: number | null, tip: number | null, opts: Opts = {}) =>
  client.rpc("refund_order", {
    p_org: a.orgId,
    p_branch: s.branch,
    p_order: s.orderId,
    p_amount_cents: amount,
    p_tip_cents: tip,
    p_method: opts.method ?? "cash",
    p_reason: opts.reason === undefined ? REASON : opts.reason,
    p_request_id: opts.requestId === undefined ? randomUUID() : opts.requestId,
    p_authorization: opts.authorization ?? null,
    ...opts.over,
  });

async function refundOk(client: SupabaseClient, s: Sale, amount: number, tip: number, opts: Opts = {}): Promise<Refunded> {
  const res = await refundRaw(client, s, amount, tip, opts);
  if (res.error) throw new Error(`refund_order: ${res.error.message}`);
  return res.data as Refunded;
}

async function refundsOf(orderId: string): Promise<RefundRow[]> {
  const res = await db().from("refunds").select("*").eq("order_id", orderId).order("position");
  if (res.error) throw new Error(`reembolsos: ${res.error.message}`);
  return res.data as RefundRow[];
}

const orderRow = (id: string) =>
  one(db().from("orders").select("*").eq("id", id).single<Record<string, unknown>>(), "cuenta");

const receiptUsed = async (id: string) =>
  (await one(db().from("pin_authorizations").select("used_at").eq("id", id).single<{ used_at: string | null }>(), "comprobante"))
    .used_at !== null;

const shiftRow = (id: string) =>
  one(db().from("shifts").select("*").eq("id", id).single<Record<string, unknown>>(), "turno");

/** Venta cobrada en una sucursal nueva: una línea del producto y cobro en efectivo exacto. */
async function sale(product: string = p21150, qty = 1): Promise<Sale> {
  const o = await freshOrder(a);
  await addOk(a.orgId, a.client, o, product, qty, []);
  await payCash(a, o);
  return o;
}

/** Venta de 21150 cobrada con terminal, con propina de 2000. */
async function saleWithTip(tip = 2000, method = "card"): Promise<Sale> {
  const o = await freshOrder(a);
  await addOk(a.orgId, a.client, o, p21150, 1, []);
  const res = await a.client.rpc("pay_order", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_payments: [{ method, amount_cents: 21150, tip_cents: tip, received_cents: null, reference: null }],
    p_request_id: randomUUID(),
  });
  if (res.error) throw new Error(`pay_order: ${res.error.message}`);
  o.version = (res.data as { version: number }).version;
  return o;
}

async function closeShift(shiftId: string) {
  const res = await a.client.rpc("close_shift", { p_org: a.orgId, p_shift: shiftId, p_counted_cash_cents: 0, p_note: null });
  if (res.error) throw new Error(`close_shift: ${res.error.message}`);
}

async function openShift(branch: string): Promise<string> {
  const res = await a.client.rpc("open_shift", { p_org: a.orgId, p_branch: branch, p_opening_cash_cents: 10000 });
  if (res.error) throw new Error(`open_shift: ${res.error.message}`);
  return (res.data as { shift_id: string }).shift_id;
}

/** Impuesto proporcional del plan: (importe × impuesto + total / 2) / total, en enteros. */
const proportional = (amount: number, tax: number, total: number) =>
  Number((BigInt(amount) * BigInt(tax) + BigInt(Math.trunc(total / 2))) / BigInt(total));

async function product(name: string, cents: number): Promise<string> {
  const category = await ins("categories", { org_id: a.orgId, name: "Reembolsos", sort_order: 1 }, "categoría");
  const tax = (
    await one(db().from("taxes").select("id").eq("org_id", a.orgId).eq("name", "IVA 16 %").single<{ id: string }>(), "IVA")
  ).id;
  return ins("products", { org_id: a.orgId, category_id: category, tax_id: tax, name, base_price_cents: cents, active: true }, name);
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Reembolso A ${run}`);
  b = await createOrgWithOwner(`Reembolso B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  cashier2 = await createOrgMember(a.orgId, "cashier");
  manager = await createOrgMember(a.orgId, "manager");
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(cashier.userId, cashier2.userId, manager.userId, waiter.userId);
  p21150 = await product("Paquete 21150", 21150);
  p100 = await product("Dulce 100", 100);
  pg = new Client({ connectionString: loadLocalEnv().dbUrl });
  await pg.connect();
}, 120_000);

afterAll(async () => {
  await pg?.end();
  await cleanup(orgIds, userIds);
});

// ---------------------------------------------------------------------------
// Permisos y comprobante de gerente
// ---------------------------------------------------------------------------

describe("refund_order: permisos y comprobante", () => {
  it("cajero sin sale.refund y sin comprobante: forbidden", async () => {
    const s = await sale();
    const res = await refundRaw(cashier.client, s, 5000, 0);
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
    expect(await refundsOf(s.orderId)).toEqual([]);
  });

  it("con comprobante del importe y motivo exactos se registra con autor y autorizador", async () => {
    const s = await saleWithTip(2000);
    const auth = await receipt(a, "sale.refund", s.orderId, s.version, REASON, 5000 + 500, cashier.membershipId);
    // El motivo con espacios alrededor es el mismo motivo.
    const out = await refundOk(cashier.client, s, 5000, 500, { authorization: auth, reason: `  ${REASON} ` });
    expect(out).toMatchObject({ order_id: s.orderId, refunded_cents: 5000, refunded_tip_cents: 500, remaining_cents: 16150 });
    const rows = await refundsOf(s.orderId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: out.refund_id,
      created_by: cashier.membershipId,
      authorized_by: a.membershipId,
      reason: REASON,
      amount_cents: 5000,
      tip_cents: 500,
    });
    expect(await receiptUsed(auth)).toBe(true);
    // Un comprobante gastado no sirve dos veces.
    const again = await refundRaw(cashier.client, s, 5000, 500, { authorization: auth });
    expect(again.error?.message).toBe("forbidden");
    expect(await refundsOf(s.orderId)).toHaveLength(1);
  });

  it("comprobante de otro importe o de otra venta: forbidden sin gastarlo", async () => {
    const s = await saleWithTip(2000);
    const other = await sale();
    const cases: [string, () => Promise<string>][] = [
      ["otro importe", () => receipt(a, "sale.refund", s.orderId, s.version, REASON, 9999, cashier.membershipId)],
      ["sin la propina en el importe", () => receipt(a, "sale.refund", s.orderId, s.version, REASON, 5000, cashier.membershipId)],
      ["sin importe", () => receipt(a, "sale.refund", s.orderId, s.version, REASON, null, cashier.membershipId)],
      ["otra venta", () => receipt(a, "sale.refund", other.orderId, other.version, REASON, 5500, cashier.membershipId)],
      ["otro motivo", () => receipt(a, "sale.refund", s.orderId, s.version, "Otro motivo", 5500, cashier.membershipId)],
      ["otra versión", () => receipt(a, "sale.refund", s.orderId, s.version - 1, REASON, 5500, cashier.membershipId)],
      ["sin versión", () => receipt(a, "sale.refund", s.orderId, null, REASON, 5500, cashier.membershipId)],
      ["otro permiso", () => receipt(a, "sale.cancel", s.orderId, s.version, REASON, 5500, cashier.membershipId)],
      ["pedido por otro cajero", () => receipt(a, "sale.refund", s.orderId, s.version, REASON, 5500, cashier2.membershipId)],
      [
        "firmado por el propio cajero",
        () =>
          ins(
            "pin_authorizations",
            {
              org_id: a.orgId,
              authorized_by: cashier.membershipId,
              requested_by: cashier.membershipId,
              permission_key: "sale.refund",
              subject_id: s.orderId,
              subject_version: s.version,
              subject_reason: REASON,
              subject_amount_cents: 5500,
              expires_at: new Date(Date.now() + 120_000).toISOString(),
            },
            "comprobante propio",
          ),
      ],
    ];
    for (const [what, make] of cases) {
      const auth = await make();
      const res = await refundRaw(cashier.client, s, 5000, 500, { authorization: auth });
      expect(res.error?.message, what).toBe("forbidden");
      expect(await receiptUsed(auth), what).toBe(false);
    }
    expect(await refundsOf(s.orderId)).toEqual([]);
    expect(await refundsOf(other.orderId)).toEqual([]);
  });

  it("un comprobante válido no se gasta si el reembolso se rechaza por otra causa", async () => {
    const s = await sale();
    const auth = await receipt(a, "sale.refund", s.orderId, s.version, REASON, 30000, cashier.membershipId);
    const res = await refundRaw(cashier.client, s, 30000, 0, { authorization: auth });
    expect(res.error?.message).toBe("conflict");
    expect(await receiptUsed(auth)).toBe(false);
  });

  it("mesero sin payment.take: forbidden aunque traiga comprobante", async () => {
    const s = await sale();
    const auth = await receipt(a, "sale.refund", s.orderId, s.version, REASON, 5000, waiter.membershipId);
    const res = await refundRaw(waiter.client, s, 5000, 0, { authorization: auth });
    expect(res.error?.message).toBe("forbidden");
    expect(await receiptUsed(auth)).toBe(false);
    expect(await refundsOf(s.orderId)).toEqual([]);
  });

  it("el gerente con sale.refund reembolsa sin comprobante y no queda autorizador", async () => {
    const s = await sale();
    const out = await refundOk(manager.client, s, 1000, 0);
    expect((await refundsOf(s.orderId))[0]).toMatchObject({
      id: out.refund_id,
      created_by: manager.membershipId,
      authorized_by: null,
    });
  });
});

// ---------------------------------------------------------------------------
// Importes
// ---------------------------------------------------------------------------

describe("refund_order: importes", () => {
  it("reembolso parcial de 5000 sobre 21150 deja remaining 16150 y la venta sigue closed y sin cambios", async () => {
    const s = await sale();
    const before = await orderRow(s.orderId);
    const out = await refundOk(a.client, s, 5000, 0);
    expect(Object.keys(out).sort()).toEqual(
      ["refund_id", "order_id", "refunded_cents", "refunded_tip_cents", "remaining_cents"].sort(),
    );
    expect(out).toMatchObject({ order_id: s.orderId, refunded_cents: 5000, refunded_tip_cents: 0, remaining_cents: 16150 });
    expect(await orderRow(s.orderId)).toEqual(before);
    expect(before.status).toBe("closed");
    const [row] = await refundsOf(s.orderId);
    expect(row).toMatchObject({
      org_id: a.orgId,
      branch_id: s.branch,
      shift_id: s.shift,
      order_id: s.orderId,
      position: 1,
      method: "cash",
      amount_cents: 5000,
      tip_cents: 0,
      created_by: a.membershipId,
      authorized_by: null,
    });
    // Un segundo parcial acumula.
    const second = await refundOk(a.client, s, 6150, 0, { method: "transfer" });
    expect(second).toMatchObject({ refunded_cents: 11150, remaining_cents: 10000 });
    expect((await refundsOf(s.orderId)).map((r) => [r.position, r.amount_cents])).toEqual([
      [1, 5000],
      [2, 6150],
    ]);
  });

  it("reembolso total devuelve importe y propina restantes", async () => {
    const s = await saleWithTip(2000);
    await refundOk(a.client, s, 1150, 500);
    const out = await refundOk(a.client, s, 20000, 1500);
    expect(out).toMatchObject({ refunded_cents: 21150, refunded_tip_cents: 2000, remaining_cents: 0 });
    // Ya no queda nada que devolver.
    expect((await refundRaw(a.client, s, 1, 0)).error?.message).toBe("conflict");
    expect((await refundRaw(a.client, s, 0, 1)).error?.message).toBe("conflict");
  });

  it("exceso de importe o de propina: conflict", async () => {
    const s = await saleWithTip(2000);
    for (const [what, amount, tip] of [
      ["importe de más", 21151, 0],
      ["propina de más", 0, 2001],
      ["los dos de más", 21151, 2001],
      ["importe exacto y propina de más", 21150, 2001],
    ] as const) {
      const res = await refundRaw(a.client, s, amount, tip);
      expect(res.error?.message, what).toBe("conflict");
      expect(res.error?.code).toBe("P0001");
    }
    expect(await refundsOf(s.orderId)).toEqual([]);
    // Acumulado de parciales que pasaría de lo cobrado.
    await refundOk(a.client, s, 20000, 1000);
    expect((await refundRaw(a.client, s, 1151, 0)).error?.message).toBe("conflict");
    expect((await refundRaw(a.client, s, 0, 1001)).error?.message).toBe("conflict");
    expect(await refundsOf(s.orderId)).toHaveLength(1);
    await refundOk(a.client, s, 1150, 1000);
  });

  it("negativos, ambos en 0, nulos, método desconocido o importe que no cabe: invalid y nada queda", async () => {
    const s = await saleWithTip(2000);
    const bad: [string, number | null, number | null, Opts][] = [
      ["importe negativo", -1, 100, {}],
      ["propina negativa", 100, -1, {}],
      ["ambos en 0", 0, 0, {}],
      ["importe nulo", null, 0, {}],
      ["propina nula", 100, null, {}],
      ["método desconocido", 100, 0, { method: "vales" }],
      ["método nulo", 100, 0, { over: { p_method: null } }],
      ["sin request_id", 100, 0, { requestId: null }],
      ["sin cuenta", 100, 0, { over: { p_order: null } }],
    ];
    for (const [what, amount, tip, opts] of bad) {
      const res = await refundRaw(a.client, s, amount, tip, opts);
      expect(res.error?.message, what).toBe("invalid");
    }
    // Un entero que no cabe ni llega a la función (lo rechaza la conversión de tipos).
    const huge = await refundRaw(a.client, s, 2 ** 31, 0);
    expect(huge.error).not.toBeNull();
    expect(await refundsOf(s.orderId)).toEqual([]);
  });

  it("motivo vacío o de 201 caracteres: invalid", async () => {
    const s = await sale();
    for (const [what, reason] of [
      ["vacío", ""],
      ["solo espacios", "   "],
      ["nulo", null],
      ["201 caracteres", "x".repeat(201)],
      ["solo tabuladores", "\t\t"],
      ["solo saltos de línea", "\r\n"],
      ["espacios y tabulador", "  \t  "],
      ["tabulador en medio", "Cliente\tinconforme"],
      ["salto de línea al final", `${REASON}\n`],
      ["campana", `${REASON}\u0007`],
      ["DEL", `${REASON}\u007f`],
    ] as const) {
      const res = await refundRaw(a.client, s, 100, 0, { reason });
      expect(res.error?.message, what).toBe("invalid");
    }
    expect(await refundsOf(s.orderId)).toEqual([]);
    // Escrito directamente con service_role, el check de la tabla lo rechaza (23514).
    const direct = await db()
      .from("refunds")
      .insert({
        org_id: a.orgId,
        branch_id: s.branch,
        shift_id: s.shift,
        order_id: s.orderId,
        position: 1,
        method: "cash",
        amount_cents: 100,
        tip_cents: 0,
        tax_cents: proportional(100, (await orderRow(s.orderId)).tax_cents as number, 21150),
        reason: "Con\ttabulador",
        request_id: randomUUID(),
        created_by: a.membershipId,
      });
    expect(direct.error?.code).toBe("23514");
    expect(await refundsOf(s.orderId)).toEqual([]);
    // 200 caracteres (recortados) sí entran.
    await refundOk(a.client, s, 100, 0, { reason: `  ${"y".repeat(200)}  ` });
    expect((await refundsOf(s.orderId))[0].reason).toBe("y".repeat(200));
  });

  it("se puede devolver en efectivo lo cobrado con terminal", async () => {
    const s = await saleWithTip(1000, "card");
    await refundOk(a.client, s, 21150, 1000, { method: "cash" });
    expect((await refundsOf(s.orderId))[0]).toMatchObject({ method: "cash", amount_cents: 21150, tip_cents: 1000 });
  });

  it("impuesto proporcional con mitades hacia arriba, y la suma del impuesto de los reembolsos de una venta reembolsada entera es exactamente su tax_cents", async () => {
    const s = await sale();
    const order = await orderRow(s.orderId);
    const total = order.total_cents as number;
    const tax = order.tax_cents as number;
    expect(total).toBe(21150);
    const parts = [5000, 333, 7, 10000];
    for (const amount of parts) await refundOk(a.client, s, amount, 0);
    const rest = total - parts.reduce((x, y) => x + y, 0);
    await refundOk(a.client, s, rest, 0);
    const rows = await refundsOf(s.orderId);
    // Acumulado: el impuesto de cada reembolso es el proporcional de lo reembolsado HASTA él
    // menos el de lo reembolsado antes (el primero es el proporcional suelto).
    let cumulative = 0;
    [...parts, rest].forEach((amount, i) => {
      const before = proportional(cumulative, tax, total);
      cumulative += amount;
      expect(rows[i].tax_cents, `parte ${amount}`).toBe(proportional(cumulative, tax, total) - before);
    });
    expect(rows[0].tax_cents).toBe(proportional(parts[0], tax, total));
    expect(rows.reduce((x, r) => x + r.tax_cents, 0)).toBe(tax);

    // Mitad exacta: 25 sobre una venta de 100 con impuesto 14 es 3.5 y sube a 4.
    const small = await sale(p100);
    const smallOrder = await orderRow(small.orderId);
    expect([smallOrder.total_cents, smallOrder.tax_cents]).toEqual([100, 14]);
    await refundOk(a.client, small, 25, 0);
    expect((await refundsOf(small.orderId))[0].tax_cents).toBe(4);
  });

  it("muchos reembolsos chicos redondeados hacia arriba nunca pasan el impuesto de la venta y la suma final es exacta", async () => {
    // Venta de 100 con impuesto 14: cada reembolso de 4 redondea 0.56 a 1. Sin tope, los
    // primeros 24 sumarían 24 de impuesto y el último quedaría negativo.
    const s = await sale(p100);
    for (let i = 0; i < 25; i++) await refundOk(a.client, s, 4, 0);
    const rows = await refundsOf(s.orderId);
    expect(rows).toHaveLength(25);
    let running = 0;
    for (const r of rows) {
      expect(r.tax_cents).toBeGreaterThanOrEqual(0);
      running += r.tax_cents;
      expect(running).toBeLessThanOrEqual(14);
    }
    expect(running).toBe(14);
  });

  it("el último centavo y el reembolso total no se atoran por el redondeo hacia abajo de los parciales", async () => {
    // Caso de la revisión: 21150 con IVA 2917; los parciales de 18 redondean 2.48 a 2.
    const s = await sale();
    expect((await orderRow(s.orderId)).tax_cents).toBe(2917);
    for (const amount of [18, 18, 21095, 18]) await refundOk(a.client, s, amount, 0);
    const last = await refundOk(a.client, s, 1, 0);
    expect(last).toMatchObject({ refunded_cents: 21150, remaining_cents: 0 });
    const rows = await refundsOf(s.orderId);
    expect(rows.map((r) => r.tax_cents)).toEqual([2, 3, 2909, 3, 0]);
    expect(rows.reduce((x, r) => x + r.tax_cents, 0)).toBe(2917);

    // El botón "reembolso total" pide lo que queda (21150 − 18 − 18 − 21095 = 19).
    const t = await sale();
    for (const amount of [18, 18, 21095]) await refundOk(a.client, t, amount, 0);
    expect(await refundOk(a.client, t, 19, 0)).toMatchObject({ remaining_cents: 0 });
    expect((await refundsOf(t.orderId)).reduce((x, r) => x + r.tax_cents, 0)).toBe(2917);

    // Más extremo: venta de 100 con IVA 14, 33 reembolsos de 3 ¢ y el último centavo.
    const small = await sale(p100);
    for (let i = 0; i < 33; i++) await refundOk(a.client, small, 3, 0);
    expect(await refundOk(a.client, small, 1, 0)).toMatchObject({ remaining_cents: 0 });
    const smallRows = await refundsOf(small.orderId);
    for (const r of smallRows) {
      expect(r.tax_cents).toBeGreaterThanOrEqual(0);
      expect(r.tax_cents).toBeLessThanOrEqual(r.amount_cents);
    }
    expect(smallRows.reduce((x, r) => x + r.tax_cents, 0)).toBe(14);
  });

  it("barrido: en muchas ventas y parciales al azar el impuesto nunca es negativo ni pasa del importe y suma exacto", async () => {
    // Generador con semilla fija (mulberry32): el barrido es reproducible.
    let seed = 0x3b06;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    let tax_ = 0;
    const taxOf = (total: number, prior: number, priorTax: number, amount: number) =>
      pg
        .query<{ t: number | null }>("select public._refund_tax($1, $2, $3, $4, $5) as t", [total, tax_, prior, priorTax, amount])
        .then((r) => r.rows[0].t);
    for (let sale_ = 0; sale_ < 400; sale_++) {
      const total = sale_ % 4 === 0 ? int(1, 60) : int(1, 2_000_000);
      // IVA incluido de tasas reales y, a veces, cualquier impuesto entre 0 y el total.
      const kind = sale_ % 5;
      tax_ =
        kind === 0
          ? 0
          : kind === 1
            ? total
            : kind === 2
              ? int(0, total)
              : Math.round((total * (kind === 3 ? 16 : 8)) / (kind === 3 ? 116 : 108));
      let prior = 0;
      let priorTax = 0;
      let steps = 0;
      while (prior < total) {
        const left = total - prior;
        // Muchos parciales chicos, algunos grandes, a veces todo lo que queda y a veces casi
        // todo (así el último reembolso es de 1 a 3 ¢, donde se nota el residuo del redondeo).
        const r = rand();
        const amount =
          r < 0.1
            ? left
            : r < 0.25
              ? Math.max(1, left - int(1, 3))
              : Math.min(left, r < 0.7 ? int(1, Math.min(left, 40)) : int(1, left));
        const t = await taxOf(total, prior, priorTax, amount);
        const what = `venta ${total}/${tax_}, previo ${prior}/${priorTax}, importe ${amount}`;
        expect(t, what).not.toBeNull();
        expect(t!, what).toBeGreaterThanOrEqual(0);
        expect(t!, what).toBeLessThanOrEqual(amount);
        prior += amount;
        priorTax += t!;
        if (++steps > 60) {
          // Lo que queda, de una vez (para acotar el barrido).
          const restTax = await taxOf(total, prior, priorTax, total - prior);
          if (total - prior > 0) {
            expect(restTax!, what).toBeGreaterThanOrEqual(0);
            expect(restTax!, what).toBeLessThanOrEqual(total - prior);
            priorTax += restTax!;
            prior = total;
          }
        }
      }
      expect(priorTax, `venta ${total}/${tax_}`).toBe(tax_);
      // Solo propina (importe 0): impuesto 0.
      expect(await taxOf(total, prior, priorTax, 0)).toBe(0);
    }

    // Y de punta a punta por `refund_order` en unas ventas reales.
    for (let round = 0; round < 3; round++) {
      const s = await sale();
      let left = 21150;
      while (left > 0) {
        const amount = Math.min(left, rand() < 0.5 ? int(1, 60) : int(1, left));
        await refundOk(a.client, s, amount, 0);
        left -= amount;
      }
      const rows = await refundsOf(s.orderId);
      for (const r of rows) expect(r.tax_cents).toBeLessThanOrEqual(r.amount_cents);
      expect(rows.reduce((x, r) => x + r.tax_cents, 0)).toBe(2917);
    }
  }, 120_000);

  it("venta de total 0 con propina: se reembolsa solo propina con impuesto 0", async () => {
    const o = await freshOrder(a);
    await addOk(a.orgId, a.client, o, p21150, 1, []);
    const disc = await a.client.rpc("apply_discount", {
      p_org: a.orgId,
      p_branch: o.branch,
      p_order: o.orderId,
      p_expected_version: o.version,
      p_kind: "percent",
      p_value: 10000,
      p_reason: "Cortesía de la casa",
    });
    expect(disc.error).toBeNull();
    o.version = (disc.data as { version: number }).version;
    const paid = await a.client.rpc("pay_order", {
      p_org: a.orgId,
      p_branch: o.branch,
      p_order: o.orderId,
      p_expected_version: o.version,
      p_payments: [{ method: "card", amount_cents: 0, tip_cents: 800, received_cents: null, reference: null }],
      p_request_id: randomUUID(),
    });
    expect(paid.error).toBeNull();
    o.version = (paid.data as { version: number }).version;
    expect((await refundRaw(a.client, o, 1, 0)).error?.message).toBe("conflict");
    const out = await refundOk(a.client, o, 0, 800);
    expect(out).toMatchObject({ refunded_cents: 0, refunded_tip_cents: 800, remaining_cents: 0 });
    expect((await refundsOf(o.orderId))[0]).toMatchObject({ amount_cents: 0, tip_cents: 800, tax_cents: 0 });
  });
});

// ---------------------------------------------------------------------------
// Idempotencia y concurrencia
// ---------------------------------------------------------------------------

describe("refund_order: idempotencia y reembolsos simultáneos", () => {
  it("mismo request_id: mismo refund_id y una sola fila", async () => {
    const s = await sale();
    const requestId = randomUUID();
    const first = await refundOk(a.client, s, 5000, 0, { requestId });
    // Reintento idéntico (también de otra persona y con el motivo con espacios): devuelve el
    // mismo reembolso, sin escribir. Con otro cuerpo es conflict (prueba aparte).
    expect((await refundRaw(a.client, s, 5000, 0, { requestId })).data).toEqual(first);
    expect((await refundRaw(manager.client, s, 5000, 0, { requestId, reason: ` ${REASON}  ` })).data).toEqual(first);
    expect((await refundRaw(manager.client, s, 9999, 0, { requestId })).error?.message).toBe("conflict");
    expect(await refundsOf(s.orderId)).toHaveLength(1);
    // Un reembolso posterior no cambia lo que devuelve la repetición del primero.
    await refundOk(a.client, s, 1000, 0);
    expect((await refundRaw(a.client, s, 5000, 0, { requestId })).data).toEqual(first);
    expect(await refundsOf(s.orderId)).toHaveLength(2);
    // Reintento sin permiso: nada.
    expect((await refundRaw(waiter.client, s, 5000, 0, { requestId })).error?.message).toBe("forbidden");
  });

  it("repetición con comprobante ya gastado devuelve el mismo reembolso sin pedir otro", async () => {
    const s = await sale();
    const requestId = randomUUID();
    const auth = await receipt(a, "sale.refund", s.orderId, s.version, REASON, 3000, cashier.membershipId);
    const first = await refundOk(cashier.client, s, 3000, 0, { requestId, authorization: auth });
    const again = await refundRaw(cashier.client, s, 3000, 0, { requestId, authorization: auth });
    expect(again.error).toBeNull();
    expect(again.data).toEqual(first);
    expect(await refundsOf(s.orderId)).toHaveLength(1);
  });

  it("mismo request_id con otro importe, propina, método o motivo: conflict sin escribir ni gastar comprobantes", async () => {
    const s = await saleWithTip(2000);
    const requestId = randomUUID();
    const first = await refundOk(a.client, s, 5000, 500, { requestId, method: "card" });
    const rows = await refundsOf(s.orderId);
    const variants: [string, number | null, number | null, Opts][] = [
      ["otro importe", 5001, 500, { method: "card" }],
      ["importe menor", 4999, 500, { method: "card" }],
      ["otra propina", 5000, 501, { method: "card" }],
      ["sin propina", 5000, 0, { method: "card" }],
      ["mismo total, otro reparto", 5500, 0, { method: "card" }],
      ["otro método (efectivo)", 5000, 500, { method: "cash" }],
      ["otro método (transferencia)", 5000, 500, { method: "transfer" }],
      ["otro motivo", 5000, 500, { method: "card", reason: "Otro motivo" }],
      ["motivo con otra mayúscula", 5000, 500, { method: "card", reason: REASON.toUpperCase() }],
    ];
    for (const [what, amount, tip, opts] of variants) {
      const res = await refundRaw(a.client, s, amount, tip, { ...opts, requestId });
      expect(res.error?.message, what).toBe("conflict");
      expect(res.error?.code, what).toBe("P0001");
    }
    // Un cajero con comprobante válido para el cuerpo nuevo: conflict y el comprobante intacto.
    const auth = await receipt(a, "sale.refund", s.orderId, s.version, REASON, 8000, cashier.membershipId);
    const res = await refundRaw(cashier.client, s, 8000, 0, { requestId, authorization: auth, method: "cash" });
    expect(res.error?.message).toBe("conflict");
    expect(await receiptUsed(auth)).toBe(false);
    // Nulos en la repetición: invalid (forma), no conflict ni éxito.
    expect((await refundRaw(a.client, s, null, 500, { requestId, method: "card" })).error?.message).toBe("invalid");
    expect((await refundRaw(a.client, s, 5000, null, { requestId, method: "card" })).error?.message).toBe("invalid");
    expect(await refundsOf(s.orderId)).toEqual(rows);

    // Con el turno cerrado: idéntico devuelve lo guardado; distinto, conflict.
    await closeShift(s.shift);
    expect((await refundRaw(a.client, s, 5000, 500, { requestId, method: "card" })).data).toEqual(first);
    expect((await refundRaw(a.client, s, 5000, 500, { requestId, method: "cash" })).error?.message).toBe("conflict");
    expect((await refundRaw(a.client, s, 4000, 500, { requestId, method: "card" })).error?.message).toBe("conflict");
    expect(await refundsOf(s.orderId)).toEqual(rows);
  });

  it("repetición idéntica con comprobante: no se canjea otro comprobante", async () => {
    const s = await sale();
    const requestId = randomUUID();
    const auth = await receipt(a, "sale.refund", s.orderId, s.version, REASON, 3000, cashier.membershipId);
    const first = await refundOk(cashier.client, s, 3000, 0, { requestId, authorization: auth });
    const fresh = await receipt(a, "sale.refund", s.orderId, s.version, REASON, 3000, cashier.membershipId);
    expect((await refundRaw(cashier.client, s, 3000, 0, { requestId, authorization: fresh })).data).toEqual(first);
    expect(await receiptUsed(fresh)).toBe(false);
    expect(await refundsOf(s.orderId)).toHaveLength(1);
  });

  it("doble clic: dos llamadas simultáneas con el mismo request_id dan el mismo reembolso y una sola fila", async () => {
    for (let round = 0; round < 5; round++) {
      const s = await sale();
      const requestId = randomUUID();
      const [x, y] = await Promise.all([
        refundRaw(a.client, s, 21150, 0, { requestId }),
        refundRaw(a.client, s, 21150, 0, { requestId }),
      ]);
      expect(x.error, `ronda ${round}`).toBeNull();
      expect(y.error, `ronda ${round}`).toBeNull();
      expect(x.data).toEqual(y.data);
      expect(await refundsOf(s.orderId)).toHaveLength(1);
    }
  });

  it("dos reembolsos simultáneos que juntos exceden: uno gana y el otro conflict", async () => {
    for (let round = 0; round < 5; round++) {
      const s = await sale();
      const [x, y] = await Promise.all([
        refundRaw(a.client, s, 15000, 0),
        refundRaw(manager.client, s, 15000, 0, { method: "card" }),
      ]);
      const ok = [x, y].filter((r) => r.error === null);
      const bad = [x, y].filter((r) => r.error !== null);
      expect(ok, `ronda ${round}`).toHaveLength(1);
      expect(bad.map((r) => r.error?.message), `ronda ${round}`).toEqual(["conflict"]);
      const rows = await refundsOf(s.orderId);
      expect(rows).toHaveLength(1);
      expect((ok[0].data as Refunded).remaining_cents).toBe(6150);
    }
  });

  it("el mismo request_id en otra venta: conflict, también si llegan a la vez", async () => {
    const s = await sale();
    const t = await sale();
    const requestId = randomUUID();
    await refundOk(a.client, s, 1000, 0, { requestId });
    expect((await refundRaw(a.client, t, 1000, 0, { requestId })).error?.message).toBe("conflict");
    expect(await refundsOf(t.orderId)).toEqual([]);

    for (let round = 0; round < 3; round++) {
      const u = await sale();
      const v = await sale();
      const shared = randomUUID();
      const [x, y] = await Promise.all([
        refundRaw(a.client, u, 1000, 0, { requestId: shared }),
        refundRaw(manager.client, v, 1000, 0, { requestId: shared }),
      ]);
      const ok = [x, y].filter((r) => r.error === null);
      expect(ok, `ronda ${round}`).toHaveLength(1);
      expect([x, y].filter((r) => r.error !== null).map((r) => r.error?.message)).toEqual(["conflict"]);
      expect((await refundsOf(u.orderId)).length + (await refundsOf(v.orderId)).length).toBe(1);
    }
  });
});

// ---------------------------------------------------------------------------
// Turnos
// ---------------------------------------------------------------------------

describe("refund_order: turno en el que sale el dinero", () => {
  it("sin turno abierto: no_open_shift", async () => {
    const s = await sale();
    await closeShift(s.shift);
    const res = await refundRaw(a.client, s, 1000, 0);
    expect(res.error?.message).toBe("no_open_shift");
    expect(res.error?.code).toBe("P0001");
    expect(await refundsOf(s.orderId)).toEqual([]);
  });

  it("venta de un turno ya cerrado: el reembolso queda en el turno abierto actual", async () => {
    const s = await sale();
    const requestId = randomUUID();
    const early = await refundOk(a.client, s, 1000, 0, { requestId });
    await closeShift(s.shift);
    const closedBefore = await shiftRow(s.shift);
    // La repetición del reembolso ya hecho se contesta aunque su turno esté cerrado.
    expect((await refundRaw(a.client, s, 1000, 0, { requestId })).data).toEqual(early);
    const current = await openShift(s.branch);
    const out = await refundOk(a.client, s, 2000, 0);
    const rows = await refundsOf(s.orderId);
    expect(rows.map((r) => r.shift_id)).toEqual([s.shift, current]);
    expect(rows[1].id).toBe(out.refund_id);
    expect(await shiftRow(s.shift)).toEqual(closedBefore);
    expect((await orderRow(s.orderId)).shift_id).toBe(s.shift);
  });

  it("carrera contra close_shift del mismo turno: sin interbloqueo; o el reembolso entra antes del cierre o ve el turno cerrado", async () => {
    let refunded = 0;
    let rejected = 0;
    for (let round = 0; round < 6; round++) {
      const s = await sale();
      const [r, c] = await Promise.all([
        refundRaw(a.client, s, 1000, 0),
        a.client.rpc("close_shift", { p_org: a.orgId, p_shift: s.shift, p_counted_cash_cents: 0, p_note: null }),
      ]);
      // El cierre siempre sale (no hay cuentas abiertas); nadie se interbloquea.
      expect(c.error, `ronda ${round}`).toBeNull();
      expect((await shiftRow(s.shift)).status).toBe("closed");
      const rows = await refundsOf(s.orderId);
      if (r.error === null) {
        refunded++;
        // Entró antes del cierre: quedó en el turno que se cerró.
        expect(rows.map((x) => [x.shift_id, x.amount_cents])).toEqual([[s.shift, 1000]]);
      } else {
        rejected++;
        expect(r.error.message, `ronda ${round}`).toBe("no_open_shift");
        expect(rows).toEqual([]);
      }
    }
    expect(refunded + rejected).toBe(6);
  });
});

// ---------------------------------------------------------------------------
// Estado de la cuenta, sucursal y negocio
// ---------------------------------------------------------------------------

describe("refund_order: cuenta, sucursal y negocio", () => {
  it("cuenta abierta o cancelada: conflict", async () => {
    const open = await freshOrder(a);
    await addOk(a.orgId, a.client, open, p21150, 1, []);
    expect((await refundRaw(a.client, open, 1000, 0)).error?.message).toBe("conflict");

    const cancelled = await freshOrder(a);
    const res = await a.client.rpc("cancel_order", {
      p_org: a.orgId,
      p_order: cancelled.orderId,
      p_expected_version: cancelled.version,
      p_reason: "Se fue el cliente",
    });
    expect(res.error).toBeNull();
    expect((await refundRaw(a.client, cancelled, 1000, 0)).error?.message).toBe("conflict");
    expect(await refundsOf(open.orderId)).toEqual([]);
    expect(await refundsOf(cancelled.orderId)).toEqual([]);
  });

  it("otra sucursal: not_found; otro negocio: forbidden", async () => {
    const s = await sale();
    const other = await sale(); // otra sucursal del mismo negocio, con turno abierto
    const res = await refundRaw(a.client, s, 1000, 0, { over: { p_branch: other.branch } });
    expect(res.error?.message).toBe("not_found");
    const missing = await refundRaw(a.client, s, 1000, 0, { over: { p_order: randomUUID() } });
    expect(missing.error?.message).toBe("not_found");
    // El dueño de B contra la venta de A (con el negocio de A o con el suyo).
    expect((await refundRaw(b.client, s, 1000, 0)).error?.message).toBe("forbidden");
    expect((await refundRaw(b.client, s, 1000, 0, { over: { p_org: b.orgId } })).error?.message).toBe("forbidden");
    // Una sucursal de B con el negocio de A.
    expect((await refundRaw(a.client, s, 1000, 0, { over: { p_branch: b.branchId } })).error?.message).toBe("forbidden");
    expect(await refundsOf(s.orderId)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Inmutabilidad y escritura directa
// ---------------------------------------------------------------------------

describe("refunds: inmutable y solo por la función", () => {
  it("refunds no se edita ni se borra, tampoco con service_role", async () => {
    const s = await sale();
    await refundOk(a.client, s, 1000, 0);
    const [row] = await refundsOf(s.orderId);
    for (const change of [
      { amount_cents: 2000 },
      { tip_cents: 1 },
      { tax_cents: 0 },
      { method: "card" },
      { reason: "Otro" },
      { shift_id: randomUUID() },
    ]) {
      const res = await db().from("refunds").update(change).eq("id", row.id);
      expect(res.error?.message, JSON.stringify(change)).toBe("conflict");
    }
    const del = await db().from("refunds").delete().eq("id", row.id);
    expect(del.error?.message).toBe("conflict");
    expect(await refundsOf(s.orderId)).toEqual([row]);
  });

  it("nadie escribe directamente en refunds (42501)", async () => {
    const s = await sale();
    await refundOk(a.client, s, 1000, 0);
    const [row] = await refundsOf(s.orderId);
    const probe = { ...row, id: randomUUID(), request_id: randomUUID(), position: 2 };
    for (const client of [a.client, cashier.client]) {
      expect((await client.from("refunds").insert(probe)).error?.code).toBe("42501");
      expect((await client.from("refunds").update({ amount_cents: 1 }).eq("id", row.id)).error?.code).toBe("42501");
      expect((await client.from("refunds").delete().eq("id", row.id)).error?.code).toBe("42501");
    }
    expect(await refundsOf(s.orderId)).toEqual([row]);
  });

  it("el disparador rechaza con service_role un reembolso que excede, sobre cuenta abierta, con turno cerrado o con impuesto mal calculado", async () => {
    const s = await sale();
    const base = {
      org_id: a.orgId,
      branch_id: s.branch,
      shift_id: s.shift,
      order_id: s.orderId,
      position: 1,
      method: "cash",
      amount_cents: 1000,
      tip_cents: 0,
      tax_cents: proportional(1000, (await orderRow(s.orderId)).tax_cents as number, 21150),
      reason: "Directo",
      created_by: a.membershipId,
    };
    const insert = (row: Record<string, unknown>) => db().from("refunds").insert({ ...row, request_id: randomUUID() });
    expect((await insert({ ...base, amount_cents: 21151, tax_cents: 0 })).error?.message, "excede").toBe("conflict");
    expect((await insert({ ...base, tax_cents: base.tax_cents + 1 })).error?.message, "impuesto").toBe("invalid");
    expect((await insert({ ...base, position: 2 })).error?.message, "posición").toBe("conflict");
    const other = await sale();
    expect((await insert({ ...base, shift_id: other.shift })).error?.message, "turno de otra sucursal").toBe("invalid");
    expect((await insert({ ...base, branch_id: other.branch, shift_id: other.shift })).error?.message, "otra sucursal").toBe(
      "invalid",
    );
    expect(await refundsOf(s.orderId)).toEqual([]);
    // Con todo bien, el rol de servicio sí puede (el disparador es la defensa, no la API).
    expect((await insert(base)).error).toBeNull();

    const open = await freshOrder(a);
    await addOk(a.orgId, a.client, open, p21150, 1, []);
    expect(
      (await insert({ ...base, branch_id: open.branch, shift_id: open.shift, order_id: open.orderId })).error?.message,
      "cuenta abierta",
    ).toBe("conflict");

    await closeShift(s.shift);
    expect((await insert({ ...base, position: 2 })).error?.message, "turno cerrado").toBe("no_open_shift");
  });
});
