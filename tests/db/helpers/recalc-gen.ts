import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Client } from "pg";
import { expect } from "vitest";
import { addOk, type KitchenCatalog, type MaryKekasCatalog } from "./orders";
import { chance, int, pick, type Rng } from "./prng";

/**
 * Generador de cuentas al azar y comprobación de los invariantes del dinero para
 * `_recalc_order` con canjes (Clientes, Etapa 2, 0059 sección 2). Lo usan la prueba diferencial
 * (`loyalty_recalc.test.ts`) y las propiedades (`loyalty_recalc_property.test.ts`).
 *
 * Catálogo: el de Mary Kekas (pambazo/quesadilla de base 0 con guisado obligatorio por sección,
 * guisado extra y complementos opcionales, refresco sin grupos) más el de cocina (quesadilla de
 * base 4500 con guisado obligatorio de 0 o 500 y complementos, agua sin grupos).
 */

export interface RecalcCatalog {
  mk: MaryKekasCatalog;
  kc: KitchenCatalog;
}

export interface LineChoice {
  product: string;
  modifiers: string[];
}

/** Una línea al azar con sus opciones (obligatorias siempre, opcionales a veces). */
export function randomLine(rnd: Rng, { mk, kc }: RecalcCatalog): LineChoice {
  const roll = int(rnd, 0, 9);
  if (roll <= 5) {
    const product = roll <= 3 ? mk.pambazo : mk.quesadilla;
    const modifiers = [pick(rnd, [mk.tinga, mk.rajas, mk.chicharron])];
    if (chance(rnd, 0.3)) modifiers.push(mk.extraRajas);
    if (chance(rnd, 0.3)) modifiers.push(mk.crema);
    return { product, modifiers };
  }
  if (roll === 6) return { product: mk.refresco, modifiers: [] };
  if (roll <= 8) {
    const modifiers = [pick(rnd, [kc.rajas, kc.quesillo])];
    if (chance(rnd, 0.3)) modifiers.push(kc.crema);
    if (chance(rnd, 0.3)) modifiers.push(kc.aguacate);
    return { product: kc.quesadilla, modifiers };
  }
  return { product: kc.bebida, modifiers: [] };
}

export interface PromoSpec {
  id: string;
  name: string;
  kind: "x_for_y" | "n_for_price";
  buy_qty: number | null;
  pay_qty: number | null;
  qty: number | null;
  price_cents: number | null;
  priority: number;
  targets: { product: string; section: string | null }[];
}

/** 0–3 promociones de ambos tipos, con prioridades y objetivos por producto o por sección. */
export function randomPromos(rnd: Rng, { mk, kc }: RecalcCatalog): PromoSpec[] {
  const out: PromoSpec[] = [];
  const n = int(rnd, 0, 3);
  for (let k = 0; k < n; k++) {
    const xForY = chance(rnd, 0.5);
    const buy = int(rnd, 2, 4);
    const qty = int(rnd, 2, 4);
    const targets: { product: string; section: string | null }[] = [];
    const pool = [
      { product: mk.pambazo, section: null },
      { product: mk.pambazo, section: mk.sectionRoja },
      { product: mk.pambazo, section: mk.sectionVerde },
      { product: mk.quesadilla, section: null },
      { product: mk.quesadilla, section: mk.sectionVerde },
      { product: mk.refresco, section: null },
      { product: kc.quesadilla, section: null },
      { product: kc.bebida, section: null },
    ];
    for (const t of pool) if (chance(rnd, 0.3)) targets.push(t);
    if (targets.length === 0) targets.push(pick(rnd, pool));
    // Un mismo producto con y sin sección es válido (la unicidad es producto+sección).
    out.push({
      id: randomUUID(),
      name: `Promo ${k + 1}`,
      kind: xForY ? "x_for_y" : "n_for_price",
      buy_qty: xForY ? buy : null,
      pay_qty: xForY ? int(rnd, 1, buy - 1) : null,
      qty: xForY ? null : qty,
      price_cents: xForY ? null : int(rnd, 0, 40) * 500,
      priority: int(rnd, 0, 2),
      targets,
    });
  }
  return out;
}

