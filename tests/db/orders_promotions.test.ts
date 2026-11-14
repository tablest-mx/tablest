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
  freshOrder,
  ins,
  one,
  receipt,
  recalcOrder,
  seedMaryKekasPromos,
  setItemsCreatedAt,
  type MaryKekasCatalog,
} from "./helpers/orders";

/**
 * Bloque 3B, Tarea 4 (migración 0026): promociones automáticas calculadas en la base
 * (`_recalc_order`) y `remove_promotion`.
 *
 * Es dinero: cada prueba comprueba, además de sus valores, los invariantes de la cuenta
 * (`check`): Σ descuento de líneas = descuento de la cuenta = Σ promociones + descuento
 * manual, impuesto de cada línea sobre su neto y total = gross − descuento. La prueba al
 * azar compara además contra un motor de referencia escrito aquí (la spec, sección 2.2).
 */

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember; // order.manage, sin promotion.remove ni discount.apply
let cashier2: OrgMember;
let manager: OrgMember; // promotion.remove
let mk: MaryKekasCatalog;
let taco: string; // 3000, sin grupos, sin promociones propias (cada prueba crea las suyas)
let category: string;
let iva: string;
let pg: Client;
const orgIds: string[] = [];
const userIds: string[] = [];

const db = () => adminClient();

// Instantes fijos. La sucursal está en America/Cancun (UTC−5, sin horario de verano).
// El 11 de noviembre de 2026 es miércoles (día ISO 3).
const TUE_2100 = "2026-11-11T02:00:00Z"; // martes 10, 21:00 local (en UTC ya es miércoles)
const WED_1200 = "2026-11-11T17:00:00Z"; // miércoles 11, 12:00 local
const WED_2359 = "2026-11-12T04:59:00Z"; // miércoles 11, 23:59 local (en UTC ya es jueves)
const THU_0000 = "2026-11-12T05:00:00Z"; // jueves 12, 00:00 local

// ---------------------------------------------------------------------------
// Referencia (la especificación, secciones 1.3 y 2.2)
// ---------------------------------------------------------------------------

const B = (n: number) => BigInt(n);
const ZERO = B(0);
const ONE = B(1);

function lineTaxRef(net: number, rateBps: number, kind: string): number {
  if (kind === "exempt" || rateBps === 0) return 0;
  const d = B(10000) + B(rateBps);
  return Number((B(2) * B(net) * B(rateBps) + d) / (B(2) * d));
}

function prorateRef(amount: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  const sum = weights.reduce((s, w) => s + B(w), ZERO);
  if (sum === ZERO) return weights.map(() => 0);
  const parts = weights.map((w) => (B(amount) * B(w)) / sum);
  const rest = weights.map((w, i) => ({ i, r: (B(amount) * B(w)) % sum }));
  let left = B(amount) - parts.reduce((s, p) => s + p, ZERO);
  rest.sort((x, y) => (x.r === y.r ? x.i - y.i : x.r > y.r ? -1 : 1));
  for (const { i } of rest) {
    if (left === ZERO) break;
    parts[i] += ONE;
    left -= ONE;
  }
  return parts.map(Number);
}

interface RefLine {
  product: string;
  section: string | null; // sección del guisado elegido
  unit: number; // precio promocionable de una pieza
  qty: number;
}
interface RefPromo {
  id: string;
  kind: "x_for_y" | "n_for_price";
  buy?: number;
  pay?: number;
  qty?: number;
  price?: number;
  priority: number;
  elig: (l: RefLine) => boolean;
}

/** Una promoción sobre las piezas disponibles: descuento y piezas consumidas por línea. */
function evalRef(p: RefPromo, units: number[], avail: number[]) {
  const pieces: { ord: number; unit: number }[] = [];
  avail.forEach((n, i) => {
    for (let k = 0; k < n; k++) pieces.push({ ord: i, unit: units[i] });
  });
  pieces.sort((x, y) => y.unit - x.unit || x.ord - y.ord);
  const n = p.kind === "x_for_y" ? p.buy! : p.qty!;
  const parts = units.map(() => 0);
  const used = units.map(() => 0);
  for (let g = 0; g < Math.floor(pieces.length / n); g++) {
    const grp = pieces.slice(g * n, g * n + n);
    const d =
      p.kind === "x_for_y"
        ? grp.map((x, pos) => (pos >= p.pay! ? x.unit : 0))
        : prorateRef(Math.max(0, grp.reduce((s, x) => s + x.unit, 0) - p.price!), grp.map((x) => x.unit));
    if (d.reduce((s, x) => s + x, 0) > 0) {
      grp.forEach((x, i) => {
        parts[x.ord] += d[i];
        used[x.ord] += 1;
      });
    }
  }
  return { parts, used, total: parts.reduce((s, x) => s + x, 0) };
}

/** El motor completo: prioridad, luego la más favorable sobre lo disponible, luego id. */
function promosRef(lines: RefLine[], promos: RefPromo[]) {
  const avail = lines.map((l) => l.qty);
  const parts = lines.map(() => 0);
  const amounts: Record<string, number> = {};
  let rest = promos.filter((p) => lines.some(p.elig));
  while (rest.length > 0) {
    const scored = rest.map((p) => ({
      p,
      e: evalRef(p, lines.map((l) => l.unit), lines.map((l, i) => (p.elig(l) ? avail[i] : 0))),
    }));
    scored.sort((x, y) => y.p.priority - x.p.priority || y.e.total - x.e.total || (x.p.id < y.p.id ? -1 : 1));
    const { p, e } = scored[0];
    rest = rest.filter((x) => x !== p);
    if (e.total > 0) {
      amounts[p.id] = e.total;
      e.parts.forEach((d, i) => {
        parts[i] += d;
        avail[i] -= e.used[i];
      });
    }
  }
  return { parts, amounts };
}

// ---------------------------------------------------------------------------
// Lecturas y envoltorios
// ---------------------------------------------------------------------------

interface OrderRow {
  status: string;
  version: number;
  gross_cents: number;
  discount_cents: number;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
}
interface LineRow {
  id: string;
  status: string;
  qty: number;
  line_total_cents: number;
  discount_cents: number;
  tax_cents: number;
  tax_rate_bps: number;
  tax_kind: string;
  sent_at: string | null;
}
interface AdjRow {
  id: string;
  kind: string;
  promotion_id: string | null;
  name_snapshot: string | null;
  amount_cents: number;
  percent_bps: number | null;
  value_cents: number | null;
  cap_cents: number | null;
  reason: string | null;
  created_by: string | null;
  authorized_by: string | null;
}
type Ord = { orderId: string; version: number; branch: string; shift: string };
interface Totals {
  version: number;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  discount_cents: number;
}

const orderRow = (id: string) => one(db().from("orders").select("*").eq("id", id).single<OrderRow>(), "cuenta");

async function linesOf(id: string): Promise<LineRow[]> {
  const res = await db().from("order_items").select("*").eq("order_id", id).order("created_at").order("id");
  if (res.error) throw new Error(`líneas: ${res.error.message}`);
  return res.data as LineRow[];
}

async function adjustmentsOf(id: string): Promise<AdjRow[]> {
  const res = await db().from("order_adjustments").select("*").eq("order_id", id).order("created_at").order("id");
  if (res.error) throw new Error(`ajustes: ${res.error.message}`);
  return res.data as AdjRow[];
}

/** Invariantes de dinero de una cuenta. Devuelve cuenta, líneas activas y ajustes. */
async function check(id: string, what = "") {
  const o = await orderRow(id);
  const all = await linesOf(id);
  const lines = all.filter((l) => l.status === "active");
  const adjustments = await adjustmentsOf(id);
  const promos = adjustments.filter((x) => x.kind === "promotion");
  const disc = adjustments.find((x) => x.kind === "discount") ?? null;
  const removed = adjustments.filter((x) => x.kind === "promotion_removed");
  const promoSum = promos.reduce((s, x) => s + x.amount_cents, 0);
  const sum = (f: (l: LineRow) => number) => lines.reduce((s, l) => s + f(l), 0);

  expect(o.gross_cents, `${what} gross`).toBe(sum((l) => l.line_total_cents));
  expect(o.discount_cents, `${what} Σ descuento de líneas`).toBe(sum((l) => l.discount_cents));
  expect(o.discount_cents, `${what} descuento = promociones + manual`).toBe(promoSum + (disc?.amount_cents ?? 0));
  expect(o.total_cents, `${what} total`).toBe(o.gross_cents - o.discount_cents);
  expect(o.tax_cents, `${what} Σ impuesto de líneas`).toBe(sum((l) => l.tax_cents));
  expect(o.subtotal_cents, `${what} subtotal`).toBe(o.total_cents - o.tax_cents);
  for (const l of lines) {
    expect(l.discount_cents, `${what} descuento de línea en rango`).toBeGreaterThanOrEqual(0);
    expect(l.discount_cents, `${what} descuento de línea en rango`).toBeLessThanOrEqual(l.line_total_cents);
    expect(l.tax_cents, `${what} impuesto de línea sobre el neto`).toBe(
      lineTaxRef(l.line_total_cents - l.discount_cents, l.tax_rate_bps, l.tax_kind),
    );
  }
  // Una promoción aplicada siempre descuenta algo y aparece una sola vez; una quitada no está aplicada.
  for (const p of promos) expect(p.amount_cents, `${what} promoción con importe`).toBeGreaterThan(0);
  expect(new Set(promos.map((p) => p.promotion_id)).size).toBe(promos.length);
  for (const r of removed) expect(promos.some((p) => p.promotion_id === r.promotion_id), `${what} quitada y aplicada`).toBe(false);
  return { o, lines, all, adjustments, promos, disc, removed, promoSum };
}

