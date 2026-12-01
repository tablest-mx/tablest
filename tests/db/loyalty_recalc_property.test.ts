import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { loadLocalEnv } from "./helpers/local-env";
import { cleanup, createOrgWithOwner, type OrgWithOwner } from "./helpers";
import { freshOrder, payCash, seedKitchenCatalog, seedMaryKekasPromos } from "./helpers/orders";
import { chance, int, mulberry32, pick, propertyRuns, propertySeed, type Rng } from "./helpers/prng";
import { dropRecalc0026, installRecalc0026, moneySnapshot } from "./helpers/recalc-ref";
import {
  addLine,
  checkMoney,
  deactivatePromos,
  insertCustomer,
  insertDiscount,
  insertPromos,
  insertReward,
  openOrderIn,
  orderRpc,
  randomDiscount,
  randomLine,
  randomPromos,
  recalcPg,
  sendAndVoid,
  type GenOrder,
  type RecalcCatalog,
} from "./helpers/recalc-gen";

/**
 * Clientes y sellos, Etapa 2 (0059, sección 2): propiedades del dinero de `_recalc_order` con
 * canjes, sobre cuentas al azar con semilla fija (`PROPERTY_SEED`, por omisión 0x5e11;
 * `PROPERTY_RUNS` cuentas, por omisión 150). Cada cuenta: 1–8 líneas de `qty` 1–6 con opciones
 * obligatorias y opcionales, 0–3 promociones de ambos tipos con prioridades, descuento manual
 * (% o monto, con o sin tope) y 0–3 canjes con o sin tope; después operaciones al azar (agregar,
 * cambiar qty, anular, quitar línea sin enviar, insertar canje, borrar canje, quitar promoción).
 *
 * Tras CADA operación: P1–P5 (`checkMoney`) y P9. Al insertar un canje: P6. Al final: P7 (sin
 * filas `reward`, igual que la 0026) y P8 (se cobra por su total).
 *
 * P6: borrar el canje recién insertado devuelve EXACTAMENTE el dinero anterior; insertarlo nunca
 * sube el total y, si vale > 0, lo baja estrictamente (un canje que no ahorra queda en 0).
 * P9 (corrección C1/I1): tras CUALQUIER secuencia de ediciones, total con canjes ≤ total sin
 * canjes, y estrictamente menor si algún canje vale > 0. Los casos concretos están en
 * `loyalty_recalc.test.ts` (a), (k) y (l).
 */

const env = loadLocalEnv();
const REF_SCHEMA = "test_ref_prop";

let pg: Client;
let a: OrgWithOwner;
let cat: RecalcCatalog;
let customer: string;
let branch: string;
const users: string[] = [];
const orgs: string[] = [];

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  a = await createOrgWithOwner(`Canje propiedades ${randomUUID().slice(0, 8)}`);
  orgs.push(a.orgId);
  users.push(a.userId);
  cat = { mk: await seedMaryKekasPromos(a.orgId), kc: await seedKitchenCatalog(a.orgId) };
  customer = await insertCustomer(pg, a.orgId, a.membershipId, "Cliente de propiedades");
  branch = (await freshOrder(a)).branch;
  await installRecalc0026(pg, REF_SCHEMA);
}, 120_000);

afterAll(async () => {
  try {
    await dropRecalc0026(pg, REF_SCHEMA);
    await cleanup(orgs, users);
  } finally {
    await pg?.end();
  }
}, 60_000);

const randomCap = (rnd: Rng): number | null =>
  chance(rnd, 0.6) ? null : chance(rnd, 0.1) ? 0 : int(rnd, 1, 90) * 100 + int(rnd, 0, 1) * 50;

async function rewardIds(o: GenOrder): Promise<string[]> {
  const { rows } = await pg.query<{ id: string }>(
    "select id from public.order_adjustments where order_id = $1 and kind = 'reward' order by created_at, id",
    [o.orderId],
  );
  return rows.map((r) => r.id);
}

/**
 * P9: con canjes, el total nunca supera el de la misma cuenta sin canjes (borrados y recalculada
 * en una transacción que se deshace); si algún canje vale > 0, es estrictamente menor.
 */
