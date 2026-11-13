import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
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
import { addOk, ins, one } from "./helpers/orders";

/**
 * Bloque 3B, Tarea 7 (migración 0029): corte de turno por forma de pago (`close_shift` con
 * firma nueva, `get_shift_summary`, `_shift_totals`) y reparto de propinas congelado en
 * `shift_tip_shares`.
 *
 * Es dinero: cada corte que sale bien se compara contra un modelo en TypeScript de lo que se
 * cobró, se reembolsó y se movió en el turno, contra la fila que quedó en `shifts` y contra
 * `get_shift_summary` del turno ya cerrado (que lee todo lo que quedó registrado en él). El
 * reparto se compara con una réplica de `_prorate` y, en barridos aleatorios, se comprueba
 * que suma EXACTAMENTE lo recaudado. Cada rechazo comprueba que el turno sigue abierto y sin
 * reparto.
 */

const env = loadLocalEnv();
const db = () => adminClient();

let a: OrgWithOwner; // propinas del negocio (sin fila en tip_settings)
let c: OrgWithOwner; // propinas repartidas entre empleados
let b: OrgWithOwner; // negocio ajeno
let cashier: OrgMember; // de A: shift.manage y payment.take
let waiter: OrgMember; // de A: sin shift.manage
let pA: string; // 10000 con IVA 16 % en A
let pC: string; // 10000 con IVA 16 % en C
let pg: Client;
const orgIds: string[] = [];
const userIds: string[] = [];

type Method = "cash" | "card" | "transfer";
const METHODS: Method[] = ["cash", "card", "transfer"];
type Pay = { method: Method; amount_cents: number; tip_cents: number; received_cents: number | null; reference: null };
type Shift = { branch: string; shift: string };
type Sale = Shift & { orderId: string; total: number; tip: number };

const cash = (amount: number, tip = 0, received = amount + tip): Pay => ({
  method: "cash", amount_cents: amount, tip_cents: tip, received_cents: received, reference: null,
});
const card = (amount: number, tip = 0): Pay => ({ method: "card", amount_cents: amount, tip_cents: tip, received_cents: null, reference: null });
const transfer = (amount: number, tip = 0): Pay => ({
  method: "transfer", amount_cents: amount, tip_cents: tip, received_cents: null, reference: null,
});

interface Closed {
  shift_id: string;
  expected_cash_cents: number;
  counted_cash_cents: number;
  difference_cents: number;
  expected_card_cents: number;
  counted_card_cents: number;
  difference_card_cents: number;
  expected_transfer_cents: number;
  counted_transfer_cents: number;
  difference_transfer_cents: number;
  tips_cents: number;
  tip_shares: { area_id: string; area_name: string; share_bps: number; membership_id: string | null; amount_cents: number }[];
}

interface Summary {
  shift_id: string;
  status: "open" | "closed";
  opening_cash_cents: number;
  cash_in_cents: number;
  cash_out_cents: number;
  methods: Record<Method, { sales_cents: number; tips_cents: number; refunds_cents: number; expected_cents: number }>;
  tips_cents: number;
  sales_count: number;
  refunds_count: number;
}

// ---------------------------------------------------------------------------
// Ayudantes
// ---------------------------------------------------------------------------

async function product(org: OrgWithOwner, name: string, cents: number): Promise<string> {
  const category = await ins("categories", { org_id: org.orgId, name: "Corte", sort_order: 1 }, "categoría");
  const tax = (
    await one(db().from("taxes").select("id").eq("org_id", org.orgId).eq("name", "IVA 16 %").single<{ id: string }>(), "IVA")
  ).id;
  return ins("products", { org_id: org.orgId, category_id: category, tax_id: tax, name, base_price_cents: cents, active: true }, name);
}

/** Sucursal nueva con su turno abierto. */
async function newShift(org: OrgWithOwner, fund = 50000): Promise<Shift> {
  const branch = await ins("branches", { org_id: org.orgId, name: `Sucursal ${randomUUID().slice(0, 6)}` }, "sucursal");
  return { branch, shift: await openShift(org, branch, fund) };
}

async function openShift(org: OrgWithOwner, branch: string, fund = 50000): Promise<string> {
  const res = await org.client.rpc("open_shift", { p_org: org.orgId, p_branch: branch, p_opening_cash_cents: fund });
  if (res.error) throw new Error(`open_shift: ${res.error.message}`);
  return (res.data as { shift_id: string }).shift_id;
}

/** Cuenta para llevar abierta en el turno, con `qty` piezas del producto del negocio. */
async function openWith(org: OrgWithOwner, s: Shift, qty: number) {
  const res = await org.client.rpc("open_order", {
    p_org: org.orgId, p_branch: s.branch, p_kind: "takeout", p_table: null, p_customer_name: null,
  });
  if (res.error) throw new Error(`open_order: ${res.error.message}`);
  const o = { orderId: (res.data as { order_id: string }).order_id, version: (res.data as { version: number }).version };
  await addOk(org.orgId, org.client, o, org === c ? pC : pA, qty, []);
  return o;
}

const payRaw = (org: OrgWithOwner, s: Shift, o: { orderId: string; version: number }, payments: Pay[]) =>
  org.client.rpc("pay_order", {
    p_org: org.orgId, p_branch: s.branch, p_order: o.orderId, p_expected_version: o.version,
    p_payments: payments, p_request_id: randomUUID(),
  });

/** Venta cobrada: `qty` piezas de 10000 pagadas con `payments` (deben sumar 10000 × qty). */
async function sell(org: OrgWithOwner, s: Shift, qty: number, payments: Pay[]): Promise<Sale> {
  const o = await openWith(org, s, qty);
  const res = await payRaw(org, s, o, payments);
  if (res.error) throw new Error(`pay_order: ${res.error.message}`);
  return { ...s, orderId: o.orderId, total: qty * 10000, tip: payments.reduce((t, p) => t + p.tip_cents, 0) };
}

const refundRaw = (org: OrgWithOwner, branch: string, orderId: string, amount: number, tip: number, method: Method) =>
  org.client.rpc("refund_order", {
    p_org: org.orgId, p_branch: branch, p_order: orderId, p_amount_cents: amount, p_tip_cents: tip,
    p_method: method, p_reason: "Corte", p_request_id: randomUUID(), p_authorization: null,
  });

async function refund(org: OrgWithOwner, branch: string, orderId: string, amount: number, tip: number, method: Method) {
  const res = await refundRaw(org, branch, orderId, amount, tip, method);
  if (res.error) throw new Error(`refund_order: ${res.error.message}`);
}

async function move(org: OrgWithOwner, shift: string, kind: "in" | "out", amount: number) {
  const res = await org.client.rpc("add_cash_movement", {
    p_org: org.orgId, p_shift: shift, p_kind: kind, p_amount_cents: amount, p_reason: "Prueba",
  });
  if (res.error) throw new Error(`add_cash_movement: ${res.error.message}`);
}

