import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { loadLocalEnv } from "./helpers/local-env";
import { cleanup, createOrgWithOwner, type OrgWithOwner } from "./helpers";
import {
  addOk,
  freshOrder,
  payCash,
  recalcOrder,
  seedKitchenCatalog,
  seedMaryKekasPromos,
  type FreshOrder,
  type MaryKekasCatalog,
} from "./helpers/orders";
import { chance, int, mulberry32, pick, propertySeed } from "./helpers/prng";
import { dropRecalc0026, installRecalc0026, moneySnapshot } from "./helpers/recalc-ref";
import {
  addLine,
  checkMoney,
  deactivatePromos,
  insertCustomer,
  insertDiscount,
  insertPromos,
  insertPromotionRemoved,
  insertReward,
  openOrderIn,
  orderRpc,
  randomDiscount,
  randomLine,
  randomPromos,
  sendAndVoid,
  type RecalcCatalog,
} from "./helpers/recalc-gen";

/**
 * Clientes y sellos, Etapa 2 (0059, sección 2): `_recalc_order` con el paso 1b. El canje (fila
 * `reward`) se calcula ANTES de las promociones: toma una pieza de su línea (base + opciones de
 * grupos obligatorios; los extras se cobran), con tope `least(unit, cap)`, y esa pieza ya no
 * entra a ninguna promoción. Sin pieza válida (línea anulada, o más canjes que piezas) el canje
 * queda con importe 0 y no se borra. Un canje que no baja ESTRICTAMENTE el total de la cuenta
 * (comparado con la misma cuenta sin él, en cada recálculo) también queda en 0: canjear nunca
 * hace pagar más ni gasta sellos sin ahorro. Sin filas `reward` el dinero es idéntico al de la 0026
 * (prueba diferencial contra una copia literal, al final de este archivo).
 *
 * Las filas `reward` se insertan directo (superusuario): `redeem_reward` llega en la sección 3.
 */

const env = loadLocalEnv();

let pg: Client;
let a: OrgWithOwner; // casos, con las promociones de Mary Kekas activas
let d: OrgWithOwner; // diferencial, promociones al azar dentro de cada transacción
let mk: MaryKekasCatalog;
let cat: RecalcCatalog;
let ana: string;
const users: string[] = [];
const orgs: string[] = [];