async function checkNeverCostsMore(o: GenOrder, what: string): Promise<void> {
  const { rows } = await pg.query<{ total: number; n: number; amount: number }>(
    `select o.total_cents as total,
            (select count(*)::int from public.order_adjustments j where j.order_id = o.id and j.kind = 'reward') as n,
            (select coalesce(sum(j.amount_cents), 0)::int from public.order_adjustments j
              where j.order_id = o.id and j.kind = 'reward') as amount
       from public.orders o where o.id = $1`,
    [o.orderId],
  );
  const withRewards = rows[0];
  if (withRewards.n === 0) return;
  let without: number;
  await pg.query("begin");
  try {
    await pg.query("delete from public.order_adjustments where order_id = $1 and kind = 'reward'", [o.orderId]);
    await recalcPg(pg, a.orgId, o.orderId);
    without = (await pg.query<{ t: number }>("select total_cents as t from public.orders where id = $1", [o.orderId]))
      .rows[0].t;
  } finally {
    await pg.query("rollback");
  }
  expect(withRewards.total, `${what} P9 con canje ≤ sin canje`).toBeLessThanOrEqual(without);
  if (withRewards.amount > 0) expect(withRewards.total, `${what} P9 canje > 0 ahorra`).toBeLessThan(without);
}

/** Inserta un canje y comprueba P6 y P9. */
async function insertRewardChecked(rnd: Rng, o: GenOrder, what: string): Promise<void> {
  if (o.lines.length === 0) return;
  const before = await checkMoney(pg, a.orgId, o.orderId, `${what} antes del canje`);
  const snapBefore = await moneySnapshot(pg, a.orgId, o.orderId);
  const id = await insertReward(pg, {
    org: a.orgId,
    order: o.orderId,
    item: pick(rnd, o.lines).id,
    customer,
    member: a.membershipId,
    cap: randomCap(rnd),
  });
  await recalcPg(pg, a.orgId, o.orderId);
  const after = await checkMoney(pg, a.orgId, o.orderId, `${what} tras el canje`);
  const amount = after.rewards.get(id) ?? 0;
  // P6: insertar un canje nunca sube el total; si vale > 0, lo baja estrictamente.
  expect(after.total, `${what} P6 no sube al insertar`).toBeLessThanOrEqual(before.total);
  if (amount > 0) expect(after.total, `${what} P6 un canje > 0 ahorra`).toBeLessThan(before.total);
  await checkNeverCostsMore(o, `${what} tras el canje`);
  // P6: borrarlo devuelve exactamente el dinero anterior.
  await pg.query("begin");
  try {
    await pg.query("delete from public.order_adjustments where id = $1", [id]);
    await recalcPg(pg, a.orgId, o.orderId);
    expect(await moneySnapshot(pg, a.orgId, o.orderId), `${what} P6 borrar devuelve lo anterior`).toEqual(snapBefore);
  } finally {
    await pg.query("rollback");
  }
}

/** P7: sin filas `reward`, el mismo dinero que la 0026 (en transacciones que se deshacen). */
async function checkAgainst0026(o: GenOrder, what: string): Promise<void> {
  const run = async (fn: string) => {
    await pg.query("begin");
    try {
      await pg.query("delete from public.order_adjustments where order_id = $1 and kind = 'reward'", [o.orderId]);
      await recalcPg(pg, a.orgId, o.orderId, fn);
      return await moneySnapshot(pg, a.orgId, o.orderId);
    } finally {
      await pg.query("rollback");
    }
  };
  const mine = await run("public._recalc_order");
  const ref = await run(`${REF_SCHEMA}._recalc_order_0026`);
  expect(mine, `${what} P7 igual a la 0026 sin canjes`).toEqual(ref);
}

type Op = "add" | "qty" | "void" | "remove" | "reward" | "unreward" | "unpromo";
const OPS: Op[] = ["add", "qty", "void", "remove", "reward", "reward", "unreward", "unpromo"];