interface CloseArgs {
  cash?: number | null;
  card?: number | null;
  transfer?: number | null;
  note?: string | null;
  members?: (string | null)[] | null;
  over?: Record<string, unknown>;
}

const closeRaw = (client: SupabaseClient, org: string, s: Shift, args: CloseArgs = {}) =>
  client.rpc("close_shift", {
    p_org: org,
    p_branch: s.branch,
    p_shift: s.shift,
    p_counted_cash_cents: args.cash === undefined ? 0 : args.cash,
    p_counted_card_cents: args.card === undefined ? 0 : args.card,
    p_counted_transfer_cents: args.transfer === undefined ? 0 : args.transfer,
    p_note: args.note ?? null,
    p_tip_members: args.members === undefined ? [] : args.members,
    ...args.over,
  });

async function closeOk(client: SupabaseClient, org: string, s: Shift, args: CloseArgs = {}): Promise<Closed> {
  const res = await closeRaw(client, org, s, args);
  if (res.error) throw new Error(`close_shift: ${res.error.message}`);
  return res.data as Closed;
}

const summaryRaw = (client: SupabaseClient, org: string, s: Shift, over: Record<string, unknown> = {}) =>
  client.rpc("get_shift_summary", { p_org: org, p_branch: s.branch, p_shift: s.shift, ...over });

async function summary(org: OrgWithOwner, s: Shift): Promise<Summary> {
  const res = await summaryRaw(org.client, org.orgId, s);
  if (res.error) throw new Error(`get_shift_summary: ${res.error.message}`);
  return res.data as Summary;
}

const shiftRow = (id: string) =>
  one(db().from("shifts").select("*").eq("id", id).single<Record<string, unknown>>(), "turno");

async function sharesOf(shift: string) {
  const res = await db().from("shift_tip_shares").select("*").eq("shift_id", shift).order("position");
  if (res.error) throw new Error(`reparto: ${res.error.message}`);
  return res.data as {
    id: string; position: number; area_id: string; area_name_snapshot: string; share_bps: number;
    membership_id: string | null; amount_cents: number; branch_id: string; org_id: string;
  }[];
}

/** El turno sigue abierto, sin datos de cierre y sin reparto. */
async function stillOpen(shift: string) {
  const row = await shiftRow(shift);
  expect(row).toMatchObject({
    status: "open", closed_by: null, expected_cash_cents: null, expected_card_cents: null,
    expected_transfer_cents: null, tips_cents: null,
  });
  expect(await sharesOf(shift)).toEqual([]);
}

/** Lo que guardó el corte, en la forma del resultado de close_shift (sin el reparto). */
async function storedClose(shift: string) {
  const r = await shiftRow(shift);
  return {
    shift_id: shift,
    expected_cash_cents: r.expected_cash_cents,
    counted_cash_cents: r.counted_cash_cents,
    difference_cents: r.difference_cents,
    expected_card_cents: r.expected_card_cents,
    counted_card_cents: r.counted_card_cents,
    difference_card_cents: r.difference_card_cents,
    expected_transfer_cents: r.expected_transfer_cents,
    counted_transfer_cents: r.counted_transfer_cents,
    difference_transfer_cents: r.difference_transfer_cents,
    tips_cents: r.tips_cents,
  };
}

/** El resumen de un turno ya cerrado coincide con lo que guardó el corte. */
function expectSummaryMatches(sum: Summary, stored: Awaited<ReturnType<typeof storedClose>>) {
  expect(sum.status).toBe("closed");
  expect(sum.methods.cash.expected_cents).toBe(stored.expected_cash_cents);
  expect(sum.methods.card.expected_cents).toBe(stored.expected_card_cents);
  expect(sum.methods.transfer.expected_cents).toBe(stored.expected_transfer_cents);
  expect(sum.tips_cents).toBe(stored.tips_cents);
}

// ------------------------------------------------------------------ modelo

const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0);

/** Réplica de `_prorate`: floor(amount × peso / suma) y el resto al mayor residuo; empates por posición. */
function prorate(amount: number, weights: number[]): number[] {
  // BigInt(0)/BigInt(1) en vez de literales: el tsconfig del proyecto apunta debajo de ES2020.
  const ZERO = BigInt(0);
  const ONE = BigInt(1);
  const sum = weights.reduce((t, w) => t + BigInt(w), ZERO);
  if (sum === ZERO) return weights.map(() => 0);
  const A = BigInt(amount);
  const parts = weights.map((w) => (A * BigInt(w)) / sum);
  const rems = weights.map((w, i) => ({ i, r: (A * BigInt(w)) % sum }));
  let left = A - parts.reduce((t, x) => t + x, ZERO);
  rems.sort((x, y) => (x.r === y.r ? x.i - y.i : x.r > y.r ? -1 : 1));
  for (const { i } of rems) {
    if (left === ZERO) break;
    parts[i] += ONE;
    left -= ONE;
  }
  return parts.map(Number);
}

/** Libro de un turno: lo que entra y sale, para calcular lo esperado sin la base. */
class Ledger {
  inCents = 0;
  outCents = 0;
  sales: Record<Method, number> = { cash: 0, card: 0, transfer: 0 };
  tips: Record<Method, number> = { cash: 0, card: 0, transfer: 0 };
  refunds: Record<Method, number> = { cash: 0, card: 0, transfer: 0 };
  refundedTips = 0;
  salesCount = 0;
  refundsCount = 0;
  fund: number;
  constructor(fund: number) {
    this.fund = fund;
  }
  pay(payments: Pay[]) {
    this.salesCount++;
    for (const p of payments) {
      this.sales[p.method] += p.amount_cents;
      this.tips[p.method] += p.tip_cents;
    }
  }
  refund(amount: number, tip: number, method: Method) {
    this.refundsCount++;
    this.refunds[method] += amount + tip;
    this.refundedTips += tip;
  }
  expected(m: Method): number {
    const base = this.sales[m] + this.tips[m] - this.refunds[m];
    return m === "cash" ? this.fund + this.inCents - this.outCents + base : base;
  }
  tipsCents(): number {
    return Math.max(0, this.tips.cash + this.tips.card + this.tips.transfer - this.refundedTips);
  }
  summary(shift: string, status: "open" | "closed"): Summary {
    const methods = {} as Summary["methods"];
    for (const m of METHODS) {
      methods[m] = { sales_cents: this.sales[m], tips_cents: this.tips[m], refunds_cents: this.refunds[m], expected_cents: this.expected(m) };
    }
    return {
      shift_id: shift, status, opening_cash_cents: this.fund, cash_in_cents: this.inCents, cash_out_cents: this.outCents,
      methods, tips_cents: this.tipsCents(), sales_count: this.salesCount, refunds_count: this.refundsCount,
    };
  }
}