type Ord = FreshOrder;

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Canje recálculo ${run}`);
  d = await createOrgWithOwner(`Canje diferencial ${run}`);
  orgs.push(a.orgId, d.orgId);
  users.push(a.userId, d.userId);
  mk = await seedMaryKekasPromos(a.orgId);
  ana = await insertCustomer(pg, a.orgId, a.membershipId, "Ana");
  cat = { mk: await seedMaryKekasPromos(d.orgId), kc: await seedKitchenCatalog(d.orgId) };
  await deactivatePromos(pg, d.orgId);
}, 120_000);

afterAll(async () => {
  try {
    await cleanup(orgs, users);
  } finally {
    await pg?.end();
  }
}, 60_000);

// ---------------------------------------------------------------------------
// Casos
// ---------------------------------------------------------------------------

/** Cuenta nueva ligada a Ana (el cobro de una cuenta con canjes pide cliente). */
async function caseOrder(): Promise<Ord> {
  const o = await freshOrder(a);
  await orderRpc(a.client, a.orgId, o, "set_order_customer_link", { p_branch: o.branch, p_customer: ana });
  return o;
}

const add = (o: Ord, product: string, qty: number, modifiers: string[]) => addOk(a.orgId, a.client, o, product, qty, modifiers);

/** Inserta un canje de `item` y recalcula (sin cambiar la versión). Devuelve el id de la fila. */
async function reward(o: Ord, item: string, cap: number | null = null): Promise<string> {
  const id = await insertReward(pg, { org: a.orgId, order: o.orderId, item, customer: ana, member: a.membershipId, cap });
  await recalcOrder(a.orgId, o);
  return id;
}

async function rewardRow(id: string) {
  const { rows } = await pg.query<{ amount_cents: number; cap_cents: number | null }>(
    "select amount_cents, cap_cents from public.order_adjustments where id = $1",
    [id],
  );
  return rows[0];
}

async function money(o: Ord) {
  const { rows } = await pg.query<{ gross: number; discount: number; total: number }>(
    "select gross_cents as gross, discount_cents as discount, total_cents as total from public.orders where id = $1",
    [o.orderId],
  );
  return rows[0];
}

async function kinds(o: Ord, kind: string) {
  const { rows } = await pg.query<{ amount_cents: number; promotion_id: string | null }>(
    "select amount_cents, promotion_id from public.order_adjustments where order_id = $1 and kind = $2 order by created_at, id",
    [o.orderId, kind],
  );
  return rows;
}

/** Invariantes (P1–P5) y cobro por el total (caso j). */
async function checkAndPay(o: Ord, what: string) {
  await checkMoney(pg, a.orgId, o.orderId, what);
  const paid = await payCash(a, o);
  expect(paid.total_cents, `${what}: cobrado`).toBe((await money(o)).total);
  const { rows } = await pg.query<{ status: string }>("select status from public.orders where id = $1", [o.orderId]);
  expect(rows[0].status, `${what}: cerrada`).toBe("closed");
}

describe("canje antes de las promociones (casos)", () => {
  it("(a) 3 pambazos tinga en una línea con 3x2 y un canje: no ahorra nada → canje 0, sigue el 3x2, total 14000", async () => {
    const o = await caseOrder();
    const line = await add(o, mk.pambazo, 3, [mk.tinga]);
    expect(await kinds(o, "promotion")).toEqual([{ amount_cents: 7000, promotion_id: mk.promo3x2 }]);
    const r = await reward(o, line.item_id);
    expect((await rewardRow(r)).amount_cents).toBe(0);
    expect(await kinds(o, "promotion")).toEqual([{ amount_cents: 7000, promotion_id: mk.promo3x2 }]);
    expect(await money(o)).toEqual({ gross: 21000, discount: 7000, total: 14000 });
    await checkAndPay(o, "(a)");
  });

  it("(b) 4 pambazos tinga + canje: canje 7000 y 3x2 7000, total 14000", async () => {
    const o = await caseOrder();
    const line = await add(o, mk.pambazo, 4, [mk.tinga]);
    const r = await reward(o, line.item_id);
    expect((await rewardRow(r)).amount_cents).toBe(7000);
    expect(await kinds(o, "promotion")).toEqual([{ amount_cents: 7000, promotion_id: mk.promo3x2 }]);
    expect(await money(o)).toEqual({ gross: 28000, discount: 14000, total: 14000 });
    await checkAndPay(o, "(b)");
  });

  it("(c) pambazo tinga + extra rajas (1500) + crema (800): canje 7000, los extras se cobran (2300)", async () => {
    const o = await caseOrder();
    const line = await add(o, mk.pambazo, 1, [mk.tinga, mk.extraRajas, mk.crema]);
    const r = await reward(o, line.item_id);
    expect((await rewardRow(r)).amount_cents).toBe(7000);
    expect(await money(o)).toEqual({ gross: 9300, discount: 7000, total: 2300 });
    await checkAndPay(o, "(c)");
  });

  it("(d) lo mismo con tope 5000: canje 5000, se cobra la diferencia (4300)", async () => {
    const o = await caseOrder();
    const line = await add(o, mk.pambazo, 1, [mk.tinga, mk.extraRajas, mk.crema]);
    const r = await reward(o, line.item_id, 5000);
    expect(await rewardRow(r)).toEqual({ amount_cents: 5000, cap_cents: 5000 });
    expect(await money(o)).toEqual({ gross: 9300, discount: 5000, total: 4300 });
    await checkAndPay(o, "(d)");
  });

  it("(e) canje y descuento manual 10 %: la base del manual es bruto − canje", async () => {
    const o = await caseOrder();
    const line = await add(o, mk.pambazo, 2, [mk.tinga]);
    await reward(o, line.item_id);
    await orderRpc(a.client, a.orgId, o, "apply_discount", {
      p_branch: o.branch,
      p_kind: "percent",
      p_value: 1000,
      p_reason: "Cortesía",
    });
    // Bruto 14000, canje 7000 (sin 3x2: 2 piezas): base 7000 → manual 700.
    expect(await kinds(o, "discount")).toEqual([{ amount_cents: 700, promotion_id: null }]);
    const { rows } = await pg.query<{ s: number }>(
      "select sum(discount_cents)::integer as s from public.order_items where order_id = $1 and status = 'active'",
      [o.orderId],
    );
    expect(rows[0].s).toBe(7700);
    expect(await money(o)).toEqual({ gross: 14000, discount: 7700, total: 6300 });
    await checkAndPay(o, "(e)");
  });

  it("(f) anular la línea canjeada: la fila queda con importe 0 y no se borra", async () => {
    const o = await caseOrder();
    const line = await add(o, mk.pambazo, 1, [mk.tinga]);
    await add(o, mk.refresco, 1, []);
    const r = await reward(o, line.item_id);
    expect((await rewardRow(r)).amount_cents).toBe(7000);
    await orderRpc(a.client, a.orgId, o, "send_to_kitchen");
    await orderRpc(a.client, a.orgId, o, "void_item", { p_item: line.item_id, p_reason: "Se cayó" });
    expect((await rewardRow(r)).amount_cents).toBe(0);
    expect(await money(o)).toEqual({ gross: 3500, discount: 0, total: 3500 });
    await checkAndPay(o, "(f)");
  });

  it("(g) dos canjes en una línea de qty 1: el segundo (por created_at, id) queda en 0", async () => {
    const o = await caseOrder();
    const line = await add(o, mk.pambazo, 1, [mk.tinga]);
    const first = await reward(o, line.item_id);
    const second = await reward(o, line.item_id);
    expect((await rewardRow(first)).amount_cents).toBe(7000);
    expect((await rewardRow(second)).amount_cents).toBe(0);
    expect(await money(o)).toEqual({ gross: 7000, discount: 7000, total: 0 });
    await checkAndPay(o, "(g)");
  });

  it("(h) cambiar el guisado de la línea a verde (5000) con update_item: el canje sigue a la pieza", async () => {
    const o = await caseOrder();
    const line = await add(o, mk.pambazo, 1, [mk.tinga]);
    const r = await reward(o, line.item_id);
    await orderRpc(a.client, a.orgId, o, "update_item", {
      p_item: line.item_id,
      p_qty: 1,
      p_note: null,
      p_modifier_ids: [mk.rajas],
    });
    expect((await rewardRow(r)).amount_cents).toBe(5000);
    expect(await money(o)).toEqual({ gross: 5000, discount: 5000, total: 0 });
    await checkAndPay(o, "(h)");
  });

  it("(h2) update_item deja la línea por debajo de su descuento anterior: no rompe (también sin canjes)", async () => {
    // Desde la 0025, `update_item` escribe el importe nuevo antes de recalcular y el check
    // `discount_cents <= line_total_cents` lo rechazaba (6 pambazos en 3x2 → qty 1). Con canjes
    // pasa en cuanto la pieza regalada se cambia por una más barata (caso h).
    const o = await caseOrder();
    const line = await add(o, mk.pambazo, 6, [mk.tinga]);
    expect(await money(o)).toEqual({ gross: 42000, discount: 14000, total: 28000 });
    await orderRpc(a.client, a.orgId, o, "update_item", {
      p_item: line.item_id,
      p_qty: 1,
      p_note: null,
      p_modifier_ids: [mk.tinga],
    });
    expect(await money(o)).toEqual({ gross: 7000, discount: 0, total: 7000 });
    const two = await add(o, mk.pambazo, 2, [mk.tinga]);
    const r = await reward(o, two.item_id);
    await orderRpc(a.client, a.orgId, o, "update_item", {
      p_item: two.item_id,
      p_qty: 1,
      p_note: null,
      p_modifier_ids: [mk.chicharron],
    });
    expect((await rewardRow(r)).amount_cents).toBe(5000);
    expect(await money(o)).toEqual({ gross: 12000, discount: 5000, total: 7000 });
    await checkAndPay(o, "(h2)");
  });

  it("(i) refresco (3500, sin grupos): canje 3500 y el IVA de la línea sobre el neto 0", async () => {
    const o = await caseOrder();
    const line = await add(o, mk.refresco, 1, []);
    await add(o, mk.pambazo, 1, [mk.rajas]);
    const r = await reward(o, line.item_id);
    expect((await rewardRow(r)).amount_cents).toBe(3500);
    const { rows } = await pg.query<{ discount_cents: number; tax_cents: number }>(
      "select discount_cents, tax_cents from public.order_items where id = $1",
      [line.item_id],
    );
    expect(rows[0]).toEqual({ discount_cents: 3500, tax_cents: 0 });
    expect(await money(o)).toEqual({ gross: 8500, discount: 3500, total: 5000 });
    await checkAndPay(o, "(i)");
  });

  it("(k) canje con tope menor que lo que descontaba la promoción: subiría el total → canje 0, total 10000", async () => {
    // 3 quesadillas verdes en 3x$100: 12000 − 2000 = 10000. Con un canje topado a 1000 la pieza
    // saldría del 3x$100 y el total subiría a 11000: el canje nunca hace pagar más, queda en 0.
    const o = await caseOrder();
    const line = await add(o, mk.quesadilla, 3, [mk.chicharron]);
    expect(await money(o)).toEqual({ gross: 12000, discount: 2000, total: 10000 });
    const r = await reward(o, line.item_id, 1000);
    expect((await rewardRow(r)).amount_cents).toBe(0);
    expect(await kinds(o, "promotion")).toHaveLength(1);
    expect(await money(o)).toEqual({ gross: 12000, discount: 2000, total: 10000 });
    await checkAndPay(o, "(k)");
  });

  it("(l) C1: tope 1000, 2 quesadillas (8000 → 7000 con canje); agregar la 3a → canje 0 y total 10000", async () => {
    const o = await caseOrder();
    const line = await add(o, mk.quesadilla, 2, [mk.chicharron]);
    const r = await reward(o, line.item_id, 1000);
    expect((await rewardRow(r)).amount_cents).toBe(1000);
    expect(await money(o)).toEqual({ gross: 8000, discount: 1000, total: 7000 });
    await add(o, mk.quesadilla, 1, [mk.chicharron]);
    expect((await rewardRow(r)).amount_cents).toBe(0);
    expect(await money(o)).toEqual({ gross: 12000, discount: 2000, total: 10000 });
    await checkAndPay(o, "(l)");
  });

  it("(m) dos canjes: el que no ahorra queda en 0 y el otro conserva su importe", async () => {
    // 3 pambazos en 3x2 + 1 refresco. El canje del pambazo no ahorra (3x2); el del refresco sí.
    const o = await caseOrder();
    const pambazos = await add(o, mk.pambazo, 3, [mk.tinga]);
    const soda = await add(o, mk.refresco, 1, []);
    const first = await reward(o, pambazos.item_id);
    const second = await reward(o, soda.item_id);
    expect((await rewardRow(first)).amount_cents).toBe(0);
    expect((await rewardRow(second)).amount_cents).toBe(3500);
    expect(await money(o)).toEqual({ gross: 24500, discount: 10500, total: 14000 });
    await checkAndPay(o, "(m)");
  });

  it("borrar el canje devuelve exactamente el dinero anterior", async () => {
    const o = await caseOrder();
    const line = await add(o, mk.pambazo, 4, [mk.tinga]);
    await add(o, mk.quesadilla, 3, [mk.chicharron]);
    const before = await moneySnapshot(pg, a.orgId, o.orderId);
    const r = await reward(o, line.item_id);
    expect((await rewardRow(r)).amount_cents).toBe(7000);
    await pg.query("delete from public.order_adjustments where id = $1", [r]);
    await recalcOrder(a.orgId, o);
    expect(await moneySnapshot(pg, a.orgId, o.orderId)).toEqual(before);
    await checkAndPay(o, "borrar");
  });
});

// ---------------------------------------------------------------------------
// Diferencial contra la 0026
// ---------------------------------------------------------------------------

const REF_SCHEMA = "test_ref";
const ACCOUNTS = 200;

describe("diferencial contra 0026", () => {
  beforeAll(async () => {
    await installRecalc0026(pg, REF_SCHEMA);
  });
  afterAll(async () => {
    await dropRecalc0026(pg, REF_SCHEMA);
  });

  it(`${ACCOUNTS} cuentas al azar sin canjes: mismo dinero que _recalc_order de la 0026`, async () => {
    const seed = propertySeed();
    const first = await freshOrder(d);
    const branch = first.branch;
    for (let n = 0; n < ACCOUNTS; n++) {
      const caseSeed = (seed + Math.imul(n + 1, 0x9e3779b9)) >>> 0;
      const rnd = mulberry32(caseSeed);
      const what = `semilla ${seed}, cuenta ${n} (sub-semilla ${caseSeed})`;
      const o = await openOrderIn(d.client, d.orgId, branch);
      const lineCount = int(rnd, 1, 8);
      for (let k = 0; k < lineCount; k++) await addLine(d.client, d.orgId, o, randomLine(rnd, cat), int(rnd, 1, 6));
      if (chance(rnd, 0.2)) await sendAndVoid(d.client, d.orgId, o, pick(rnd, o.lines));
      const unsent = o.lines.filter((l) => l.active && !l.sent);
      if (unsent.length > 0 && chance(rnd, 0.15)) {
        const l = pick(rnd, unsent);
        await orderRpc(d.client, d.orgId, o, "remove_item", { p_item: l.id });
        o.lines = o.lines.filter((x) => x !== l);
      }

      for (let c = 0; c < 2; c++) {
        const promos = randomPromos(rnd, cat);
        const discount = randomDiscount(rnd);
        const removed = promos.length > 0 && chance(rnd, 0.2) ? pick(rnd, promos) : null;
        const run = async (fn: string) => {
          await pg.query("begin");
          try {
            await insertPromos(pg, d.orgId, promos);
            if (discount) await insertDiscount(pg, d.orgId, o.orderId, d.membershipId, discount);
            if (removed) await insertPromotionRemoved(pg, d.orgId, o.orderId, d.membershipId, removed);
            await pg.query(`select ${fn}($1, $2, $3)`, [d.orgId, o.orderId, o.version + 1]);
            return await moneySnapshot(pg, d.orgId, o.orderId);
          } finally {
            await pg.query("rollback");
          }
        };
        const mine = await run("public._recalc_order");
        const ref = await run(`${REF_SCHEMA}._recalc_order_0026`);
        expect(mine, `${what}, configuración ${c}`).toEqual(ref);
      }
    }
  }, 900_000);
});