async function operate(rnd: Rng, o: GenOrder, op: Op, what: string): Promise<void> {
  const active = o.lines.filter((l) => l.active);
  const unsent = active.filter((l) => !l.sent);
  switch (op) {
    case "add":
      await addLine(a.client, a.orgId, o, randomLine(rnd, cat), int(rnd, 1, 6));
      break;
    case "qty": {
      if (unsent.length === 0) return;
      const l = pick(rnd, unsent);
      l.qty = int(rnd, 1, 6);
      await orderRpc(a.client, a.orgId, o, "update_item", {
        p_item: l.id,
        p_qty: l.qty,
        p_note: null,
        p_modifier_ids: l.modifiers,
      });
      break;
    }
    case "void":
      if (active.length === 0) return;
      await sendAndVoid(a.client, a.orgId, o, pick(rnd, active));
      break;
    case "remove": {
      if (unsent.length === 0) return;
      const l = pick(rnd, unsent);
      await orderRpc(a.client, a.orgId, o, "remove_item", { p_item: l.id });
      o.lines = o.lines.filter((x) => x !== l);
      break;
    }
    case "reward":
      await insertRewardChecked(rnd, o, what);
      break;
    case "unreward": {
      const ids = await rewardIds(o);
      if (ids.length === 0) return;
      await pg.query("delete from public.order_adjustments where id = $1", [pick(rnd, ids)]);
      await recalcPg(pg, a.orgId, o.orderId);
      break;
    }
    case "unpromo": {
      const { rows } = await pg.query<{ promotion_id: string }>(
        "select promotion_id from public.order_adjustments where order_id = $1 and kind = 'promotion' order by promotion_id",
        [o.orderId],
      );
      if (rows.length === 0) return;
      await orderRpc(a.client, a.orgId, o, "remove_promotion", {
        p_branch: o.branch,
        p_promotion: pick(rnd, rows).promotion_id,
        p_reason: "Prueba",
      });
      break;
    }
  }
  await checkMoney(pg, a.orgId, o.orderId, `${what} tras ${op}`);
  await checkNeverCostsMore(o, `${what} tras ${op}`);
}

describe("propiedades del dinero con canjes (P1–P8)", () => {
  const seed = propertySeed();
  const runs = propertyRuns(150);

  it(`${runs} cuentas al azar (semilla ${seed})`, async () => {
    for (let n = 0; n < runs; n++) {
      const caseSeed = (seed + Math.imul(n + 1, 0x9e3779b9)) >>> 0;
      const rnd = mulberry32(caseSeed);
      const what = `[semilla ${seed}, caso ${n}, sub-semilla ${caseSeed}]`;
      try {
        await deactivatePromos(pg, a.orgId);
        await insertPromos(pg, a.orgId, randomPromos(rnd, cat));
        const o = await openOrderIn(a.client, a.orgId, branch);
        await orderRpc(a.client, a.orgId, o, "set_order_customer_link", { p_branch: branch, p_customer: customer });
        const lineCount = int(rnd, 1, 8);
        for (let k = 0; k < lineCount; k++) await addLine(a.client, a.orgId, o, randomLine(rnd, cat), int(rnd, 1, 6));
        const discount = randomDiscount(rnd);
        if (discount) {
          await insertDiscount(pg, a.orgId, o.orderId, a.membershipId, discount);
          await recalcPg(pg, a.orgId, o.orderId);
        }
        await checkMoney(pg, a.orgId, o.orderId, `${what} inicial`);
        const initialRewards = int(rnd, 0, 3);
        for (let k = 0; k < initialRewards; k++) await insertRewardChecked(rnd, o, `${what} canje inicial ${k}`);
        const ops = int(rnd, 3, 10);
        for (let k = 0; k < ops; k++) {
          const op = pick(rnd, OPS);
          await operate(rnd, o, op, `${what} op ${k} (${op})`);
        }
        await checkAgainst0026(o, what);
        // P8: toda cuenta con líneas activas se cobra por su total ([] si es 0).
        if (o.lines.some((l) => l.active)) {
          const paid = await payCash(a, o);
          const { rows } = await pg.query<{ status: string; total_cents: number }>(
            "select status, total_cents from public.orders where id = $1",
            [o.orderId],
          );
          expect(rows[0], `${what} P8 cobrada`).toEqual({ status: "closed", total_cents: paid.total_cents });
        }
      } catch (e) {
        if (e instanceof Error && !e.message.includes("[semilla")) e.message = `${what} ${e.message}`;
        throw e;
      }
    }
  }, Math.max(600_000, runs * 6_000));
});