/** Las promociones aplicadas, en el orden en que se aplicaron: [id, importe]. */
const applied = (s: { promos: AdjRow[] }) => s.promos.map((p) => [p.promotion_id, p.amount_cents]);

const add = (o: Ord, product: string, qty = 1, modifiers: string[] = [], client: SupabaseClient = a.client) =>
  addOk(a.orgId, client, o, product, qty, modifiers);
const pambazoVerde = (o: Ord, qty = 1) => add(o, mk.pambazo, qty, [mk.rajas]); // 5000 la pieza
const pambazoRoja = (o: Ord, qty = 1) => add(o, mk.pambazo, qty, [mk.tinga]); // 7000
const quesaVerde = (o: Ord, qty = 1) => add(o, mk.quesadilla, qty, [mk.chicharron]); // 4000
const quesaRoja = (o: Ord, qty = 1) => add(o, mk.quesadilla, qty, [mk.tinga]); // 5000

async function rpcOk(o: Ord, fn: string, args: Record<string, unknown> = {}, client: SupabaseClient = a.client) {
  const res = await client.rpc(fn, { p_org: a.orgId, p_order: o.orderId, p_expected_version: o.version, ...args });
  if (res.error) throw new Error(`${fn}: ${res.error.message}`);
  const out = res.data as { version: number } & Record<string, unknown>;
  o.version = out.version;
  return out;
}
const send = (o: Ord) => rpcOk(o, "send_to_kitchen");
const removeItem = (o: Ord, item: string) => rpcOk(o, "remove_item", { p_item: item });
const voidItem = (o: Ord, item: string, reason = "Se cayó") => rpcOk(o, "void_item", { p_item: item, p_reason: reason });
const cancelOrder = (o: Ord, reason = "Se fueron") => rpcOk(o, "cancel_order", { p_reason: reason });

const removePromoRaw = (
  client: SupabaseClient,
  o: Ord,
  promotion: string | null,
  reason: string | null,
  authorization: string | null = null,
  over: Record<string, unknown> = {},
) =>
  client.rpc("remove_promotion", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_promotion: promotion,
    p_reason: reason,
    p_authorization: authorization,
    ...over,
  });

async function removePromoOk(o: Ord, promotion: string, reason = "El cliente no la quiso", client: SupabaseClient = a.client) {
  const res = await removePromoRaw(client, o, promotion, reason);
  if (res.error) throw new Error(`remove_promotion: ${res.error.message}`);
  const out = res.data as Totals;
  o.version = out.version;
  return out;
}

async function applyDiscountOk(o: Ord, kind: "percent" | "amount", value: number, reason = "Cliente frecuente") {
  const res = await a.client.rpc("apply_discount", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_kind: kind,
    p_value: value,
    p_reason: reason,
    p_authorization: null,
  });
  if (res.error) throw new Error(`apply_discount: ${res.error.message}`);
  const out = res.data as Totals;
  o.version = out.version;
  return out;
}

const usedAt = async (id: string) =>
  (await one(db().from("pin_authorizations").select("used_at").eq("id", id).single<{ used_at: string | null }>(), "comprobante")).used_at;

/** Fija la hora de alta de unas líneas y recalcula la cuenta (sin cambiar su versión). */
async function at(o: Ord, items: string[], iso: string) {
  await setItemsCreatedAt(pg, items, iso);
  await recalcOrder(a.orgId, o);
  return check(o.orderId, iso);
}

const PROMO_DEFAULTS = {
  days_of_week: [1, 2, 3, 4, 5, 6, 7],
  time_from: null,
  time_to: null,
  valid_from: null,
  valid_to: null,
  priority: 0,
  active: true,
};

async function patchPromo(id: string, patch: Record<string, unknown>) {
  const res = await db().from("promotions").update(patch).eq("id", id);
  if (res.error) throw new Error(`promoción: ${res.error.message}`);
}

/** Cambia una promoción durante `fn` y la deja como estaba (las pruebas de un archivo van en serie). */
async function withPromo(id: string, patch: Record<string, unknown>, fn: () => Promise<void>) {
  const before = await one(db().from("promotions").select("*").eq("id", id).single<Record<string, unknown>>(), "promoción");
  await patchPromo(id, patch);
  try {
    await fn();
  } finally {
    const back: Record<string, unknown> = {};
    for (const k of Object.keys(patch)) back[k] = before[k];
    await patchPromo(id, back);
  }
}

/** Promoción nueva con sus objetivos; `id` explícito cuando la prueba necesita un orden. */
async function promo(row: Record<string, unknown>, targets: { product: string; section?: string | null }[]): Promise<string> {
  const id = await ins("promotions", { org_id: a.orgId, ...PROMO_DEFAULTS, ...row }, String(row.name));
  for (const t of targets) {
    await ins(
      "promotion_targets",
      { org_id: a.orgId, promotion_id: id, product_id: t.product, section_id: t.section ?? null },
      "objetivo",
    );
  }
  return id;
}

async function dropPromo(...ids: string[]) {
  const res = await db().from("promotions").delete().in("id", ids);
  if (res.error) throw new Error(`borrar promoción: ${res.error.message}`);
}

const product = (name: string, cents: number) =>
  ins("products", { org_id: a.orgId, category_id: category, tax_id: iva, name, base_price_cents: cents, active: true }, name);

/** El caso de la spec §0: 3 pambazos verdes, 3 quesadillas verdes y un refresco. */
async function specOrder(client: SupabaseClient = a.client): Promise<Ord & { items: string[] }> {
  const o = await freshOrder(a, client);
  const l1 = await add(o, mk.pambazo, 3, [mk.rajas], client);
  const l2 = await add(o, mk.quesadilla, 3, [mk.chicharron], client);
  const l3 = await add(o, mk.refresco, 1, [], client);
  return Object.assign(o, { items: [l1.item_id, l2.item_id, l3.item_id] });
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Promos A ${run}`);
  b = await createOrgWithOwner(`Promos B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  cashier2 = await createOrgMember(a.orgId, "cashier");
  manager = await createOrgMember(a.orgId, "manager");
  userIds.push(cashier.userId, cashier2.userId, manager.userId);
  mk = await seedMaryKekasPromos(a.orgId);
  category = (await one(db().from("categories").select("id").eq("org_id", a.orgId).limit(1).single<{ id: string }>(), "categoría")).id;
  iva = (await one(db().from("taxes").select("id").eq("org_id", a.orgId).eq("name", "IVA 16 %").single<{ id: string }>(), "IVA")).id;
  taco = await product("Taco", 3000);
  pg = new Client({ connectionString: loadLocalEnv().dbUrl });
  await pg.connect();
}, 120_000);

afterAll(async () => {
  await pg?.end();
  await cleanup(orgIds, userIds);
});

// ---------------------------------------------------------------------------
// El cálculo
// ---------------------------------------------------------------------------