/** Inserta las promociones (activas) con sus ids, para que dos corridas den lo mismo. */
export async function insertPromos(pg: Client, org: string, promos: PromoSpec[]): Promise<void> {
  for (const p of promos) {
    await pg.query(
      `insert into public.promotions (id, org_id, name, kind, buy_qty, pay_qty, qty, price_cents, priority, active)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, true)`,
      [p.id, org, p.name, p.kind, p.buy_qty, p.pay_qty, p.qty, p.price_cents, p.priority],
    );
    for (const t of p.targets) {
      await pg.query(
        `insert into public.promotion_targets (org_id, promotion_id, product_id, section_id) values ($1, $2, $3, $4)`,
        [org, p.id, t.product, t.section],
      );
    }
  }
}

/** Apaga todas las promociones del negocio. */
export async function deactivatePromos(pg: Client, org: string): Promise<void> {
  await pg.query("update public.promotions set active = false where org_id = $1 and active", [org]);
}

export interface DiscountSpec {
  percent_bps: number | null;
  value_cents: number | null;
  cap_cents: number | null;
}

/** Descuento manual al azar (o ninguno): porcentaje o monto, con o sin tope autorizado. */
export function randomDiscount(rnd: Rng): DiscountSpec | null {
  if (chance(rnd, 0.45)) return null;
  const percent = chance(rnd, 0.5);
  return {
    percent_bps: percent ? pick(rnd, [1, 500, 1000, 3333, 5000, int(rnd, 1, 10000), 10000]) : null,
    value_cents: percent ? null : int(rnd, 1, 400) * 100 + int(rnd, 0, 1),
    cap_cents: chance(rnd, 0.3) ? int(rnd, 0, 200) * 100 : null,
  };
}

/** Fila `discount` como la dejaría `apply_discount` (con tope: autorizada por `member`). */
export async function insertDiscount(pg: Client, org: string, order: string, member: string, d: DiscountSpec): Promise<void> {
  await pg.query(
    `insert into public.order_adjustments
       (org_id, order_id, kind, amount_cents, percent_bps, value_cents, cap_cents, reason, created_by, authorized_by)
     values ($1, $2, 'discount', 0, $3, $4, $5, 'Prueba', $6, $7)`,
    [org, order, d.percent_bps, d.value_cents, d.cap_cents, member, d.cap_cents === null ? null : member],
  );
}

/** Fila `promotion_removed` como la dejaría `remove_promotion`. */
export async function insertPromotionRemoved(pg: Client, org: string, order: string, member: string, promo: PromoSpec): Promise<void> {
  await pg.query(
    `insert into public.order_adjustments
       (org_id, order_id, kind, promotion_id, name_snapshot, amount_cents, reason, created_by)
     values ($1, $2, 'promotion_removed', $3, $4, 0, 'Prueba', $5)`,
    [org, order, promo.id, promo.name, member],
  );
}