// Generador determinista (los barridos se pueden repetir con la misma semilla).
function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return (n: number) => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) % n;
  };
}

// ------------------------------------------------------------------ propinas (negocio C)

type AreaIn = { id: string | null; name: string; share_bps: number; active: boolean };
type AreaOut = { id: string; name: string; share_bps: number; sort_order: number; active: boolean };

async function setTips(mode: "business" | "staff", areas: AreaIn[]): Promise<AreaOut[]> {
  const res = await c.client.rpc("set_tip_config", { p_org: c.orgId, p_mode: mode, p_areas: areas });
  if (res.error) throw new Error(`set_tip_config: ${res.error.message}`);
  return (res.data as { areas: AreaOut[] }).areas;
}

async function setArea(membership: string, area: string | null) {
  const res = await c.client.rpc("set_member_tip_area", { p_org: c.orgId, p_membership: membership, p_area: area });
  if (res.error) throw new Error(`set_member_tip_area: ${res.error.message}`);
}

/** Empleados de C con nombre fijo (orden alfabético igual en cualquier intercalación). */
const STAFF_NAMES = ["Ana", "Beto", "Carla", "Dani", "Eva", "Fer", "Gil", "Gil"];
let staff: { id: string; name: string }[] = [];
// Las cuatro áreas de C (nunca se borran; cada prueba cambia porcentajes y activas).
let areaIds: string[] = [];

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Corte A ${run}`);
  c = await createOrgWithOwner(`Corte C ${run}`);
  b = await createOrgWithOwner(`Corte B ${run}`);
  orgIds.push(a.orgId, c.orgId, b.orgId);
  userIds.push(a.userId, c.userId, b.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(cashier.userId, waiter.userId);
  pA = await product(a, "Paquete 10000", 10000);
  pC = await product(c, "Paquete 10000", 10000);
  for (const name of STAFF_NAMES) {
    const m = await createOrgMember(c.orgId, "waiter");
    userIds.push(m.userId);
    const up = await db().from("memberships").update({ display_name: name }).eq("id", m.membershipId);
    if (up.error) throw new Error(up.error.message);
    staff.push({ id: m.membershipId, name });
  }
  // Orden del reparto dentro de un área: nombre y después id.
  staff = staff.sort((x, y) => (x.name === y.name ? (x.id < y.id ? -1 : 1) : x.name < y.name ? -1 : 1));
  const areas = await setTips("staff", [
    { id: null, name: "Servicio", share_bps: 6000, active: true },
    { id: null, name: "Cocina", share_bps: 3000, active: true },
    { id: null, name: "Caja", share_bps: 1000, active: true },
    { id: null, name: "Barra", share_bps: 0, active: true },
  ]);
  areaIds = areas.map((x) => x.id);
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
}, 180_000);

afterAll(async () => {
  await pg?.end();
  await cleanup(orgIds, userIds);
});

const byName = (name: string) => staff.find((s) => s.name === name)!.id;

// ---------------------------------------------------------------------------
// Esperado, contado y diferencia por forma de pago
// ---------------------------------------------------------------------------

describe("close_shift: esperado por forma de pago", () => {
  it("efectivo = fondo + entradas − salidas + pagos en efectivo (importe + propina) − reembolsos en efectivo; terminal y transferencia = pagos − reembolsos", async () => {
    const s = await newShift(a, 50000);
    const L = new Ledger(50000);
    await move(a, s.shift, "in", 2000);
    await move(a, s.shift, "out", 500);
    L.inCents = 2000;
    L.outCents = 500;
    // Efectivo con cambio: recibe 20000 por 10000 + 1000 de propina; el cambio no se queda.
    const p1 = [cash(10000, 1000, 20000)];
    const s1 = await sell(a, s, 1, p1);
    L.pay(p1);
    const p2 = [card(10000, 500)];
    const s2 = await sell(a, s, 1, p2);
    L.pay(p2);
    const p3 = [transfer(10000)];
    await sell(a, s, 1, p3);
    L.pay(p3);
    // Pago dividido: efectivo exacto y terminal con propina.
    const p4 = [cash(5000), card(15000, 200)];
    await sell(a, s, 2, p4);
    L.pay(p4);
    // Reembolsos: en efectivo de una venta cobrada con terminal, y con terminal de una en efectivo.
    await refund(a, s.branch, s2.orderId, 3000, 100, "cash");
    L.refund(3000, 100, "cash");
    await refund(a, s.branch, s1.orderId, 2000, 0, "card");
    L.refund(2000, 0, "card");

    // Valores escritos a mano además del modelo: 51500 + 11000 + 5000 − 3100.
    expect(L.expected("cash")).toBe(64400);
    expect(L.expected("card")).toBe(23700);
    expect(L.expected("transfer")).toBe(10000);
    expect(L.tipsCents()).toBe(1600);

    // Pre-corte: coincide con el modelo, también para el cajero.
    const pre = await summaryRaw(cashier.client, a.orgId, s);
    expect(pre.error).toBeNull();
    expect(pre.data).toEqual(L.summary(s.shift, "open"));

    const out = await closeOk(cashier.client, a.orgId, s, { cash: 64000, card: 23700, transfer: 10100, note: "  Corte  " });
    expect(out).toEqual({
      shift_id: s.shift,
      expected_cash_cents: 64400, counted_cash_cents: 64000, difference_cents: -400,
      expected_card_cents: 23700, counted_card_cents: 23700, difference_card_cents: 0,
      expected_transfer_cents: 10000, counted_transfer_cents: 10100, difference_transfer_cents: 100,
      tips_cents: 1600,
      tip_shares: [],
    });
    const { tip_shares, ...stored } = out;
    expect(tip_shares).toEqual([]);
    expect(await storedClose(s.shift)).toEqual(stored);
    expect(await shiftRow(s.shift)).toMatchObject({ status: "closed", closed_by: cashier.membershipId, note: "Corte" });
    // Tras cerrar, el resumen es el mismo y dice que el turno está cerrado.
    expect(await summary(a, s)).toEqual(L.summary(s.shift, "closed"));
  });

  it("un reembolso hecho en este turno de una venta de otro turno resta aquí y no allá; propinas reembolsadas mayores que las cobradas dan 0", async () => {
    const s1 = await newShift(a, 10000);
    const sale = await sell(a, s1, 1, [cash(10000, 500)]);
    const first = await closeOk(a.client, a.orgId, s1, { cash: 20500 });
    expect(first).toMatchObject({ expected_cash_cents: 20500, difference_cents: 0, tips_cents: 500 });
    const before = await shiftRow(s1.shift);

    // Turno siguiente de la misma sucursal: el dinero sale de aquí.
    const s2 = { branch: s1.branch, shift: await openShift(a, s1.branch, 30000) };
    await refund(a, s2.branch, sale.orderId, 4000, 500, "cash");
    await refund(a, s2.branch, sale.orderId, 1000, 0, "transfer");
    const L = new Ledger(30000);
    L.refund(4000, 500, "cash");
    L.refund(1000, 0, "transfer");
    expect(await summary(a, s2)).toEqual(L.summary(s2.shift, "open"));
    const out = await closeOk(a.client, a.orgId, s2, { cash: 25500, card: 0, transfer: 0 });
    expect(out).toMatchObject({
      expected_cash_cents: 25500, difference_cents: 0,
      expected_card_cents: 0, difference_card_cents: 0,
      expected_transfer_cents: -1000, difference_transfer_cents: 1000,
      tips_cents: 0, // 0 cobradas − 500 reembolsadas: mínimo 0
    });

    // El turno de la venta no cambió, ni en lo guardado ni en su resumen.
    expect(await shiftRow(s1.shift)).toEqual(before);
    const L1 = new Ledger(10000);
    L1.pay([cash(10000, 500)]);
    expect(await summary(a, s1)).toEqual(L1.summary(s1.shift, "closed"));
  });

  it("contado negativo, nulo o mayor que 100000000 en cualquier forma de pago: invalid y el turno sigue abierto; el tope exacto cierra", async () => {
    const s = await newShift(a);
    for (const key of ["cash", "card", "transfer"] as const) {
      for (const bad of [-1, 100_000_001, 2_147_483_647, null]) {
        const args: CloseArgs = {};
        args[key] = bad;
        const res = await closeRaw(a.client, a.orgId, s, args);
        expect(res.error?.message, `${key} ${bad}`).toBe("invalid");
        expect(res.error?.code, `${key} ${bad}`).toBe("P0001");
      }
    }
    expect((await closeRaw(a.client, a.orgId, s, { note: "x".repeat(501) })).error?.message).toBe("invalid");
    await stillOpen(s.shift);
    const out = await closeOk(a.client, a.orgId, s, { cash: 100_000_000, card: 100_000_000, transfer: 100_000_000, note: "x".repeat(500) });
    expect(out).toMatchObject({
      difference_cents: 100_000_000 - 50000, difference_card_cents: 100_000_000, difference_transfer_cents: 100_000_000,
    });
  });

  it("esperado o diferencia que no caben en un entero: invalid y el turno sigue abierto", async () => {
    const s = await newShift(a);
    await move(a, s.shift, "in", 2_000_000_000);
    await move(a, s.shift, "in", 2_000_000_000);
    expect((await closeRaw(a.client, a.orgId, s)).error?.message).toBe("invalid");
    await stillOpen(s.shift);

    const t = await newShift(a);
    // Esperado −2,100,000,000 (cabe); contado 100,000,000: diferencia 2,200,000,000 (no cabe).
    await move(a, t.shift, "out", 2_000_000_000);
    await move(a, t.shift, "out", 100_050_000);
    expect((await closeRaw(a.client, a.orgId, t, { cash: 100_000_000 })).error?.message).toBe("invalid");
    await stillOpen(t.shift);
    const out = await closeOk(a.client, a.orgId, t, { cash: 0 });
    expect(out).toMatchObject({ expected_cash_cents: -2_100_000_000, difference_cents: 2_100_000_000 });
  });

  it("cuentas abiertas: open_orders; turno ya cerrado: conflict", async () => {
    const s = await newShift(a);
    const o = await openWith(a, s, 1);
    const blocked = await closeRaw(a.client, a.orgId, s);
    expect(blocked.error?.message).toBe("open_orders");
    expect(blocked.error?.code).toBe("P0001");
    await stillOpen(s.shift);
    const paid = await payRaw(a, s, o, [card(10000)]);
    expect(paid.error).toBeNull();
    const out = await closeOk(a.client, a.orgId, s, { cash: 50000, card: 10000 });
    expect(out).toMatchObject({ expected_card_cents: 10000, difference_card_cents: 0 });
    const stored = await shiftRow(s.shift);

    const again = await closeRaw(a.client, a.orgId, s, { cash: 1, card: 1, transfer: 1 });
    expect(again.error?.message).toBe("conflict");
    expect(again.error?.code).toBe("P0001");
    expect(await shiftRow(s.shift)).toEqual(stored);
  });
});

// ---------------------------------------------------------------------------
// Permisos, sucursal y negocio
// ---------------------------------------------------------------------------

describe("close_shift y get_shift_summary: permisos, sucursal y negocio", () => {
  it("mesero sin shift.manage: forbidden en ambas", async () => {
    const s = await newShift(a);
    const closed = await closeRaw(waiter.client, a.orgId, s);
    expect(closed.error?.message).toBe("forbidden");
    expect(closed.error?.code).toBe("42501");
    const sum = await summaryRaw(waiter.client, a.orgId, s);
    expect(sum.error?.message).toBe("forbidden");
    expect(sum.error?.code).toBe("42501");
    await stillOpen(s.shift);
  });

  it("turno de otra sucursal del mismo negocio: not_found; turno inexistente: not_found", async () => {
    const s = await newShift(a);
    const other = await newShift(a);
    const wrongBranch = { branch: other.branch, shift: s.shift };
    expect((await closeRaw(a.client, a.orgId, wrongBranch)).error?.message).toBe("not_found");
    expect((await summaryRaw(a.client, a.orgId, wrongBranch)).error?.message).toBe("not_found");
    const missing = { branch: s.branch, shift: randomUUID() };
    expect((await closeRaw(a.client, a.orgId, missing)).error?.message).toBe("not_found");
    expect((await summaryRaw(a.client, a.orgId, missing)).error?.message).toBe("not_found");
    await stillOpen(s.shift);
    await stillOpen(other.shift);
  });

  it("p_org de otro negocio o p_branch de otro negocio: forbidden; turno de otro negocio con mi p_org: not_found", async () => {
    const mine = await newShift(a);
    const foreign = await newShift(b);
    // p_org ajeno: no soy miembro.
    expect((await closeRaw(a.client, b.orgId, foreign)).error?.message).toBe("forbidden");
    expect((await summaryRaw(a.client, b.orgId, foreign)).error?.message).toBe("forbidden");
    // Mi negocio con la sucursal de B: forbidden (la sucursal no es del negocio).
    expect((await closeRaw(a.client, a.orgId, { branch: foreign.branch, shift: mine.shift })).error?.message).toBe("forbidden");
    expect((await summaryRaw(a.client, a.orgId, { branch: foreign.branch, shift: mine.shift })).error?.message).toBe("forbidden");
    // Mi negocio y mi sucursal con el turno de B: no existe para mí.
    expect((await closeRaw(a.client, a.orgId, { branch: mine.branch, shift: foreign.shift })).error?.message).toBe("not_found");
    expect((await summaryRaw(a.client, a.orgId, { branch: mine.branch, shift: foreign.shift })).error?.message).toBe("not_found");
    await stillOpen(mine.shift);
    await stillOpen(foreign.shift);
  });

  it("las funciones internas no se pueden llamar por la API", async () => {
    const s = await newShift(a);
    const res = await a.client.rpc("_shift_totals", { p_org: a.orgId, p_shift: s.shift });
    expect(res.error).not.toBeNull();
    expect(res.data).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Reparto de propinas
// ---------------------------------------------------------------------------

describe("close_shift: reparto de propinas", () => {
  it("modo business: tips_cents guardado, ninguna fila de reparto y p_tip_members ignorado", async () => {
    const s = await newShift(a);
    await sell(a, s, 1, [card(10000, 777)]);
    const out = await closeOk(a.client, a.orgId, s, { cash: 50000, card: 10777, members: [randomUUID(), cashier.membershipId] });
    expect(out.tips_cents).toBe(777);
    expect(out.tip_shares).toEqual([]);
    expect((await shiftRow(s.shift)).tips_cents).toBe(777);
    expect(await sharesOf(s.shift)).toEqual([]);
  });

  it("modo staff 60/30/10 con 2501 centavos: las áreas suman exactamente 2501; Servicio entre 3 presentes; Cocina sin presentes queda en bloque; los no marcados, sin área o de un área inactiva no reciben", async () => {
    // Fer apunta a Barra, que se desactiva después (sus empleados siguen apuntando a ella).
    await setTips("staff", [
      { id: areaIds[0], name: "Servicio", share_bps: 2500, active: true },
      { id: areaIds[1], name: "Cocina", share_bps: 2500, active: true },
      { id: areaIds[2], name: "Caja", share_bps: 2500, active: true },
      { id: areaIds[3], name: "Barra", share_bps: 2500, active: true },
    ]);
    for (const n of ["Ana", "Beto", "Carla", "Dani"]) await setArea(byName(n), areaIds[0]);
    await setArea(byName("Eva"), areaIds[2]);
    await setArea(byName("Fer"), areaIds[3]);
    for (const m of staff.filter((x) => x.name === "Gil")) await setArea(m.id, null);
    await setTips("staff", [
      { id: areaIds[0], name: "Servicio", share_bps: 6000, active: true },
      { id: areaIds[1], name: "Cocina", share_bps: 3000, active: true },
      { id: areaIds[2], name: "Caja", share_bps: 1000, active: true },
      { id: areaIds[3], name: "Barra", share_bps: 0, active: false },
    ]);

    const s = await newShift(c);
    await sell(c, s, 1, [card(10000, 2501)]);
    // Marcados: Ana, Beto, Carla (Servicio), Eva (Caja), Fer (Barra, inactiva) y un Gil (sin área).
    // Dani (Servicio) no está marcado. Orden de la lista: el de la pantalla, no importa.
    const members = [byName("Eva"), byName("Carla"), byName("Fer"), byName("Ana"), staff.find((x) => x.name === "Gil")!.id, byName("Beto")];
    const out = await closeOk(c.client, c.orgId, s, { cash: 50000, card: 12501, members });
    // Áreas: 1500.6 / 750.3 / 250.1 → 1500, 750, 250 y el centavo sobrante al mayor residuo (Servicio).
    expect(prorate(2501, [6000, 3000, 1000])).toEqual([1501, 750, 250]);
    const expected = [
      { area_id: areaIds[0], area_name: "Servicio", share_bps: 6000, membership_id: byName("Ana"), amount_cents: 501 },
      { area_id: areaIds[0], area_name: "Servicio", share_bps: 6000, membership_id: byName("Beto"), amount_cents: 500 },
      { area_id: areaIds[0], area_name: "Servicio", share_bps: 6000, membership_id: byName("Carla"), amount_cents: 500 },
      { area_id: areaIds[1], area_name: "Cocina", share_bps: 3000, membership_id: null, amount_cents: 750 },
      { area_id: areaIds[2], area_name: "Caja", share_bps: 1000, membership_id: byName("Eva"), amount_cents: 250 },
    ];
    expect(out.tips_cents).toBe(2501);
    expect(out.tip_shares).toEqual(expected);
    expect(out.tip_shares.reduce((t, x) => t + x.amount_cents, 0)).toBe(2501);
    const rows = await sharesOf(s.shift);
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3, 4, 5]);
    expect(
      rows.map((r) => ({ area_id: r.area_id, area_name: r.area_name_snapshot, share_bps: r.share_bps, membership_id: r.membership_id, amount_cents: r.amount_cents })),
    ).toEqual(expected);
    for (const r of rows) expect(r).toMatchObject({ org_id: c.orgId, branch_id: s.branch });
    expect((await shiftRow(s.shift)).tips_cents).toBe(2501);
  });

  it("modo staff sin propinas: cada área queda con su fila en 0", async () => {
    const s = await newShift(c);
    await sell(c, s, 1, [cash(10000)]);
    const out = await closeOk(c.client, c.orgId, s, { cash: 60000, members: [] });
    expect(out.tips_cents).toBe(0);
    expect(out.tip_shares.map((x) => [x.area_name, x.membership_id, x.amount_cents])).toEqual([
      ["Servicio", null, 0],
      ["Cocina", null, 0],
      ["Caja", null, 0],
    ]);
  });

  it("p_tip_members con una membresía inactiva, de otro negocio, inexistente, nula o repetida: invalid y el turno sigue abierto", async () => {
    const s = await newShift(c);
    await sell(c, s, 1, [card(10000, 100)]);
    const gone = await createOrgMember(c.orgId, "waiter");
    userIds.push(gone.userId);
    const off = await db().from("memberships").update({ active: false }).eq("id", gone.membershipId);
    expect(off.error).toBeNull();
    const cases: [string, (string | null)[]][] = [
      ["inactiva", [byName("Ana"), gone.membershipId]],
      ["de otro negocio", [byName("Ana"), a.membershipId]],
      ["inexistente", [randomUUID()]],
      ["nula", [byName("Ana"), null]],
      ["repetida", [byName("Ana"), byName("Ana")]],
    ];
    for (const [what, members] of cases) {
      const res = await closeRaw(c.client, c.orgId, s, { card: 10100, members });
      expect(res.error?.message, what).toBe("invalid");
    }
    await stillOpen(s.shift);
    // Nulo equivale a nadie presente.
    const out = await closeOk(c.client, c.orgId, s, { cash: 50000, card: 10100, members: null });
    expect(out.tip_shares.every((x) => x.membership_id === null)).toBe(true);
    expect(out.tip_shares.reduce((t, x) => t + x.amount_cents, 0)).toBe(100);
  });

  it("barrido aleatorio: el reparto suma exactamente lo recaudado, cada área recibe su _prorate y dentro del área las partes difieren a lo más en 1 centavo, en orden de nombre", async () => {
    const r = rng(20261113);
    // Cobertura del barrido: reembolsos de propina, áreas en bloque, áreas con varios presentes,
    // residuos repartidos dentro de un área y áreas inactivas con empleados apuntando a ellas.
    const seen = { refunds: 0, block: 0, multi: 0, residue: 0, inactiveWithStaff: 0 };
    for (let round = 0; round < 12; round++) {
      // 1. Todas activas para poder asignar áreas; empleados al azar (o sin área).
      await setTips("staff", areaIds.map((id, i) => ({ id, name: ["Servicio", "Cocina", "Caja", "Barra"][i], share_bps: 2500, active: true })));
      const areaOf = new Map<string, string | null>();
      for (const m of staff) {
        const pick = r(5);
        const area = pick === 4 ? null : areaIds[pick];
        await setArea(m.id, area);
        areaOf.set(m.id, area);
      }
      // 2. Configuración final: 1 a 4 activas, porcentajes al azar que suman 10000 (con ceros).
      const active = areaIds.map(() => r(3) > 0);
      if (!active.some(Boolean)) active[r(4)] = true;
      const nActive = active.filter(Boolean).length;
      const cuts = Array.from({ length: nActive - 1 }, () => r(10001)).sort((x, y) => x - y);
      const bpsActive = [...cuts, 10000].map((v, i, arr) => v - (i === 0 ? 0 : arr[i - 1]));
      let k = 0;
      const final = areaIds.map((id, i) => ({
        id, name: ["Servicio", "Cocina", "Caja", "Barra"][i], share_bps: active[i] ? bpsActive[k++] : r(10001), active: active[i],
      }));
      await setTips("staff", final);

      // 3. Propinas del turno: cobradas menos reembolsadas en él (a veces más de lo cobrado).
      const s = await newShift(c);
      const tip = [0, 1, 2, 3, 7, 99, 101][r(7)] ?? 0;
      const bigTip = r(2) === 0 ? r(500_000) : tip;
      const sale = await sell(c, s, 1, [card(10000, bigTip)]);
      let refundedTip = 0;
      if (bigTip > 0 && r(3) === 0) {
        refundedTip = 1 + r(bigTip);
        seen.refunds++;
        await refund(c, s.branch, sale.orderId, 0, refundedTip, "card");
      }
      const tips = bigTip - refundedTip;
      const present = staff.filter(() => r(3) > 0).map((m) => m.id);
      const out = await closeOk(c.client, c.orgId, s, { members: [...present].reverse() });

      // Modelo: áreas activas en su orden; dentro de cada una, presentes por nombre e id.
      const act = final.filter((x) => x.active);
      const parts = prorate(tips, act.map((x) => x.share_bps));
      const expected: Closed["tip_shares"] = [];
      act.forEach((ar, i) => {
        const people = staff.filter((m) => present.includes(m.id) && areaOf.get(m.id) === ar.id);
        if (people.length === 0) {
          seen.block++;
          expected.push({ area_id: ar.id, area_name: ar.name, share_bps: ar.share_bps, membership_id: null, amount_cents: parts[i] });
        } else {
          const each = prorate(parts[i], people.map(() => 1));
          if (people.length > 1) seen.multi++;
          if (new Set(each).size > 1) seen.residue++;
          people.forEach((m, j) => expected.push({ area_id: ar.id, area_name: ar.name, share_bps: ar.share_bps, membership_id: m.id, amount_cents: each[j] }));
          expect(Math.max(...each) - Math.min(...each), `ronda ${round}`).toBeLessThanOrEqual(1);
        }
      });
      const when = `ronda ${round}: propina ${bigTip}, reembolsada ${refundedTip}, activas ${JSON.stringify(final)}`;
      expect(out.tips_cents, when).toBe(tips);
      expect(out.tip_shares, when).toEqual(expected);
      expect(out.tip_shares.reduce((t, x) => t + x.amount_cents, 0), when).toBe(tips);
      expect((await sharesOf(s.shift)).reduce((t, x) => t + x.amount_cents, 0), when).toBe(tips);
      expect(sum(out.tip_shares.map((x) => x.amount_cents)), when).toBe((await shiftRow(s.shift)).tips_cents);
      if (final.some((x, i) => !x.active && [...areaOf.values()].includes(areaIds[i]))) seen.inactiveWithStaff++;
    }
    for (const [what, n] of Object.entries(seen)) expect(n, what).toBeGreaterThan(0);
  }, 240_000);

  it("shift_tip_shares no se escribe directamente ni se edita con service_role; el cierre exige que el reparto sume las propinas", async () => {
    const s = await newShift(c);
    await sell(c, s, 1, [card(10000, 1000)]);
    await closeOk(c.client, c.orgId, s, { card: 11000, members: [byName("Ana")] });
    const rows = await sharesOf(s.shift);
    expect(rows.length).toBeGreaterThan(0);
    const first = rows[0];
    // Cliente: sin privilegio de escritura.
    const direct = await c.client.from("shift_tip_shares").insert({
      org_id: c.orgId, branch_id: s.branch, shift_id: s.shift, position: 99, area_id: first.area_id,
      area_name_snapshot: "X", share_bps: 0, membership_id: null, amount_cents: 0,
    });
    expect(direct.error?.code).toBe("42501");
    // Rol de servicio: el disparador decide.
    expect((await db().from("shift_tip_shares").update({ amount_cents: first.amount_cents + 1 }).eq("id", first.id)).error?.message).toBe("conflict");
    expect((await db().from("shift_tip_shares").update({ membership_id: byName("Beto") }).eq("id", first.id)).error?.message).toBe("conflict");
    expect((await db().from("shift_tip_shares").delete().eq("id", first.id)).error?.message).toBe("conflict");
    const late = await db().from("shift_tip_shares").insert({
      org_id: c.orgId, branch_id: s.branch, shift_id: s.shift, position: 99, area_id: areaIds[3],
      area_name_snapshot: "Barra", share_bps: 0, membership_id: null, amount_cents: 1,
    });
    expect(late.error?.message).toBe("no_open_shift");
    expect(await sharesOf(s.shift)).toEqual(rows);

    // Un turno abierto con un reparto que no suma sus propinas no se puede cerrar ni a mano.
    const t = await newShift(c);
    await pg.query(
      `insert into public.shift_tip_shares (org_id, branch_id, shift_id, position, area_id, area_name_snapshot, share_bps, amount_cents)
       values ($1, $2, $3, 1, $4, 'Servicio', 6000, 5)`,
      [c.orgId, t.branch, t.shift, areaIds[0]],
    );
    const forced = await db()
      .from("shifts")
      .update({
        status: "closed", closed_by: c.membershipId, closed_at: new Date().toISOString(),
        expected_cash_cents: 0, counted_cash_cents: 0, difference_cents: 0,
        expected_card_cents: 0, counted_card_cents: 0, difference_card_cents: 0,
        expected_transfer_cents: 0, counted_transfer_cents: 0, difference_transfer_cents: 0, tips_cents: 4,
      })
      .eq("id", t.shift);
    expect(forced.error?.message).toBe("conflict");
    // Y una diferencia que no es contado − esperado viola el check.
    const badDiff = await db()
      .from("shifts")
      .update({
        status: "closed", closed_by: c.membershipId, closed_at: new Date().toISOString(),
        expected_cash_cents: 0, counted_cash_cents: 0, difference_cents: 1,
        expected_card_cents: 0, counted_card_cents: 0, difference_card_cents: 0,
        expected_transfer_cents: 0, counted_transfer_cents: 0, difference_transfer_cents: 0, tips_cents: 5,
      })
      .eq("id", t.shift);
    expect(badDiff.error?.code).toBe("23514");
    expect((await shiftRow(t.shift)).status).toBe("open");
  });
});


// ---------------------------------------------------------------------------
// Barrido de importes y carreras
// ---------------------------------------------------------------------------

describe("close_shift: barrido aleatorio y carreras", () => {
  it("barrido aleatorio: esperado, contado y diferencia cuadran por método con cobros, propinas, reembolsos y movimientos", async () => {
    const r = rng(42);
    for (let round = 0; round < 8; round++) {
      const fund = r(100_000);
      const s = await newShift(a, fund);
      const L = new Ledger(fund);
      for (let i = r(4); i > 0; i--) {
        const kind = r(2) === 0 ? "in" : "out";
        const amount = 1 + r(20_000);
        await move(a, s.shift, kind, amount);
        if (kind === "in") L.inCents += amount;
        else L.outCents += amount;
      }
      const sales: { sale: Sale; refunded: number; refundedTip: number }[] = [];
      for (let i = 1 + r(4); i > 0; i--) {
        const qty = 1 + r(3);
        let left = qty * 10000;
        const payments: Pay[] = [];
        const n = 1 + r(3);
        for (let j = 0; j < n; j++) {
          const amount = j === n - 1 ? left : r(left + 1);
          left -= amount;
          const tip = r(3) === 0 ? 0 : r(5000);
          if (amount + tip === 0) continue;
          const m = METHODS[r(3)];
          payments.push(m === "cash" ? cash(amount, tip, amount + tip + r(3000)) : m === "card" ? card(amount, tip) : transfer(amount, tip));
        }
        if (payments.reduce((t, p) => t + p.amount_cents, 0) !== qty * 10000) payments.push(card(qty * 10000 - payments.reduce((t, p) => t + p.amount_cents, 0)));
        const sale = await sell(a, s, qty, payments);
        L.pay(payments);
        sales.push({ sale, refunded: 0, refundedTip: 0 });
      }
      for (let i = r(3); i > 0; i--) {
        const x = sales[r(sales.length)];
        const amount = r(x.sale.total - x.refunded + 1);
        const tip = r(x.sale.tip - x.refundedTip + 1);
        if (amount + tip === 0) continue;
        const m = METHODS[r(3)];
        await refund(a, s.branch, x.sale.orderId, amount, tip, m);
        x.refunded += amount;
        x.refundedTip += tip;
        L.refund(amount, tip, m);
      }
      const when = `ronda ${round}`;
      expect(await summary(a, s), when).toEqual(L.summary(s.shift, "open"));
      const counted = { cash: r(200_000), card: r(200_000), transfer: r(200_000) };
      const out = await closeOk(a.client, a.orgId, s, counted);
      expect(out, when).toEqual({
        shift_id: s.shift,
        expected_cash_cents: L.expected("cash"), counted_cash_cents: counted.cash, difference_cents: counted.cash - L.expected("cash"),
        expected_card_cents: L.expected("card"), counted_card_cents: counted.card, difference_card_cents: counted.card - L.expected("card"),
        expected_transfer_cents: L.expected("transfer"), counted_transfer_cents: counted.transfer,
        difference_transfer_cents: counted.transfer - L.expected("transfer"),
        tips_cents: L.tipsCents(),
        tip_shares: [],
      });
      const stored = await storedClose(s.shift);
      const { tip_shares: _ignored, ...rest } = out;
      void _ignored;
      expect(stored, when).toEqual(rest);
      expect(await summary(a, s), when).toEqual(L.summary(s.shift, "closed"));
    }
  }, 240_000);

  it("un reembolso y un movimiento confirmados mientras el corte espera el candado del turno entran en el corte", async () => {
    const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
    const s = await newShift(a);
    const sale = await sell(a, s, 1, [card(10000)]);
    await pg.query("begin");
    try {
      // Una operación en curso con el turno `for share` (como refund_order o add_cash_movement).
      await pg.query("select 1 from public.shifts where id = $1 for share", [s.shift]);
      let settled = false;
      const closing = closeRaw(a.client, a.orgId, s, { cash: 50000, card: 0 }).then((res) => {
        settled = true;
        return res;
      });
      await sleep(600);
      expect(settled, "close_shift espera a la operación en curso").toBe(false);
      await pg.query(
        `insert into public.refunds (org_id, branch_id, shift_id, order_id, position, method, amount_cents, tip_cents,
                                     tax_cents, reason, request_id, created_by)
         select o.org_id, o.branch_id, $2, o.id, 1, 'card', 3000, 0,
                public._refund_tax(o.total_cents, o.tax_cents, 0, 0, 3000), 'Carrera', gen_random_uuid(), $3
           from public.orders o where o.id = $1`,
        [sale.orderId, s.shift, a.membershipId],
      );
      await pg.query(
        `insert into public.cash_movements (org_id, branch_id, shift_id, kind, amount_cents, reason, created_by)
         values ($1, $2, $3, 'in', 700, 'Carrera', $4)`,
        [a.orgId, s.branch, s.shift, a.membershipId],
      );
      await pg.query("commit");
      const res = await closing;
      expect(res.error).toBeNull();
      expect(res.data).toMatchObject({ expected_cash_cents: 50700, expected_card_cents: 7000, difference_card_cents: -7000 });
    } finally {
      await pg.query("rollback").catch(() => undefined);
    }
  });

  it("contra refund_order y pay_order a la vez: sin interbloqueo; si el corte sale, guardó exactamente lo que quedó en el turno", async () => {
    for (let round = 0; round < 6; round++) {
      const s = await newShift(a);
      const sale = await sell(a, s, 1, [cash(10000, 300)]);
      const [ref, closed] = await Promise.all([
        refundRaw(a, s.branch, sale.orderId, 1000 + round, 100, round % 2 === 0 ? "cash" : "card"),
        closeRaw(cashier.client, a.orgId, s, { cash: 60300 }),
      ]);
      expect(closed.error, `ronda ${round}`).toBeNull();
      if (ref.error) expect(ref.error.message, `ronda ${round}`).toBe("no_open_shift");
      const stored = await storedClose(s.shift);
      expectSummaryMatches(await summary(a, s), stored);
      expect((await summary(a, s)).refunds_count).toBe(ref.error ? 0 : 1);
    }
    for (let round = 0; round < 6; round++) {
      const s = await newShift(a);
      const o = await openWith(a, s, 1);
      const [paid, closed] = await Promise.all([
        payRaw(a, s, o, [transfer(10000, 50)]),
        closeRaw(cashier.client, a.orgId, s, { cash: 50000, transfer: 10050 }),
      ]);
      expect(paid.error, `ronda ${round}`).toBeNull();
      if (closed.error) {
        expect(closed.error.message, `ronda ${round}`).toBe("open_orders");
        await stillOpen(s.shift);
        await closeOk(cashier.client, a.orgId, s, { cash: 50000, transfer: 10050 });
      }
      const stored = await storedClose(s.shift);
      expect(stored).toMatchObject({ expected_transfer_cents: 10050, difference_transfer_cents: 0, tips_cents: 50 });
      expectSummaryMatches(await summary(a, s), stored);
    }
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Turnos cerrados antes de esta migración
// ---------------------------------------------------------------------------

describe("relleno de la migración 0029", () => {
  it("el turno cerrado en el 3A conserva sus importes y tiene 0 en los nuevos; uno abierto sigue con nulos", async () => {
    // Se ejecuta el bloque de relleno EXACTO de la migración sobre un turno con la forma del
    // 3A (las columnas nuevas nulas), dentro de una transacción que se revierte. Para poder
    // insertar esa fila se retiran los checks del cierre y se vuelven a poner con su misma
    // definición (lo que valida las filas). El candado sobre `shifts` dura milisegundos.
    const sql = readFileSync(path.resolve(process.cwd(), "supabase/migrations/0029_shift_close_payments_tips.sql"), "utf8");
    const block = sql.split("-- relleno 3A: inicio")[1]?.split("-- relleno 3A: fin")[0];
    expect(block, "la migración marca su bloque de relleno").toBeTruthy();
    const branch = await ins("branches", { org_id: a.orgId, name: `Sucursal ${randomUUID().slice(0, 6)}` }, "sucursal");
    const other = await ins("branches", { org_id: a.orgId, name: `Sucursal ${randomUUID().slice(0, 6)}` }, "sucursal");
    for (let attempt = 0; ; attempt++) {
      try {
        await pg.query("begin");
        await pg.query("set local lock_timeout = '3s'");
        const defs = (
          await pg.query<{ conname: string; def: string }>(
            `select conname, pg_get_constraintdef(oid) as def from pg_constraint
              where conrelid = 'public.shifts'::regclass and conname in ('shifts_open_closed_ck', 'shifts_differences_ck')`,
          )
        ).rows;
        expect(defs).toHaveLength(2);
        await pg.query("alter table public.shifts drop constraint shifts_open_closed_ck, drop constraint shifts_differences_ck");
        const closed = (
          await pg.query<{ id: string }>(
            `insert into public.shifts (org_id, branch_id, opened_by, opening_cash_cents, status, closed_by, closed_at,
                                        expected_cash_cents, counted_cash_cents, difference_cents, note)
             values ($1, $2, $3, 1000, 'closed', $3, now(), 1500, 1400, -100, 'Corte del 3A') returning id`,
            [a.orgId, branch, a.membershipId],
          )
        ).rows[0].id;
        const open = (
          await pg.query<{ id: string }>(
            "insert into public.shifts (org_id, branch_id, opened_by, opening_cash_cents) values ($1, $2, $3, 2000) returning id",
            [a.orgId, other, a.membershipId],
          )
        ).rows[0].id;
        await pg.query(block!);
        for (const d of defs) await pg.query(`alter table public.shifts add constraint ${d.conname} ${d.def}`);
        const rows = (await pg.query("select * from public.shifts where id = any ($1::uuid[])", [[closed, open]])).rows;
        const c3a = rows.find((x) => x.id === closed);
        expect(c3a).toMatchObject({
          status: "closed", opening_cash_cents: 1000, expected_cash_cents: 1500, counted_cash_cents: 1400, difference_cents: -100,
          note: "Corte del 3A",
          expected_card_cents: 0, counted_card_cents: 0, difference_card_cents: 0,
          expected_transfer_cents: 0, counted_transfer_cents: 0, difference_transfer_cents: 0, tips_cents: 0,
        });
        expect(rows.find((x) => x.id === open)).toMatchObject({
          status: "open", expected_card_cents: null, counted_card_cents: null, difference_card_cents: null,
          expected_transfer_cents: null, counted_transfer_cents: null, difference_transfer_cents: null, tips_cents: null,
        });
        // El disparador quedó activo otra vez: el turno rellenado es inmutable.
        await pg.query("savepoint s");
        await expect(pg.query("update public.shifts set note = 'otra' where id = $1", [closed])).rejects.toThrow("conflict");
        await pg.query("rollback to savepoint s");
        await pg.query("rollback");
        break;
      } catch (e) {
        await pg.query("rollback").catch(() => undefined);
        if (attempt < 4 && String(e).includes("lock timeout")) continue;
        throw e;
      }
    }
  });
});

describe("close_shift: topes de la entrada (0033)", () => {
  it("más de 200 presentes es invalid aun en modo business; 200 se aceptan (y se ignoran)", async () => {
    const s = await newShift(a);
    const many = Array.from({ length: 201 }, () => randomUUID());
    const res = await closeRaw(a.client, a.orgId, s, { cash: 50000, members: many });
    expect(res.error?.message).toBe("invalid");
    await stillOpen(s.shift);
    const out = await closeOk(a.client, a.orgId, s, { cash: 50000, members: many.slice(0, 200) });
    expect(out.tip_shares).toEqual([]);
  });

  it("una nota con tabulador, salto de línea u otro carácter de control es invalid y el turno sigue abierto", async () => {
    const s = await newShift(a);
    for (const note of ["Faltó\tcambio", "línea 1\nlínea 2", "fin\r", "x\u0007y", "a\u007fb"]) {
      const res = await closeRaw(a.client, a.orgId, s, { cash: 50000, note });
      expect(res.error?.message, JSON.stringify(note)).toBe("invalid");
    }
    await stillOpen(s.shift);
    await closeOk(a.client, a.orgId, s, { cash: 50000, note: "  Todo bien  " });
    expect((await shiftRow(s.shift)).note).toBe("Todo bien");
  });

  it("las membresías presentes se bloquean en orden de id", async () => {
    const def = await pg.query<{ src: string }>(
      `select pg_get_functiondef('public.close_shift(uuid, uuid, uuid, integer, integer, integer, text, uuid[])'::regprocedure) as src`,
    );
    expect(def.rows[0].src).toMatch(/and m\.active\s+order by m\.id\s+for share/);
  });
});