describe("promociones automáticas: el cálculo", () => {
  it("caso de la spec §0: 3 pambazos verdes (15000), 3 quesadillas verdes (12000) y un refresco (3500) dan gross 30500, 3x2 −5000, 3x$100 −2000, total 23500; con 10 % queda 21150", async () => {
    const o = await freshOrder(a);
    await pambazoVerde(o, 3);
    await quesaVerde(o, 3);
    const last = await add(o, mk.refresco);
    // Las funciones del 3A ya devuelven el total con las promociones.
    expect(last).toMatchObject({ gross_cents: 30500, discount_cents: 7000, total_cents: 23500 });

    const s = await check(o.orderId);
    expect(s.o).toMatchObject({ gross_cents: 30500, discount_cents: 7000, total_cents: 23500 });
    expect(s.promos.map((p) => [p.promotion_id, p.name_snapshot, p.amount_cents])).toEqual([
      [mk.promo3x2, "3x2 en pambazos tradicionales", 5000],
      [mk.promo3x100, "3x$100 en quesadillas sección verde", 2000],
    ]);
    for (const p of s.promos) {
      expect(p).toMatchObject({ percent_bps: null, value_cents: null, cap_cents: null, reason: null, created_by: null, authorized_by: null });
    }
    expect(s.lines.map((l) => l.discount_cents)).toEqual([5000, 2000, 0]);
    expect(s.lines.map((l) => l.tax_cents)).toEqual([
      lineTaxRef(10000, 1600, "rate"),
      lineTaxRef(10000, 1600, "rate"),
      lineTaxRef(3500, 1600, "rate"),
    ]);

    // El descuento manual va sobre gross − promociones (23500), no sobre gross.
    const out = await applyDiscountOk(o, "percent", 1000);
    expect(out).toMatchObject({ discount_cents: 9350, total_cents: 21150 });
    const t = await check(o.orderId);
    expect(t.disc).toMatchObject({ percent_bps: 1000, amount_cents: 2350 });
    expect(t.promoSum).toBe(7000);
    // Reparto del manual en proporción al neto de promociones de cada línea.
    expect(t.lines.map((l) => l.discount_cents)).toEqual([5000 + 1000, 2000 + 1000, 350]);
  });

  it("piezas repartidas en varias líneas y una línea con qty 3 dan lo mismo", async () => {
    const one3 = await freshOrder(a);
    await pambazoVerde(one3, 3);
    await quesaVerde(one3, 3);
    const split = await freshOrder(a);
    for (let i = 0; i < 3; i++) await pambazoVerde(split);
    await quesaVerde(split, 2);
    await quesaVerde(split, 1);

    const x = await check(one3.orderId);
    const y = await check(split.orderId);
    for (const s of [x, y]) {
      expect(s.o).toMatchObject({ gross_cents: 27000, discount_cents: 7000, total_cents: 20000 });
      expect(applied(s)).toEqual([
        [mk.promo3x2, 5000],
        [mk.promo3x100, 2000],
      ]);
    }
    // 3x2 en tres líneas iguales: la gratis es la última (empate por orden de alta).
    // 3x$100: los 2000 se reparten entre las piezas (667, 667, 666) y cada línea suma las suyas.
    expect(y.lines.map((l) => l.discount_cents)).toEqual([0, 0, 5000, 667 + 667, 666]);

    // Mezcla de precios: la pieza gratis es la más barata del grupo, esté en la línea que esté.
    const mixed = await freshOrder(a);
    await pambazoVerde(mixed); // 5000
    await pambazoRoja(mixed, 2); // 7000 × 2
    const m = await check(mixed.orderId);
    expect(m.o).toMatchObject({ gross_cents: 19000, discount_cents: 5000 });
    expect(m.lines.map((l) => l.discount_cents)).toEqual([5000, 0]);
  });

  it("con 4 piezas la cuarta paga normal; con 6 hay dos grupos", async () => {
    const o = await freshOrder(a);
    await pambazoRoja(o, 2); // 7000 × 2
    await pambazoVerde(o, 2); // 5000 × 2
    let s = await check(o.orderId);
    // Grupo: 7000, 7000, 5000 → gratis 5000. La cuarta (5000) no completa grupo.
    expect(s.o).toMatchObject({ gross_cents: 24000, discount_cents: 5000 });
    expect(s.lines.map((l) => l.discount_cents)).toEqual([0, 5000]);

    await pambazoVerde(o); // 5 piezas: sigue un solo grupo
    expect((await check(o.orderId)).o.discount_cents).toBe(5000);
    await pambazoVerde(o); // 6 piezas: 7000,7000,5000 | 5000,5000,5000
    s = await check(o.orderId);
    expect(s.o).toMatchObject({ gross_cents: 34000, discount_cents: 10000, total_cents: 24000 });
    expect(applied(s)).toEqual([[mk.promo3x2, 10000]]);
    // Piezas en orden: roja, roja, verde(l2) | verde(l2), verde(l3), verde(l4): gratis la 3.ª y la 6.ª.
    expect(s.lines.map((l) => l.discount_cents)).toEqual([0, 5000, 0, 5000]);

    // 3x$100 con 6 quesadillas verdes: dos grupos de 12000 → 4000; con 7, la séptima paga.
    const q = await freshOrder(a);
    await quesaVerde(q, 7);
    const t = await check(q.orderId);
    expect(t.o).toMatchObject({ gross_cents: 28000, discount_cents: 4000 });
  });

  it("el guisado extra y los complementos no entran en el precio promocionable", async () => {
    const o = await freshOrder(a);
    // Pieza: guisado verde 5000 + guisado extra 1500 + crema 800 = 7300.
    await add(o, mk.pambazo, 3, [mk.rajas, mk.extraRajas, mk.crema]);
    let s = await check(o.orderId);
    expect(s.o).toMatchObject({ gross_cents: 21900, discount_cents: 5000, total_cents: 16900 });
    // Quesadilla verde 4000 + extra 1000: tres valen 15000, pero la promoción cubre 12000 → −2000.
    await add(o, mk.quesadilla, 3, [mk.chicharron, mk.extraRajas]);
    s = await check(o.orderId);
    expect(s.o).toMatchObject({ gross_cents: 36900, discount_cents: 7000 });
    expect(s.lines.map((l) => l.discount_cents)).toEqual([5000, 2000]);

    // Precio base más guisado obligatorio: una torta de 3000 con guisado verde (1000) vale 4000
    // para la promoción; la crema (800) no cuenta.
    const torta = await product("Torta", 3000);
    const groups = await db().from("product_modifier_groups").select("group_id, sort_order").eq("product_id", mk.pambazo);
    for (const g of groups.data ?? []) {
      const res = await db().from("product_modifier_groups").insert({ org_id: a.orgId, product_id: torta, ...g });
      expect(res.error).toBeNull();
    }
    const guisado = (await one(db().from("modifiers").select("group_id").eq("id", mk.rajas).single<{ group_id: string }>(), "grupo")).group_id;
    for (const [section, price] of [
      [mk.sectionVerde, 1000],
      [mk.sectionRoja, 2000],
    ] as const) {
      const res = await db().from("section_prices").insert({ org_id: a.orgId, product_id: torta, group_id: guisado, section_id: section, price_cents: price });
      expect(res.error).toBeNull();
    }
    const twoForOne = await promo({ name: "2x1 en tortas", kind: "x_for_y", buy_qty: 2, pay_qty: 1 }, [{ product: torta }]);
    try {
      const p = await freshOrder(a);
      await add(p, torta, 1, [mk.tinga, mk.crema]); // 3000 + 2000 + 800
      await add(p, torta, 1, [mk.rajas, mk.crema]); // 3000 + 1000 + 800
      const u = await check(p.orderId);
      expect(u.o).toMatchObject({ gross_cents: 10600, discount_cents: 4000 });
      expect(u.lines.map((l) => l.discount_cents)).toEqual([0, 4000]);
    } finally {
      await dropPromo(twoForOne);
    }
  });

  it("n_for_price con suma menor que el precio no descuenta ni sube", async () => {
    const o = await freshOrder(a);
    await withPromo(mk.promo3x100, { price_cents: 13000 }, async () => {
      await quesaVerde(o, 3);
      const s = await check(o.orderId);
      expect(s.o).toMatchObject({ gross_cents: 12000, discount_cents: 0, total_cents: 12000 });
      expect(s.adjustments).toEqual([]);
    });
    // Precio igual a la suma: tampoco hay fila (una promoción aplicada siempre descuenta algo).
    await withPromo(mk.promo3x100, { price_cents: 12000 }, async () => {
      await recalcOrder(a.orgId, o);
      expect((await check(o.orderId)).adjustments).toEqual([]);
    });
    // Con su precio de siempre, al siguiente cambio de la cuenta aparece.
    await add(o, mk.refresco);
    expect((await check(o.orderId)).o).toMatchObject({ gross_cents: 15500, discount_cents: 2000 });

    // Gratis total (precio 0): descuenta todo el precio promocionable, nunca más.
    const free = await freshOrder(a);
    await withPromo(mk.promo3x100, { price_cents: 0 }, async () => {
      await add(free, mk.quesadilla, 3, [mk.chicharron, mk.crema]); // (4000 + 800) × 3
      const s = await check(free.orderId);
      expect(s.o).toMatchObject({ gross_cents: 14400, discount_cents: 12000, total_cents: 2400 });
    });
  });

  it("objetivo con sección: una pieza de otra sección no califica", async () => {
    const o = await freshOrder(a);
    await quesaVerde(o, 2);
    await quesaRoja(o); // 5000, sección roja
    let s = await check(o.orderId);
    expect(s.o).toMatchObject({ gross_cents: 13000, discount_cents: 0 });
    expect(s.adjustments).toEqual([]);

    await add(o, mk.quesadilla, 1, [mk.rajas]); // otra opción de la MISMA sección verde
    s = await check(o.orderId);
    expect(s.o).toMatchObject({ gross_cents: 17000, discount_cents: 2000 });
    expect(s.lines.map((l) => l.discount_cents)).toEqual([1334, 0, 666]);

    // El guisado EXTRA verde es de otra sección (otro grupo): no hace calificar a una roja.
    const p = await freshOrder(a);
    await add(p, mk.quesadilla, 3, [mk.tinga, mk.extraRajas]);
    expect((await check(p.orderId)).adjustments).toEqual([]);
    // Un producto que no es objetivo tampoco, aunque lleve el guisado verde.
    const q = await freshOrder(a);
    await pambazoVerde(q, 2);
    await quesaVerde(q, 2);
    expect((await check(q.orderId)).adjustments).toEqual([]);
  });

  it("dos promociones sobre el mismo producto: gana la de mayor priority; a igual prioridad, la de mayor descuento; las piezas sobrantes pasan a la siguiente", async () => {
    // Ids ordenados para que el desempate por id favorezca SIEMPRE a la perdedora.
    const [low, high] = [randomUUID(), randomUUID()].sort();
    const pairs = await promo({ id: low, name: "2x$50 en tacos", kind: "n_for_price", qty: 2, price_cents: 5000 }, [{ product: taco }]);
    const three = await promo({ id: high, name: "3x2 en tacos", kind: "x_for_y", buy_qty: 3, pay_qty: 2 }, [{ product: taco }]);
    try {
      // 4 tacos, misma prioridad. Sola, el 3x2 da 3000 y el 2x$50 da 2000: va primero el 3x2
      // (aunque su id sea mayor) y consume 3 piezas; con la que sobra el 2x$50 no arma grupo.
      const o = await freshOrder(a);
      const line = await add(o, taco, 4);
      let s = await check(o.orderId);
      expect(applied(s)).toEqual([[three, 3000]]);
      expect(s.o).toMatchObject({ gross_cents: 12000, discount_cents: 3000 });

      // 5 tacos: el 3x2 toma 3 y las 2 sobrantes pasan al 2x$50 (−1000).
      await add(o, taco);
      s = await check(o.orderId);
      expect(applied(s)).toEqual([
        [three, 3000],
        [pairs, 1000],
      ]);
      expect(s.o).toMatchObject({ gross_cents: 15000, discount_cents: 4000 });
      expect(s.lines.map((l) => l.discount_cents)).toEqual([3000 + 500, 500]);
      await removeItem(o, s.lines[1].id);

      // Con más prioridad, el 2x$50 va primero aunque dé menos: se lleva las 4 piezas.
      await patchPromo(pairs, { priority: 10 });
      await recalcOrder(a.orgId, o);
      s = await check(o.orderId);
      expect(applied(s)).toEqual([[pairs, 2000]]);
      expect(s.o).toMatchObject({ gross_cents: 12000, discount_cents: 2000 });
      expect(line.item_id).toBe(s.lines[0].id);

      // Prioridad negativa también ordena: ahora el 3x2 (0) va antes que el 2x$50 (−1).
      await patchPromo(pairs, { priority: -1 });
      await recalcOrder(a.orgId, o);
      expect(applied(await check(o.orderId))).toEqual([[three, 3000]]);

      // Empate total (misma prioridad y mismo descuento): decide el id menor.
      await patchPromo(pairs, { priority: 0, kind: "x_for_y", buy_qty: 3, pay_qty: 2, qty: null, price_cents: null });
      await recalcOrder(a.orgId, o);
      expect(applied(await check(o.orderId))).toEqual([[low, 3000]]);
    } finally {
      await dropPromo(pairs, three);
    }
  });

  it("la promoción aparece al agregar la tercera pieza y desaparece al quitarla o anularla", async () => {
    const o = await freshOrder(a);
    await pambazoVerde(o);
    await pambazoVerde(o);
    expect((await check(o.orderId)).adjustments).toEqual([]);

    const third = await pambazoVerde(o);
    expect(third).toMatchObject({ gross_cents: 15000, discount_cents: 5000, total_cents: 10000 });
    expect(applied(await check(o.orderId))).toEqual([[mk.promo3x2, 5000]]);

    const gone = await removeItem(o, third.item_id);
    expect(gone).toMatchObject({ gross_cents: 10000, discount_cents: 0, total_cents: 10000 });
    expect((await check(o.orderId)).adjustments).toEqual([]);

    // Líneas ya enviadas también reciben la promoción (su descuento e impuesto cambian).
    await send(o);
    const again = await pambazoVerde(o);
    let s = await check(o.orderId);
    expect(applied(s)).toEqual([[mk.promo3x2, 5000]]);
    expect(s.lines.map((l) => [l.discount_cents, l.sent_at !== null])).toEqual([
      [0, true],
      [0, true],
      [5000, false],
    ]);
    await send(o);
    expect((await check(o.orderId)).o.discount_cents).toBe(5000);

    // Anular una pieza enviada: la promoción desaparece; la anulada conserva sus valores.
    await voidItem(o, again.item_id);
    s = await check(o.orderId);
    expect(s.o).toMatchObject({ gross_cents: 10000, discount_cents: 0, total_cents: 10000 });
    expect(s.adjustments).toEqual([]);
    expect(s.all.find((l) => l.id === again.item_id)).toMatchObject({ status: "void", discount_cents: 5000, tax_cents: 0 });

    // Y vuelve con otra pieza; al cancelar la cuenta no queda ninguna fila de promoción.
    await pambazoRoja(o);
    s = await check(o.orderId);
    // Piezas: roja 7000, verde, verde → gratis la última verde.
    expect(s.lines.map((l) => l.discount_cents)).toEqual([0, 5000, 0]);
    await cancelOrder(o);
    s = await check(o.orderId);
    expect(s.o).toMatchObject({ status: "cancelled", gross_cents: 0, discount_cents: 0, total_cents: 0 });
    expect(s.adjustments).toEqual([]);
  });

  it("promoción inactiva no aplica", async () => {
    const o = await freshOrder(a);
    await withPromo(mk.promo3x2, { active: false }, async () => {
      await pambazoVerde(o, 3);
      await quesaVerde(o, 3);
      const s = await check(o.orderId);
      expect(applied(s)).toEqual([[mk.promo3x100, 2000]]);
      expect(s.o).toMatchObject({ gross_cents: 27000, discount_cents: 2000 });
    });
    // Reactivada, vale en el siguiente cambio de la cuenta; y desactivarla la quita igual.
    await add(o, mk.refresco);
    expect((await check(o.orderId)).o.discount_cents).toBe(7000);
    await withPromo(mk.promo3x100, { active: false }, async () => {
      await recalcOrder(a.orgId, o);
      expect(applied(await check(o.orderId))).toEqual([[mk.promo3x2, 5000]]);
    });
  });

  it("borrar la promoción del catálogo no rompe la cuenta", async () => {
    const gone = await promo({ name: "3x2 en tacos (efímera)", kind: "x_for_y", buy_qty: 3, pay_qty: 2 }, [{ product: taco }]);
    const o = await freshOrder(a);
    await add(o, taco, 3);
    const cancelled = await freshOrder(a);
    await add(cancelled, taco, 3);
    await removePromoOk(cancelled, gone);
    await cancelOrder(cancelled);
    expect(applied(await check(o.orderId))).toEqual([[gone, 3000]]);

    await dropPromo(gone);
    // La fila aplicada sigue ahí (referencia histórica sin clave foránea) y la cuenta cuadra.
    let s = await check(o.orderId);
    expect(s.promos.map((p) => [p.promotion_id, p.name_snapshot, p.amount_cents])).toEqual([[gone, "3x2 en tacos (efímera)", 3000]]);
    const other = await freshOrder(a);
    // En el siguiente cambio de la cuenta ya no se evalúa: desaparece sola.
    await add(o, taco);
    s = await check(o.orderId);
    expect(s.o).toMatchObject({ gross_cents: 12000, discount_cents: 0, total_cents: 12000 });
    expect(s.adjustments).toEqual([]);
    // La cuenta cancelada conserva su fila `promotion_removed` de la promoción borrada.
    expect((await adjustmentsOf(cancelled.orderId)).map((x) => [x.kind, x.promotion_id])).toEqual([["promotion_removed", gone]]);
    // En una cuenta nueva la promoción borrada ya no existe: nada que quitar.
    await add(other, taco, 3);
    expect((await check(other.orderId)).adjustments).toEqual([]);
    expect((await removePromoRaw(a.client, other, gone, "Motivo")).error?.message).toBe("conflict");
  });

  it("cuentas al azar contra el motor de referencia: cinco promociones que compiten y no se pierde un centavo", async () => {
    const [idA, idB, idC] = [randomUUID(), randomUUID(), randomUUID()].sort();
    const pair = await promo({ id: idB, name: "2x$90 en pambazos", kind: "n_for_price", qty: 2, price_cents: 9000 }, [{ product: mk.pambazo }]);
    const rojas = await promo({ id: idA, name: "2x1 en quesadillas rojas", kind: "x_for_y", buy_qty: 2, pay_qty: 1, priority: 1 }, [
      { product: mk.quesadilla, section: mk.sectionRoja },
    ]);
    const four = await promo({ id: idC, name: "4x$150 en todo", kind: "n_for_price", qty: 4, price_cents: 15000 }, [
      { product: mk.pambazo },
      { product: mk.quesadilla },
    ]);
    const promos: RefPromo[] = [
      { id: mk.promo3x2, kind: "x_for_y", buy: 3, pay: 2, priority: 0, elig: (l) => l.product === mk.pambazo },
      { id: mk.promo3x100, kind: "n_for_price", qty: 3, price: 10000, priority: 0, elig: (l) => l.product === mk.quesadilla && l.section === mk.sectionVerde },
      { id: pair, kind: "n_for_price", qty: 2, price: 9000, priority: 0, elig: (l) => l.product === mk.pambazo },
      { id: rojas, kind: "x_for_y", buy: 2, pay: 1, priority: 1, elig: (l) => l.product === mk.quesadilla && l.section === mk.sectionRoja },
      { id: four, kind: "n_for_price", qty: 4, price: 15000, priority: 0, elig: (l) => l.product === mk.pambazo || l.product === mk.quesadilla },
    ];
    let seed = 20261113;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    try {
      // Sonda más larga a mano: PROMO_PROBE_ROUNDS=80 npx vitest run tests/db/orders_promotions.test.ts
      for (let round = 0; round < Number(process.env.PROMO_PROBE_ROUNDS ?? 8); round++) {
        const o = await freshOrder(a);
        const lines: RefLine[] = [];
        const count = 2 + rnd(5);
        for (let i = 0; i < count; i++) {
          const kind = rnd(5);
          const qty = 1 + rnd(4);
          const extras = [...(rnd(3) === 0 ? [mk.extraRajas] : []), ...(rnd(3) === 0 ? [mk.crema] : [])];
          if (kind === 4) {
            await add(o, mk.refresco, qty);
            lines.push({ product: mk.refresco, section: null, unit: 3500, qty });
          } else {
            const isPambazo = kind < 2;
            const verde = kind % 2 === 0;
            const unit = isPambazo ? (verde ? 5000 : 7000) : verde ? 4000 : 5000;
            const prod = isPambazo ? mk.pambazo : mk.quesadilla;
            await add(o, prod, qty, [verde ? mk.rajas : mk.tinga, ...extras]);
            lines.push({ product: prod, section: verde ? mk.sectionVerde : mk.sectionRoja, unit, qty });
          }
          // Cada cambio de la cuenta deja el resultado del motor completo.
          const want = promosRef(lines, promos);
          const s = await check(o.orderId, `ronda ${round}, línea ${i}`);
          expect(s.lines.map((l) => l.discount_cents), `ronda ${round}, línea ${i}: ${JSON.stringify(lines)}`).toEqual(want.parts);
          expect(Object.fromEntries(applied(s) as [string, number][])).toEqual(want.amounts);
        }
        // Con un descuento manual encima: el reparto va sobre el neto de promociones de cada línea.
        const want = promosRef(lines, promos);
        const s0 = await check(o.orderId);
        const base = s0.o.gross_cents - s0.promoSum;
        if (base > 0) {
          const bps = 1 + rnd(10000);
          const manual = Number((B(base) * B(bps) + B(5000)) / B(10000));
          if (manual > 0) {
            await applyDiscountOk(o, "percent", bps);
            const s = await check(o.orderId, `ronda ${round} con ${bps} bps`);
            const manualParts = prorateRef(manual, s.lines.map((l, i) => l.line_total_cents - want.parts[i]));
            expect(s.lines.map((l) => l.discount_cents)).toEqual(want.parts.map((p, i) => p + manualParts[i]));
            expect(s.disc!.amount_cents).toBe(manual);
          }
        }
      }
    } finally {
      await dropPromo(pair, rojas, four);
    }
  }, 900_000);
});