/** Fila `reward` (importe 0: lo calcula el recálculo). Devuelve su id. */
export async function insertReward(
  pg: Client,
  r: { org: string; order: string; item: string; customer: string; member: string; cap: number | null },
): Promise<string> {
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.order_adjustments
       (org_id, order_id, kind, item_id, customer_id, stamps_cost, name_snapshot, created_by, cap_cents, amount_cents)
     values ($1, $2, 'reward', $3, $4, 10, 'Pieza gratis', $5, $6, 0) returning id`,
    [r.org, r.order, r.item, r.customer, r.member, r.cap],
  );
  return rows[0].id;
}

/** `_recalc_order` con el superusuario, sin cambiar la versión de la cuenta. */
export async function recalcPg(pg: Client, org: string, order: string, fn = "public._recalc_order"): Promise<void> {
  await pg.query(
    `select ${fn}($1, $2, (select o.version from public.orders o where o.org_id = $1 and o.id = $2))`,
    [org, order],
  );
}

/** Cliente nuevo (superusuario) para las filas `reward`. */
export async function insertCustomer(pg: Client, org: string, member: string, name: string): Promise<string> {
  const phone = `+52998${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.customers (org_id, phone_e164, display_name, consent_at, consent_notice_version,
                                   consent_by, created_by)
     values ($1, $2, $3, now(), '2026-11-30', $4, $4) returning id`,
    [org, phone, name, member],
  );
  return rows[0].id;
}

export interface GenLine {
  id: string;
  product: string;
  modifiers: string[];
  qty: number;
  sent: boolean;
  active: boolean;
}

export interface GenOrder {
  orderId: string;
  version: number;
  branch: string;
  lines: GenLine[];
}

/** `open_order` para llevar en una sucursal con turno abierto. */
export async function openOrderIn(client: SupabaseClient, org: string, branch: string): Promise<GenOrder> {
  const res = await client.rpc("open_order", {
    p_org: org,
    p_branch: branch,
    p_kind: "takeout",
    p_table: null,
    p_customer_name: null,
  });
  if (res.error) throw new Error(`open_order: ${res.error.message}`);
  const out = res.data as { order_id: string; version: number };
  return { orderId: out.order_id, version: out.version, branch, lines: [] };
}

export async function addLine(client: SupabaseClient, org: string, o: GenOrder, choice: LineChoice, qty: number): Promise<GenLine> {
  const out = await addOk(org, client, o, choice.product, qty, choice.modifiers);
  const line: GenLine = { id: out.item_id, product: choice.product, modifiers: choice.modifiers, qty, sent: false, active: true };
  o.lines.push(line);
  return line;
}

/** RPC de cuenta que debe salir bien (`p_org`, `p_order`, `p_expected_version` + `args`). */
export async function orderRpc(
  client: SupabaseClient,
  org: string,
  o: { orderId: string; version: number },
  fn: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const res = await client.rpc(fn, { p_org: org, p_order: o.orderId, p_expected_version: o.version, ...args });
  if (res.error) throw new Error(`${fn}: ${res.error.message}`);
  const out = res.data as { version: number } & Record<string, unknown>;
  o.version = out.version;
  return out;
}

/** Envía las líneas pendientes y anula `line`. */
export async function sendAndVoid(client: SupabaseClient, org: string, o: GenOrder, line: GenLine): Promise<void> {
  if (o.lines.some((l) => l.active && !l.sent)) {
    await orderRpc(client, org, o, "send_to_kitchen");
    for (const l of o.lines) if (l.active) l.sent = true;
  }
  await orderRpc(client, org, o, "void_item", { p_item: line.id, p_reason: "Prueba" });
  line.active = false;
}

export interface MoneyState {
  total: number;
  promos: number;
  rewards: Map<string, number>;
}

/**
 * P1–P5 sobre la cuenta tal como está en la base:
 *   P1 Σ `discount_cents` de líneas activas = `orders.discount_cents` = Σ `amount_cents` de
 *      `promotion` + `reward` + `discount`;
 *   P2 0 ≤ descuento de línea ≤ importe de la línea y `tax_cents = _line_tax(neto)`;
 *   P3 gross = Σ líneas, total = gross − descuento, subtotal = total − impuesto, impuesto ≤ total;
 *   P4 por línea, canjes con importe > 0 ≤ `qty`;
 *   P5 cada canje con importe > 0 vale `least(unit, cap)`, con `unit` recalculado aquí desde
 *      `base_price_cents` + opciones de grupos con `min_select ≥ 1`; un canje de una línea anulada
 *      o inexistente vale 0. Un canje que no ahorra también vale 0 (P9, en
 *      `loyalty_recalc_property.test.ts`, compara contra la cuenta sin canjes).
 */
export async function checkMoney(pg: Client, org: string, order: string, what: string): Promise<MoneyState> {
  const o = (
    await pg.query<{ gross: number; discount: number; total: number; tax: number; subtotal: number }>(
      `select gross_cents as gross, discount_cents as discount, total_cents as total, tax_cents as tax,
              subtotal_cents as subtotal
         from public.orders where org_id = $1 and id = $2`,
      [org, order],
    )
  ).rows[0];
  const lines = (
    await pg.query<{
      id: string;
      qty: number;
      line_total: number;
      discount: number;
      tax: number;
      tax_ref: number;
      base: number;
      mods: { price: number; min: number }[];
    }>(
      `select i.id, i.qty, i.line_total_cents as line_total, i.discount_cents as discount, i.tax_cents as tax,
              public._line_tax(i.line_total_cents - i.discount_cents, i.tax_rate_bps, i.tax_kind)::integer as tax_ref,
              i.base_price_cents as base,
              coalesce((
                select json_agg(json_build_object('price', om.price_cents, 'min', g.min_select))
                  from public.order_item_modifiers om
                  join public.modifiers m on m.org_id = om.org_id and m.id = om.modifier_id
                  join public.modifier_groups g on g.org_id = m.org_id and g.id = m.group_id
                 where om.org_id = i.org_id and om.item_id = i.id
              ), '[]'::json) as mods
         from public.order_items i
        where i.org_id = $1 and i.order_id = $2 and i.status = 'active'`,
      [org, order],
    )
  ).rows;
  const adjustments = (
    await pg.query<{ id: string; kind: string; item_id: string | null; cap: number | null; amount: number; rk: number }>(
      `select j.id, j.kind, j.item_id, j.cap_cents as cap, j.amount_cents as amount,
              row_number() over (partition by j.kind, j.item_id order by j.created_at, j.id)::integer as rk
         from public.order_adjustments j
        where j.org_id = $1 and j.order_id = $2`,
      [org, order],
    )
  ).rows;

  const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
  const of = (kind: string) => adjustments.filter((x) => x.kind === kind);
  const promos = sum(of("promotion").map((x) => x.amount));
  const rewardRows = of("reward");
  const rewardSum = sum(rewardRows.map((x) => x.amount));
  const manual = sum(of("discount").map((x) => x.amount));

  // P1
  expect(sum(lines.map((l) => l.discount)), `${what} P1 Σ descuento de líneas`).toBe(o.discount);
  expect(promos + rewardSum + manual, `${what} P1 descuento = promociones + canjes + manual`).toBe(o.discount);
  // P2
  for (const l of lines) {
    expect(l.discount, `${what} P2 descuento ≥ 0`).toBeGreaterThanOrEqual(0);
    expect(l.discount, `${what} P2 descuento ≤ línea`).toBeLessThanOrEqual(l.line_total);
    expect(l.tax, `${what} P2 impuesto sobre el neto`).toBe(l.tax_ref);
  }
  // P3
  expect(o.gross, `${what} P3 gross`).toBe(sum(lines.map((l) => l.line_total)));
  expect(o.total, `${what} P3 total`).toBe(o.gross - o.discount);
  expect(o.tax, `${what} P3 Σ impuesto`).toBe(sum(lines.map((l) => l.tax)));
  expect(o.subtotal, `${what} P3 subtotal`).toBe(o.total - o.tax);
  expect(o.tax, `${what} P3 impuesto ≤ total`).toBeLessThanOrEqual(o.total);
  // P4 y P5
  const byId = new Map(lines.map((l) => [l.id, l]));
  const rewards = new Map<string, number>();
  for (const r of rewardRows) {
    rewards.set(r.id, r.amount);
    const line = r.item_id ? byId.get(r.item_id) : undefined;
    if (!line) {
      expect(r.amount, `${what} P5 canje de línea inactiva vale 0`).toBe(0);
      continue;
    }
    const unit = line.base + sum(line.mods.filter((m) => m.min >= 1).map((m) => m.price));
    // Un canje que no ahorra queda en 0 (P9 lo comprueba contra la cuenta sin canjes).
    if (r.amount !== 0) {
      expect(r.amount, `${what} P5 canje ${r.rk} de ${line.qty} (unit ${unit}, tope ${r.cap})`).toBe(
        Math.min(unit, r.cap ?? unit),
      );
    }
  }
  for (const l of lines) {
    const n = rewardRows.filter((r) => r.item_id === l.id && r.amount > 0).length;
    expect(n, `${what} P4 canjes con importe ≤ qty`).toBeLessThanOrEqual(l.qty);
  }
  return { total: o.total, promos, rewards };
}
