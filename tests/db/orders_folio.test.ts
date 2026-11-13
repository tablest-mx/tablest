import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { loadLocalEnv } from "./helpers/local-env";
import { adminClient, cleanup, createOrgMember, createOrgWithOwner, type OrgMember, type OrgWithOwner } from "./helpers";
import { addOk, ins, one, payCash, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";

/**
 * Bloque 3B, Tarea 5 (migración 0027): folio consecutivo por sucursal.
 *
 * El folio sale de `folio_counters` dentro de la transacción del cobro: consecutivo desde
 * 1, sin duplicados (el candado de la fila serializa los cobros de la sucursal) y sin huecos
 * (si el cobro falla después de tomarlo, el contador se deshace con él).
 */

let a: OrgWithOwner;
let cashier: OrgMember;
let cashier2: OrgMember;
let cat: KitchenCatalog;
let pg: Client;
const orgIds: string[] = [];
const userIds: string[] = [];

const db = () => adminClient();

type Ord = { orderId: string; version: number; branch: string; shift: string };

/** Sucursal nueva con turno abierto. */
async function branchWithShift(): Promise<{ branch: string; shift: string }> {
  const branch = await ins("branches", { org_id: a.orgId, name: `Folios ${randomUUID().slice(0, 6)}` }, "sucursal");
  const res = await a.client.rpc("open_shift", { p_org: a.orgId, p_branch: branch, p_opening_cash_cents: 0 });
  if (res.error) throw new Error(`open_shift: ${res.error.message}`);
  return { branch, shift: (res.data as { shift_id: string }).shift_id };
}

/** Cuenta para llevar con una bebida (3500) en la sucursal dada. */
async function orderIn(where: { branch: string; shift: string }, client: SupabaseClient = a.client): Promise<Ord> {
  const res = await client.rpc("open_order", {
    p_org: a.orgId,
    p_branch: where.branch,
    p_kind: "takeout",
    p_table: null,
    p_customer_name: null,
  });
  if (res.error) throw new Error(`open_order: ${res.error.message}`);
  const out = res.data as { order_id: string; version: number };
  const o: Ord = { orderId: out.order_id, version: out.version, branch: where.branch, shift: where.shift };
  await addOk(a.orgId, client, o, cat.bebida, 1, []);
  return o;
}

const payRaw = (client: SupabaseClient, o: Ord, payments: unknown[], requestId = randomUUID()) =>
  client.rpc("pay_order", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_payments: payments,
    p_request_id: requestId,
  });

const card = (amount: number) => ({ method: "card", amount_cents: amount, tip_cents: 0, received_cents: null, reference: null });

async function folios(branch: string): Promise<number[]> {
  const res = await db().from("orders").select("folio").eq("branch_id", branch).not("folio", "is", null).order("folio");
  if (res.error) throw new Error(`folios: ${res.error.message}`);
  return (res.data as { folio: number }[]).map((r) => r.folio);
}