// ---------------------------------------------------------------------------
// Vigencia: día, horario y fechas en la zona de la sucursal, por línea
// ---------------------------------------------------------------------------

describe("vigencia por línea, según la hora en que se agregó y en la zona de la sucursal", () => {
  it("día fuera de days_of_week, hora fuera de horario y fecha fuera de vigencia no aplican", async () => {
    const o = await freshOrder(a);
    const l = (await pambazoVerde(o, 3)).item_id;
    expect((await check(o.orderId)).o.discount_cents).toBe(5000);

    // Solo miércoles (3): miércoles a mediodía sí; jueves no.
    await withPromo(mk.promo3x2, { days_of_week: [3] }, async () => {
      expect((await at(o, [l], WED_1200)).o.discount_cents).toBe(5000);
      expect((await at(o, [l], THU_0000)).adjustments).toEqual([]);
    });
    // Todos los días menos miércoles.
    await withPromo(mk.promo3x2, { days_of_week: [1, 2, 4, 5, 6, 7] }, async () => {
      expect((await at(o, [l], WED_1200)).adjustments).toEqual([]);
    });
    // Horario de 18:00 a 22:00: a mediodía no.
    await withPromo(mk.promo3x2, { time_from: "18:00", time_to: "22:00" }, async () => {
      expect((await at(o, [l], WED_1200)).adjustments).toEqual([]);
    });
    // Vigencia que ya terminó y vigencia que aún no empieza.
    await withPromo(mk.promo3x2, { valid_to: "2026-11-10" }, async () => {
      expect((await at(o, [l], WED_1200)).adjustments).toEqual([]);
    });
    await withPromo(mk.promo3x2, { valid_from: "2026-11-12" }, async () => {
      expect((await at(o, [l], WED_1200)).adjustments).toEqual([]);
    });
    // Sin restricciones vuelve.
    expect((await at(o, [l], WED_1200)).o.discount_cents).toBe(5000);
  });

  it("línea agregada a las 23:59 de un día válido conserva la promoción y la de las 00:00 del siguiente no (zona America/Cancun, no UTC)", async () => {
    await withPromo(mk.promo3x2, { days_of_week: [3] }, async () => {
      const o = await freshOrder(a);
      const l = (await pambazoVerde(o, 3)).item_id;
      // 23:59 del miércoles en Cancún (en UTC ya es jueves 04:59): vale.
      let s = await at(o, [l], WED_2359);
      expect(applied(s)).toEqual([[mk.promo3x2, 5000]]);
      // Un minuto después es jueves en Cancún: no vale.
      expect((await at(o, [l], THU_0000)).adjustments).toEqual([]);
      // Martes 21:00 en Cancún (en UTC ya es miércoles 02:00): no vale.
      expect((await at(o, [l], TUE_2100)).adjustments).toEqual([]);

      // La hora de COBRAR no importa: lo pedido el miércoles la conserva aunque la cuenta
      // cambie después (aquí, hoy, sea el día que sea).
      s = await at(o, [l], WED_2359);
      await add(o, mk.refresco);
      expect(applied(await check(o.orderId))).toEqual([[mk.promo3x2, 5000]]);

      // Por línea: dos piezas del miércoles y una del jueves no arman grupo; con otra del
      // miércoles sí, y la del jueves paga completa.
      const p = await freshOrder(a);
      const w1 = (await pambazoVerde(p)).item_id;
      const w2 = (await pambazoVerde(p)).item_id;
      const th = (await pambazoVerde(p)).item_id;
      await setItemsCreatedAt(pg, [w1], WED_2359);
      await setItemsCreatedAt(pg, [w2], "2026-11-12T04:59:30Z"); // 23:59:30 del miércoles
      expect((await at(p, [th], THU_0000)).adjustments).toEqual([]);
      const w3 = (await pambazoRoja(p)).item_id;
      s = await at(p, [w3], WED_1200);
      expect(s.o).toMatchObject({ gross_cents: 22000, discount_cents: 5000 });
      const byId = Object.fromEntries(s.lines.map((x) => [x.id, x.discount_cents]));
      // Piezas vigentes: roja 7000 (w3), verde w1, verde w2 (orden de alta: w3, w1, w2) → gratis w2.
      expect([byId[w1], byId[w2], byId[th], byId[w3]]).toEqual([0, 5000, 0, 0]);

      // La zona es la de la SUCURSAL: con la sucursal en UTC, las mismas horas dan lo contrario.
      const u = await freshOrder(a);
      const ul = (await pambazoVerde(u, 3)).item_id;
      const tz = await db().from("branches").update({ timezone: "UTC" }).eq("id", u.branch);
      expect(tz.error).toBeNull();
      expect((await at(u, [ul], WED_2359)).adjustments).toEqual([]);
      expect((await at(u, [ul], TUE_2100)).o.discount_cents).toBe(5000);
      // Y con Tokio (UTC+9) el martes 21:00 de Cancún ya es miércoles 11:00.
      await db().from("branches").update({ timezone: "Asia/Tokyo" }).eq("id", u.branch);
      expect((await at(u, [ul], TUE_2100)).o.discount_cents).toBe(5000);
      expect((await at(u, [ul], WED_2359)).adjustments).toEqual([]); // jueves 13:59 en Tokio
    });
  });

  it("time_to es exclusivo y valid_to inclusivo", async () => {
    const o = await freshOrder(a);
    const l = (await pambazoVerde(o, 3)).item_id;
    await withPromo(mk.promo3x2, { time_from: "18:00", time_to: "22:00" }, async () => {
      // Hora local = UTC − 5.
      expect((await at(o, [l], "2026-11-11T22:59:59.999Z")).adjustments).toEqual([]); // 17:59:59.999
      expect((await at(o, [l], "2026-11-11T23:00:00Z")).o.discount_cents).toBe(5000); // 18:00 (inclusive)
      expect((await at(o, [l], "2026-11-12T02:59:59.999Z")).o.discount_cents).toBe(5000); // 21:59:59.999
      expect((await at(o, [l], "2026-11-12T03:00:00Z")).adjustments).toEqual([]); // 22:00 (exclusivo)
    });
    await withPromo(mk.promo3x2, { valid_from: "2026-11-10", valid_to: "2026-11-11" }, async () => {
      expect((await at(o, [l], "2026-11-10T04:59:59Z")).adjustments).toEqual([]); // día 9, 23:59:59
      expect((await at(o, [l], "2026-11-10T05:00:00Z")).o.discount_cents).toBe(5000); // día 10, 00:00
      expect((await at(o, [l], WED_2359)).o.discount_cents).toBe(5000); // día 11, 23:59 (inclusive)
      expect((await at(o, [l], THU_0000)).adjustments).toEqual([]); // día 12, 00:00
    });
    // Un solo extremo también vale.
    await withPromo(mk.promo3x2, { valid_to: "2026-11-11" }, async () => {
      expect((await at(o, [l], WED_2359)).o.discount_cents).toBe(5000);
      expect((await at(o, [l], THU_0000)).adjustments).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------
// remove_promotion
// ---------------------------------------------------------------------------

describe("remove_promotion", () => {
  it("remove_promotion con permiso la quita, deja fila promotion_removed y no vuelve al agregar más piezas", async () => {
    const o = await specOrder();
    const res = await removePromoRaw(manager.client, o, mk.promo3x2, "  No la quiso ");
    expect(res.error).toBeNull();
    const net = 30500 - 2000;
    expect(res.data).toEqual({
      version: o.version + 1,
      discount_cents: 2000,
      total_cents: net,
      tax_cents: lineTaxRef(15000, 1600, "rate") + lineTaxRef(10000, 1600, "rate") + lineTaxRef(3500, 1600, "rate"),
      subtotal_cents: net - (lineTaxRef(15000, 1600, "rate") + lineTaxRef(10000, 1600, "rate") + lineTaxRef(3500, 1600, "rate")),
    });
    o.version += 1;
    let s = await check(o.orderId);
    expect(applied(s)).toEqual([[mk.promo3x100, 2000]]);
    expect(s.removed).toHaveLength(1);
    expect(s.removed[0]).toMatchObject({
      promotion_id: mk.promo3x2,
      name_snapshot: "3x2 en pambazos tradicionales",
      amount_cents: 0,
      reason: "No la quiso",
      created_by: manager.membershipId,
      authorized_by: null,
      percent_bps: null,
      value_cents: null,
      cap_cents: null,
    });
    expect(s.lines.map((l) => l.discount_cents)).toEqual([0, 2000, 0]);

    // No vuelve aunque se agreguen más pambazos; la otra sigue viva.
    await pambazoVerde(o, 3);
    await quesaVerde(o, 3);
    s = await check(o.orderId);
    expect(applied(s)).toEqual([[mk.promo3x100, 4000]]);
    expect(s.o).toMatchObject({ gross_cents: 57500, discount_cents: 4000 });

    // Quitar la otra también (el dueño); quedan dos filas `promotion_removed` y ningún descuento.
    const out = await removePromoOk(o, mk.promo3x100);
    expect(out).toMatchObject({ discount_cents: 0, total_cents: 57500 });
    s = await check(o.orderId);
    expect(s.promos).toEqual([]);
    expect(s.removed.map((r) => r.promotion_id).sort()).toEqual([mk.promo3x2, mk.promo3x100].sort());
    // Otra cuenta no se entera.
    expect((await check((await specOrder()).orderId)).o.discount_cents).toBe(7000);
  });

  it("al quitar una promoción sus piezas quedan libres para la siguiente", async () => {
    const [low, high] = [randomUUID(), randomUUID()].sort();
    const three = await promo({ id: low, name: "3x2 en tacos", kind: "x_for_y", buy_qty: 3, pay_qty: 2 }, [{ product: taco }]);
    const pairs = await promo({ id: high, name: "2x$50 en tacos", kind: "n_for_price", qty: 2, price_cents: 5000 }, [{ product: taco }]);
    try {
      const o = await freshOrder(a);
      await add(o, taco, 4);
      expect(applied(await check(o.orderId))).toEqual([[three, 3000]]);
      const out = await removePromoOk(o, three);
      expect(out).toMatchObject({ discount_cents: 2000, total_cents: 10000 });
      expect(applied(await check(o.orderId))).toEqual([[pairs, 2000]]);
    } finally {
      await dropPromo(three, pairs);
    }
  });

  it("sin permiso y sin comprobante: forbidden; con comprobante de otro importe: forbidden sin gastarlo", async () => {
    const o = await specOrder(cashier.client);
    const reason = "El cliente no la quiso";

    const bare = await removePromoRaw(cashier.client, o, mk.promo3x2, reason);
    expect(bare.error?.message).toBe("forbidden");
    expect(bare.error?.code).toBe("42501");

    const mkReceipt = (over: { permission?: string; subject?: string; version?: number | null; reason?: string | null; amount?: number | null; requester?: string }) =>
      receipt(
        a,
        over.permission ?? "promotion.remove",
        over.subject ?? o.orderId,
        over.version === undefined ? o.version : over.version,
        over.reason === undefined ? reason : over.reason,
        over.amount === undefined ? 5000 : over.amount,
        over.requester ?? cashier.membershipId,
      );
    const other = await specOrder(cashier.client);
    const wrong: Record<string, string> = {
      "otro importe": await mkReceipt({ amount: 4999 }),
      "importe de la otra promoción": await mkReceipt({ amount: 2000 }),
      "importe de todas": await mkReceipt({ amount: 7000 }),
      "sin importe": await mkReceipt({ amount: null }),
      "otro motivo": await mkReceipt({ reason: "Cortesía" }),
      "sin motivo": await mkReceipt({ reason: null }),
      "otra versión": await mkReceipt({ version: o.version - 1 }),
      "sin versión": await mkReceipt({ version: null }),
      "permiso de descuento": await mkReceipt({ permission: "discount.apply" }),
      "permiso de anulación": await mkReceipt({ permission: "sale.cancel" }),
      "otra cuenta": await mkReceipt({ subject: other.orderId }),
      "sujeto = la promoción": await mkReceipt({ subject: mk.promo3x2 }),
      "pedido por otro cajero": await mkReceipt({ requester: cashier2.membershipId }),
    };
    for (const [what, id] of Object.entries(wrong)) {
      const res = await removePromoRaw(cashier.client, o, mk.promo3x2, reason, id);
      expect(res.error?.message, what).toBe("forbidden");
      expect(res.error?.code, what).toBe("42501");
      expect(await usedAt(id), `${what}: sigue sin gastar`).toBeNull();
    }
    expect((await removePromoRaw(cashier.client, o, mk.promo3x2, reason, randomUUID())).error?.message).toBe("forbidden");
    // El comprobante bueno del 3x2 (5000) no sirve para quitar el 3x$100 (2000).
    const good = await mkReceipt({});
    expect((await removePromoRaw(cashier.client, o, mk.promo3x100, reason, good)).error?.message).toBe("forbidden");
    // Ni para una promoción que no está aplicada: conflict, sin gastarlo.
    expect((await removePromoRaw(cashier.client, o, randomUUID(), reason, good)).error?.message).toBe("conflict");
    expect(await usedAt(good)).toBeNull();
    // Nada de lo anterior tocó la cuenta.
    let s = await check(o.orderId);
    expect(s.o).toMatchObject({ version: o.version, discount_cents: 7000 });
    expect(s.removed).toEqual([]);

    // Con el importe exacto de ESA promoción en la cuenta se quita, y guarda autor y autorizador.
    const res = await removePromoRaw(cashier.client, o, mk.promo3x2, ` ${reason}  `, good);
    expect(res.error).toBeNull();
    expect(res.data).toMatchObject({ version: o.version + 1, discount_cents: 2000, total_cents: 28500 });
    o.version += 1;
    expect(await usedAt(good)).not.toBeNull();
    s = await check(o.orderId);
    expect(s.removed[0]).toMatchObject({ promotion_id: mk.promo3x2, reason, created_by: cashier.membershipId, authorized_by: a.membershipId });
    // Gastado: no sirve otra vez.
    expect((await removePromoRaw(cashier.client, o, mk.promo3x100, reason, good)).error?.message).toBe("forbidden");
    // Quien tiene el permiso no gasta un comprobante aunque lo mande.
    const spare = await receipt(a, "promotion.remove", o.orderId, o.version, reason, 2000, manager.membershipId);
    expect((await removePromoRaw(manager.client, o, mk.promo3x100, reason, spare)).error).toBeNull();
    expect(await usedAt(spare)).toBeNull();
  });

  it("quitar una promoción no aplicada: conflict", async () => {
    const o = await specOrder();
    await removePromoOk(o, mk.promo3x2);
    for (const [what, id] of [
      ["ya quitada", mk.promo3x2],
      ["inexistente", randomUUID()],
    ] as const) {
      const res = await removePromoRaw(a.client, o, id, "Motivo");
      expect(res.error?.message, what).toBe("conflict");
      expect(res.error?.code, what).toBe("P0001");
    }
    // Existe en el catálogo pero no aplica en esta cuenta (solo dos piezas).
    const p = await freshOrder(a);
    await pambazoVerde(p, 2);
    expect((await removePromoRaw(a.client, p, mk.promo3x2, "Motivo")).error?.message).toBe("conflict");
    expect((await orderRow(o.orderId)).version).toBe(o.version);
    expect((await check(p.orderId)).adjustments).toEqual([]);
  });

  it("petición mal formada: invalid; versión vieja: stale; cuenta cancelada: conflict; turno cerrado: no_open_shift", async () => {
    const o = await specOrder();
    const bad: [string | null, string | null, Record<string, unknown>][] = [
      [null, "Motivo", {}],
      [mk.promo3x2, null, {}],
      [mk.promo3x2, "", {}],
      [mk.promo3x2, "   ", {}],
      [mk.promo3x2, "x".repeat(201), {}],
      [mk.promo3x2, "Motivo", { p_expected_version: null }],
    ];
    for (const [id, reason, over] of bad) {
      const res = await removePromoRaw(a.client, o, id, reason, null, over);
      expect(res.error?.message, JSON.stringify([id, reason, over])).toBe("invalid");
      expect(res.error?.code).toBe("P0001");
    }
    for (const v of [o.version - 1, o.version + 1]) {
      expect((await removePromoRaw(a.client, o, mk.promo3x2, "Motivo", null, { p_expected_version: v })).error?.message).toBe("stale");
    }
    // Un comprobante bueno no se gasta en una llamada stale.
    const c = await specOrder(cashier.client);
    const id = await receipt(a, "promotion.remove", c.orderId, c.version, "Motivo", 5000, cashier.membershipId);
    await addOk(a.orgId, a.client, { orderId: c.orderId, version: c.version }, mk.refresco, 1, []);
    expect((await removePromoRaw(cashier.client, c, mk.promo3x2, "Motivo", id)).error?.message).toBe("stale");
    c.version += 1;
    expect((await removePromoRaw(cashier.client, c, mk.promo3x2, "Motivo", id)).error?.message).toBe("forbidden");
    expect(await usedAt(id)).toBeNull();

    // Motivo de exactamente 200 caracteres: entra.
    expect((await removePromoRaw(a.client, o, mk.promo3x2, "y".repeat(200))).error).toBeNull();
    o.version += 1;

    // Turno cerrado con la cuenta abierta (solo alcanzable con el rol de servicio).
    const closed = await db()
      .from("shifts")
      .update({ status: "closed", closed_by: a.membershipId, closed_at: new Date().toISOString(), expected_cash_cents: 0, counted_cash_cents: 0, difference_cents: 0, expected_card_cents: 0, counted_card_cents: 0, difference_card_cents: 0, expected_transfer_cents: 0, counted_transfer_cents: 0, difference_transfer_cents: 0, tips_cents: 0 })
      .eq("id", o.shift);
    expect(closed.error).toBeNull();
    const late = await removePromoRaw(a.client, o, mk.promo3x100, "Motivo");
    expect(late.error?.message).toBe("no_open_shift");
    expect(late.error?.code).toBe("P0001");

    const x = await specOrder();
    await cancelOrder(x);
    const res = await removePromoRaw(a.client, x, mk.promo3x2, "Motivo");
    expect(res.error?.message).toBe("conflict");
    expect((await check(o.orderId)).o.version).toBe(o.version);
  });

  it("otra sucursal: not_found", async () => {
    const o = await specOrder();
    const elsewhere = await freshOrder(a); // otra sucursal del mismo negocio, con su turno
    const id = await receipt(a, "promotion.remove", o.orderId, o.version, "Motivo", 5000, cashier.membershipId);
    for (const [what, res] of [
      ["otra sucursal", await removePromoRaw(a.client, o, mk.promo3x2, "Motivo", null, { p_branch: elsewhere.branch })],
      ["otra sucursal con comprobante", await removePromoRaw(cashier.client, o, mk.promo3x2, "Motivo", id, { p_branch: elsewhere.branch })],
      ["cuenta inexistente", await removePromoRaw(a.client, o, mk.promo3x2, "Motivo", null, { p_order: randomUUID() })],
    ] as const) {
      expect(res.error?.message, what).toBe("not_found");
      expect(res.error?.code, what).toBe("P0001");
    }
    expect(await usedAt(id)).toBeNull();
    // Sucursal de otro negocio, nula o inexistente: forbidden.
    for (const branch of [b.branchId, null, randomUUID()]) {
      expect((await removePromoRaw(a.client, o, mk.promo3x2, "Motivo", null, { p_branch: branch })).error?.code).toBe("42501");
    }
    expect((await check(o.orderId)).o).toMatchObject({ version: o.version, discount_cents: 7000 });
  });

  it("otro negocio y rol de servicio: forbidden", async () => {
    const o = await specOrder();
    for (const over of [{}, { p_org: b.orgId }, { p_org: b.orgId, p_branch: b.branchId }]) {
      const res = await removePromoRaw(b.client, o, mk.promo3x2, "Motivo", null, over);
      const expected = "p_branch" in over ? ["not_found", "P0001"] : ["forbidden", "42501"];
      expect([res.error?.message, res.error?.code], JSON.stringify(over)).toEqual(expected);
    }
    expect((await removePromoRaw(a.client, o, mk.promo3x2, "Motivo", null, { p_org: b.orgId })).error?.code).toBe("42501");
    // Un comprobante del negocio B no sirve en A.
    const idB = await receipt(b, "promotion.remove", o.orderId, o.version, "Motivo", 5000);
    expect((await removePromoRaw(cashier.client, o, mk.promo3x2, "Motivo", idB)).error?.message).toBe("forbidden");
    expect(await usedAt(idB)).toBeNull();
    // El rol de servicio no es una membresía.
    expect((await removePromoRaw(db(), o, mk.promo3x2, "Motivo")).error?.code).toBe("42501");
    expect((await check(o.orderId)).o).toMatchObject({ version: o.version, discount_cents: 7000 });
  });

  it("dos cambios simultáneos con la misma versión: uno gana y el otro es stale", async () => {
    for (let round = 0; round < 3; round++) {
      const o = await specOrder();
      const [x, y] = await Promise.all([
        removePromoRaw(a.client, o, mk.promo3x2, "Uno"),
        removePromoRaw(manager.client, o, mk.promo3x100, "Dos"),
      ]);
      const results = [x, y];
      expect(results.filter((r) => !r.error)).toHaveLength(1);
      expect(results.filter((r) => r.error).map((r) => r.error!.message)).toEqual(["stale"]);
      const s = await check(o.orderId, `ronda ${round}`);
      expect(s.o.version).toBe(o.version + 1);
      expect(s.removed).toHaveLength(1);
    }
  });
});

// ---------------------------------------------------------------------------
// Descuento manual y privilegios
// ---------------------------------------------------------------------------

describe("promociones con descuento manual, y privilegios", () => {
  it("el descuento manual se calcula sobre gross − promociones", async () => {
    const o = await specOrder();
    // Monto fijo mayor que gross − promociones (23500): invalid aunque quepa en gross (30500).
    const over = await a.client.rpc("apply_discount", {
      p_org: a.orgId, p_branch: o.branch, p_order: o.orderId, p_expected_version: o.version,
      p_kind: "amount", p_value: 23501, p_reason: "De más", p_authorization: null,
    });
    expect(over.error?.message).toBe("invalid");
    expect((await applyDiscountOk(o, "amount", 23500, "Todo")).total_cents).toBe(0);
    let s = await check(o.orderId);
    expect(s.lines.map((l) => l.discount_cents)).toEqual([15000, 12000, 3500]);

    // Con comprobante: el importe que ve el gerente es el 10 % de 23500, no de 30500.
    const c = await specOrder(cashier.client);
    const args = (authorization: string) => ({
      p_org: a.orgId, p_branch: c.branch, p_order: c.orderId, p_expected_version: c.version,
      p_kind: "percent", p_value: 1000, p_reason: "Motivo", p_authorization: authorization,
    });
    const onGross = await receipt(a, "discount.apply", c.orderId, c.version, "Motivo", 3050, cashier.membershipId);
    expect((await cashier.client.rpc("apply_discount", args(onGross))).error?.message).toBe("forbidden");
    expect(await usedAt(onGross)).toBeNull();
    const onNet = await receipt(a, "discount.apply", c.orderId, c.version, "Motivo", 2350, cashier.membershipId);
    const ok = await cashier.client.rpc("apply_discount", args(onNet));
    expect(ok.error).toBeNull();
    expect(ok.data).toMatchObject({ discount_cents: 9350, total_cents: 21150 });
    c.version += 1;

    // Quitar una promoción sube la base: el porcentaje autorizado con comprobante NO crece
    // por encima de lo que vio el gerente (tope 2350), aunque el 10 % de 28500 sea 2850.
    await removePromoOk(c, mk.promo3x2);
    s = await check(c.orderId);
    expect(s.disc).toMatchObject({ percent_bps: 1000, cap_cents: 2350, amount_cents: 2350 });
    expect(s.o).toMatchObject({ gross_cents: 30500, discount_cents: 2000 + 2350 });
    // Sin comprobante (permiso propio) el porcentaje sí sigue a la base.
    await removePromoOk(o, mk.promo3x100);
    await applyDiscountOk(o, "percent", 1000);
    await removePromoOk(o, mk.promo3x2);
    expect((await check(o.orderId)).disc).toMatchObject({ percent_bps: 1000, cap_cents: null, amount_cents: 3050 });
  });

  it("remove_promotion es pública y el motor es interno: authenticated no ejecuta _promotion_eval ni _recalc_order", async () => {
    const { rows } = await pg.query<{ proname: string; auth: boolean; anon: boolean; definer: boolean; path: string | null }>(`
      select p.proname,
             has_function_privilege('authenticated', p.oid, 'execute') as auth,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             p.prosecdef as definer,
             (select c from unnest(p.proconfig) c where c like 'search_path=%') as path
        from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname in ('remove_promotion', '_promotion_eval', '_recalc_order', 'apply_discount')
       order by 1`);
    expect(rows).toEqual([
      { proname: "_promotion_eval", auth: false, anon: false, definer: false, path: 'search_path=""' },
      { proname: "_recalc_order", auth: false, anon: false, definer: true, path: 'search_path=""' },
      { proname: "apply_discount", auth: true, anon: false, definer: true, path: 'search_path=""' },
      { proname: "remove_promotion", auth: true, anon: false, definer: true, path: 'search_path=""' },
    ]);
    const o = await specOrder();
    expect((await a.client.rpc("_recalc_order", { p_org: a.orgId, p_order: o.orderId, p_version: o.version })).error).not.toBeNull();
    // Nadie escribe filas de promoción a mano.
    const insert = await a.client.from("order_adjustments").insert({
      org_id: a.orgId, order_id: o.orderId, kind: "promotion", promotion_id: mk.promo3x2, name_snapshot: "3x2", amount_cents: 15000,
    });
    expect(insert.error?.code).toBe("42501");
    // Y una fila de promoción metida con el rol de servicio no sobrevive al siguiente recálculo.
    const fake = await ins(
      "order_adjustments",
      { org_id: a.orgId, order_id: o.orderId, kind: "promotion", promotion_id: randomUUID(), name_snapshot: "Falsa", amount_cents: 9999 },
      "promoción falsa",
    );
    await add(o, mk.refresco);
    const s = await check(o.orderId);
    expect(s.adjustments.some((x) => x.id === fake)).toBe(false);
    expect(applied(s)).toEqual([
      [mk.promo3x2, 5000],
      [mk.promo3x100, 2000],
    ]);
  });

  it("_promotion_eval: grupos de corrido, de mayor a menor, y solo consume los grupos que descuentan", async () => {
    const ev = async (kind: string, buy: number | null, pay: number | null, qty: number | null, price: number | null, units: number[], avail: number[]) => {
      const { rows } = await pg.query<{ o_parts: string[]; o_used: number[] }>(
        "select o_parts, o_used from public._promotion_eval($1, $2, $3, $4, $5, $6::bigint[], $7::integer[])",
        [kind, buy, pay, qty, price, units, avail],
      );
      return [rows[0].o_parts.map(Number), rows[0].o_used];
    };
    // 3x2: 7000,7000,5000 | 5000 sobra.
    expect(await ev("x_for_y", 3, 2, null, null, [5000, 7000], [2, 2])).toEqual([[5000, 0], [1, 2]]);
    // 4x2: dos gratis por grupo, las dos más baratas.
    expect(await ev("x_for_y", 4, 2, null, null, [100, 300, 200], [1, 2, 1])).toEqual([[100, 0, 200], [1, 2, 1]]);
    // Líneas no disponibles (0) no participan.
    expect(await ev("x_for_y", 3, 2, null, null, [5000, 7000, 100], [2, 2, 0])).toEqual([[5000, 0, 0], [1, 2, 0]]);
    // n_for_price: 3 por 10000 con 4000,4000,4000 → 667,667,666 (mayor residuo, empate por orden).
    expect(await ev("n_for_price", null, null, 3, 10000, [4000, 4000, 4000], [1, 1, 1])).toEqual([[667, 667, 666], [1, 1, 1]]);
    // Segundo grupo más barato que el precio: no descuenta NI consume sus piezas.
    expect(await ev("n_for_price", null, null, 2, 5000, [3000, 2000], [2, 2])).toEqual([[1000, 0], [2, 0]]);
    // Piezas de precio 0 gratis: el grupo no descuenta nada y no se consume.
    expect(await ev("x_for_y", 2, 1, null, null, [0], [2])).toEqual([[0], [0]]);
    // Sin líneas.
    expect(await ev("x_for_y", 3, 2, null, null, [], [])).toEqual([[], []]);
    // Entradas sin sentido: invalid.
    for (const bad of [
      ["otro", 3, 2, null, null, [1], [1]],
      ["x_for_y", null, 2, null, null, [1], [1]],
      ["x_for_y", 3, 4, null, null, [1], [1]],
      ["n_for_price", null, null, 3, null, [1], [1]],
      ["n_for_price", null, null, 3, -1, [1], [1]],
      ["x_for_y", 3, 2, null, null, [1, 2], [1]],
      ["x_for_y", 3, 2, null, null, [-1], [1]],
      ["x_for_y", 3, 2, null, null, [1], [-1]],
    ] as [string, number | null, number | null, number | null, number | null, number[], number[]][]) {
      const err = await ev(...bad).catch((e: Error) => e);
      expect((err as Error).message, JSON.stringify(bad)).toBe("invalid");
    }
  });

  it("_promotion_eval en 20,000 combinaciones al azar: grupos enteros, nada negativo, ninguna pieza descuenta más que su precio y la suma cuadra", async () => {
    await pg.query("select setseed(0.2026)");
    const { rows } = await pg.query<Record<string, string>>(`
      with c as (
        select g,
               g % 2 = 0 as x,
               2 + floor(random() * 4)::int as n,
               floor(random() * 20000)::int as price,
               (select array_agg(floor(random() * 8000)::bigint) from generate_series(1, 1 + (g % 6))) as units,
               (select array_agg(floor(random() * 5)::int) from generate_series(1, 1 + (g % 6))) as avail
          from generate_series(1, 20000) g
      ),
      d as (
        select c.*, 1 + floor(random() * (c.n - 1))::int as pay from c
      ),
      r as (
        select d.*, e.o_parts, e.o_used
          from d
         cross join lateral public._promotion_eval(
           case when d.x then 'x_for_y' else 'n_for_price' end,
           case when d.x then d.n end, case when d.x then d.pay end,
           case when not d.x then d.n end, case when not d.x then d.price end,
           d.units, d.avail
         ) e
      ),
      s as (
        select r.*,
               (select coalesce(sum(p), 0) from unnest(r.o_parts) p) as total,
               (select coalesce(sum(u), 0) from unnest(r.o_used) u) as used,
               (select coalesce(sum(a), 0) from unnest(r.avail) a) as pieces,
               (select coalesce(sum(t.unit * t.u), 0) from unnest(r.units, r.o_used) as t(unit, u)) as used_value,
               (select count(*) from unnest(r.units, r.avail, r.o_parts, r.o_used) as t(unit, a, p, u)
                 where p < 0 or u < 0 or u > a or p > t.unit * u) as bad_lines
          from r
      )
      select count(*) as n,
             count(*) filter (where cardinality(o_parts) <> cardinality(units) or cardinality(o_used) <> cardinality(units)) as bad_shape,
             count(*) filter (where bad_lines > 0) as bad_line,
             count(*) filter (where used % n <> 0 or used > pieces) as bad_groups,
             count(*) filter (where (total = 0) <> (used = 0)) as bad_consumed,
             -- n_for_price: cada grupo consumido descuenta exactamente suma − precio.
             count(*) filter (where not x and total <> used_value - (used / n) * price) as bad_price,
             -- x_for_y: nunca más gratis que (n − pay) piezas por grupo consumido, ni que su valor.
             count(*) filter (where x and total > used_value) as bad_free,
             count(*) filter (where total > 0) as with_discount
        from s`);
    const r = rows[0];
    expect(Number(r.n)).toBe(20000);
    expect(Number(r.with_discount)).toBeGreaterThan(5000);
    expect([r.bad_shape, r.bad_line, r.bad_groups, r.bad_consumed, r.bad_price, r.bad_free].map(Number)).toEqual([0, 0, 0, 0, 0, 0]);
  }, 60_000);
});