async function counter(branch: string): Promise<number | null> {
  const res = await db().from("folio_counters").select("last_folio").eq("branch_id", branch).maybeSingle<{ last_folio: number }>();
  if (res.error) throw new Error(`contador: ${res.error.message}`);
  return res.data?.last_folio ?? null;
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Folios A ${run}`);
  orgIds.push(a.orgId);
  userIds.push(a.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  cashier2 = await createOrgMember(a.orgId, "cashier");
  userIds.push(cashier.userId, cashier2.userId);
  cat = await seedKitchenCatalog(a.orgId);
  pg = new Client({ connectionString: loadLocalEnv().dbUrl });
  await pg.connect();
}, 120_000);

afterAll(async () => {
  await pg?.end();
  await cleanup(orgIds, userIds);
});

describe("folio consecutivo por sucursal", () => {
  it("20 cobros concurrentes de 20 cuentas dan folios 1 a 20 sin huecos ni duplicados", async () => {
    const where = await branchWithShift();
    const orders: Ord[] = [];
    for (let i = 0; i < 20; i++) orders.push(await orderIn(where));
    const results = await Promise.all(orders.map((o, i) => payRaw(i % 2 ? cashier.client : cashier2.client, o, [card(3500)])));
    for (const r of results) expect(r.error).toBeNull();
    const got = results.map((r) => (r.data as { folio: number }).folio).sort((x, y) => x - y);
    expect(got).toEqual(range(20));
    expect(await folios(where.branch)).toEqual(range(20));
    expect(await counter(where.branch)).toBe(20);
    // Cada cuenta quedó con el folio que su cobro informó.
    for (const [i, o] of orders.entries()) {
      const row = await one(db().from("orders").select("folio, status").eq("id", o.orderId).single<{ folio: number; status: string }>(), "cuenta");
      expect(row).toEqual({ folio: (results[i].data as { folio: number }).folio, status: "closed" });
    }
  }, 60_000);

  it("cobros concurrentes mezclados con cobros que fallan no dejan huecos", async () => {
    const where = await branchWithShift();
    const good: Ord[] = [];
    const bad: Ord[] = [];
    for (let i = 0; i < 12; i++) good.push(await orderIn(where));
    for (let i = 0; i < 6; i++) bad.push(await orderIn(where));
    const calls = [
      ...good.map((o) => payRaw(cashier.client, o, [card(3500)])),
      // Suma distinta, versión vieja y doble cobro de la misma cuenta con otro identificador.
      ...bad.slice(0, 2).map((o) => payRaw(cashier.client, o, [card(3499)])),
      ...bad.slice(2, 4).map((o) => payRaw(cashier.client, { ...o, version: o.version - 1 }, [card(3500)])),
      ...good.slice(0, 4).map((o) => payRaw(cashier2.client, o, [card(3500)])),
    ];
    const results = await Promise.all(calls);
    const ok = results.filter((r) => r.error === null);
    expect(ok).toHaveLength(12);
    expect(results.filter((r) => r.error !== null).map((r) => r.error?.message).sort()).toEqual(
      ["conflict", "conflict", "conflict", "conflict", "invalid", "invalid", "stale", "stale"],
    );
    expect(await folios(where.branch)).toEqual(range(12));
    expect(await counter(where.branch)).toBe(12);
  }, 60_000);

  it("un cobro rechazado no consume folio", async () => {
    const where = await branchWithShift();
    const first = await orderIn(where);
    const second = await orderIn(where);
    const third = await orderIn(where);
    expect((await payCash(a, first)).folio).toBe(1);

    // Rechazado antes de tomar el folio.
    expect((await payRaw(cashier.client, second, [card(1)])).error?.message).toBe("invalid");
    expect(await counter(where.branch)).toBe(1);

    // Rechazado DESPUÉS de tomar el folio (la verificación del cierre falla): el contador se
    // deshace con el cobro. Solo alcanzable con el rol de servicio: descuento en una línea
    // que la cuenta no tiene.
    const line = (await db().from("order_items").select("id").eq("order_id", second.orderId).single<{ id: string }>()).data!;
    await pg.query(
      `update public.order_items
          set discount_cents = 1, tax_cents = public._line_tax(line_total_cents - 1, tax_rate_bps, tax_kind)
        where id = $1`,
      [line.id],
    );
    expect((await payRaw(cashier.client, second, [card(3500)])).error?.message).toBe("conflict");
    expect(await counter(where.branch)).toBe(1);

    expect((await payCash(a, third, cashier.client)).folio).toBe(2);
    expect(await folios(where.branch)).toEqual([1, 2]);
  });

  it("una cuenta cancelada no consume folio", async () => {
    const where = await branchWithShift();
    const cancelled = await orderIn(where);
    const res = await a.client.rpc("cancel_order", {
      p_org: a.orgId,
      p_order: cancelled.orderId,
      p_expected_version: cancelled.version,
      p_reason: "Se fueron",
    });
    expect(res.error).toBeNull();
    expect(await counter(where.branch)).toBeNull();
    const paid = await orderIn(where);
    expect((await payCash(a, paid)).folio).toBe(1);
    const row = await one(db().from("orders").select("folio").eq("id", cancelled.orderId).single<{ folio: number | null }>(), "cuenta");
    expect(row.folio).toBeNull();
  });

  it("dos sucursales llevan series independientes desde 1", async () => {
    const x = await branchWithShift();
    const y = await branchWithShift();
    expect((await payCash(a, await orderIn(x))).folio).toBe(1);
    expect((await payCash(a, await orderIn(x))).folio).toBe(2);
    expect((await payCash(a, await orderIn(y))).folio).toBe(1);
    expect((await payCash(a, await orderIn(x))).folio).toBe(3);
    expect((await payCash(a, await orderIn(y))).folio).toBe(2);
    expect(await folios(x.branch)).toEqual([1, 2, 3]);
    expect(await folios(y.branch)).toEqual([1, 2]);
  });

  it("el folio sigue entre turnos de la misma sucursal", async () => {
    const where = await branchWithShift();
    expect((await payCash(a, await orderIn(where))).folio).toBe(1);
    const closed = await a.client.rpc("close_shift", { p_org: a.orgId, p_shift: where.shift, p_counted_cash_cents: 0, p_note: null });
    expect(closed.error).toBeNull();
    const reopened = await a.client.rpc("open_shift", { p_org: a.orgId, p_branch: where.branch, p_opening_cash_cents: 0 });
    expect(reopened.error).toBeNull();
    const next = { branch: where.branch, shift: (reopened.data as { shift_id: string }).shift_id };
    expect((await payCash(a, await orderIn(next))).folio).toBe(2);
  });

  it("folio_counters solo avanza de uno en uno, también para el rol de servicio", async () => {
    const where = await branchWithShift();
    await payCash(a, await orderIn(where));
    const attempts: [string, PromiseLike<{ error: { message: string } | null }>][] = [
      ["saltar", db().from("folio_counters").update({ last_folio: 5 }).eq("branch_id", where.branch)],
      ["retroceder", db().from("folio_counters").update({ last_folio: 0 }).eq("branch_id", where.branch)],
      ["mudar de sucursal", db().from("folio_counters").update({ branch_id: a.branchId }).eq("branch_id", where.branch)],
      ["borrar", db().from("folio_counters").delete().eq("branch_id", where.branch)],
      ["nacer en 7", db().from("folio_counters").insert({ org_id: a.orgId, branch_id: a.branchId, last_folio: 7 })],
    ];
    for (const [what, q] of attempts) {
      expect((await q).error?.message, what).toBe("conflict");
    }
    expect(await counter(where.branch)).toBe(1);
    expect(await counter(a.branchId)).toBeNull();
  });
});
