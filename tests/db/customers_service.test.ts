import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, cleanup, createOrgMember, createOrgWithOwner, type OrgMember, type OrgWithOwner } from "./helpers";
import { addOk, freshOrder, payCash, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";
import {
  adjustStamps,
  getOrderLoyalty,
  getSaleStamps,
  linkCustomer,
  lookupCustomer,
  redeemReward,
  registerCustomer,
  removeReward,
} from "@/lib/customers/service";
import { getOrder, type OrderCtx } from "@/lib/orders/service";

/**
 * Servicio de clientes de la caja (`src/lib/customers/service.ts`) contra la base real (0058):
 * concilia las formas que `tests/lib/customers-service.test.ts` simula con lo que devuelven las
 * funciones de la base, y los errores de la base con las llaves del servicio.
 */

const admin = adminClient();
let a: OrgWithOwner;
let cashier: OrgMember;
let waiter: OrgMember;
let cook: OrgMember;
let cat: KitchenCatalog;
const users: string[] = [];
const PHONE = "+529981234567";

const ctxOf = (db: SupabaseClient, branch: string = a.branchId): OrderCtx => ({ db, orgId: a.orgId, branchId: branch });
let anaId = "";

beforeAll(async () => {
  a = await createOrgWithOwner(`Servicio clientes ${randomUUID().slice(0, 8)}`);
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  cook = await createOrgMember(a.orgId, "cook");
  users.push(a.userId, cashier.userId, waiter.userId, cook.userId);
  cat = await seedKitchenCatalog(a.orgId);
  const category = (
    await admin.from("products").select("category_id").eq("id", cat.bebida).single<{ category_id: string }>()
  ).data!.category_id;
  const program = await admin
    .from("loyalty_programs")
    .insert({ org_id: a.orgId, active: true, stamps_required: 10 })
    .select("id")
    .single<{ id: string }>();
  await admin
    .from("loyalty_targets")
    .insert({ org_id: a.orgId, program_id: program.data!.id, role: "earn", category_id: category });
}, 120_000);

afterAll(async () => {
  await cleanup([a.orgId], users);
}, 60_000);

describe("búsqueda y alta", () => {
  it("no encontrado → data null (la base siempre devuelve objeto)", async () => {
    expect(await lookupCustomer(ctxOf(waiter.client), PHONE)).toEqual({ ok: true, data: null });
  });

  it("alta → CustomerSummary en camelCase, sin teléfono completo; envía la versión del aviso", async () => {
    const r = await registerCustomer(ctxOf(waiter.client), { phoneE164: PHONE, displayName: "Ana" });
    expect(r).toEqual({
      ok: true,
      data: {
        created: true,
        customer: {
          id: expect.any(String),
          displayName: "Ana",
          phoneLast4: "4567",
          isStaff: false,
          balance: 0,
          stamps: 0,
          stampsRequired: 10,
          programActive: true,
        },
      },
    });
    if (!r.ok || !r.data.customer) throw new Error("sin cliente");
    anaId = r.data.customer.id;
    expect(JSON.stringify(r)).not.toContain("+52");
    const row = await admin.from("customers").select("consent_notice_version").eq("id", anaId).single();
    expect(row.data).toEqual({ consent_notice_version: "2026-11-30" });
  });

  it("duplicado → created false y customer null", async () => {
    expect(await registerCustomer(ctxOf(cashier.client), { phoneE164: PHONE, displayName: null })).toEqual({
      ok: true,
      data: { created: false, customer: null },
    });
  });

  it("encontrado → el mismo resumen", async () => {
    const r = await lookupCustomer(ctxOf(cashier.client), PHONE);
    expect(r).toMatchObject({ ok: true, data: { id: anaId, displayName: "Ana", phoneLast4: "4567" } });
  });

  it("errores de la base → llaves del servicio: invalid, forbidden, rate_limited", async () => {
    expect(await lookupCustomer(ctxOf(waiter.client), "9981234567")).toEqual({ ok: false, error: "invalid" });
    expect(await lookupCustomer(ctxOf(cook.client), PHONE)).toEqual({ ok: false, error: "forbidden" });
    const heavy = await createOrgMember(a.orgId, "cashier");
    users.push(heavy.userId);
    const rows = Array.from({ length: 20 }, () => ({
      org_id: a.orgId,
      membership_id: heavy.membershipId,
      event: "customer_lookup_miss",
    }));
    const ins = await admin.from("access_log").insert(rows);
    expect(ins.error).toBeNull();
    expect(await lookupCustomer(ctxOf(heavy.client), PHONE)).toEqual({ ok: false, error: "rate_limited" });
  });
});

describe("cuenta: vínculo, estado y sellos de la venta", () => {
  it("linkCustomer → {version, customerId, customerName}; getOrder trae customer_id; stale se mapea", async () => {
    const o = await freshOrder(a, waiter.client);
    const ctx = ctxOf(waiter.client, o.branch);
    const r = await linkCustomer(ctx, o.orderId, o.version, anaId);
    expect(r).toEqual({ ok: true, data: { version: o.version + 1, customerId: anaId, customerName: "Ana" } });
    const order = await getOrder(ctx, o.orderId);
    expect(order.ok && order.data.customer_id).toBe(anaId);
    expect(await linkCustomer(ctx, o.orderId, o.version, null)).toEqual({ ok: false, error: "stale" });
    const off = await linkCustomer(ctx, o.orderId, o.version + 1, null);
    expect(off).toEqual({ ok: true, data: { version: o.version + 2, customerId: null, customerName: "Ana" } });
  });

  it("getOrderLoyalty con y sin cliente", async () => {
    const o = await freshOrder(a, waiter.client);
    const ctx = ctxOf(waiter.client, o.branch);
    expect(await getOrderLoyalty(ctx, o.orderId)).toEqual({
      ok: true,
      data: { programActive: true, stampsRequired: 10, customer: null, redeem: null },
    });
    await linkCustomer(ctx, o.orderId, o.version, anaId);
    const r = await getOrderLoyalty(ctx, o.orderId);
    expect(r).toMatchObject({ ok: true, data: { customer: { id: anaId, stamps: 0, stampsRequired: 10 } } });
    expect(await getOrderLoyalty(ctx, randomUUID())).toEqual({ ok: false, error: "not_found" });
  });

  it("getSaleStamps: sellos tras cobrar; null sin cliente", async () => {
    const o = await freshOrder(a);
    const ctx = ctxOf(a.client, o.branch);
    const linked = await linkCustomer(ctx, o.orderId, o.version, anaId);
    if (!linked.ok) throw new Error(linked.error);
    o.version = linked.data.version;
    await addOk(a.orgId, a.client, o, cat.bebida, 3, []);
    await payCash(a, o);
    expect(await getSaleStamps(ctxOf(cashier.client, o.branch), o.orderId)).toEqual({
      ok: true,
      data: { stamps: 3, required: 10 },
    });
    const bare = await freshOrder(a);
    await addOk(a.orgId, a.client, bare, cat.bebida, 1, []);
    await payCash(a, bare);
    expect(await getSaleStamps(ctxOf(cashier.client, bare.branch), bare.orderId)).toEqual({ ok: true, data: null });
  });
});

describe("adjustStamps (sin sucursal)", () => {
  it("dueño ajusta → {ledgerId, balance, stamps}; cajero sin comprobante → forbidden; delta 0 → invalid", async () => {
    const before = await lookupCustomer(ctxOf(a.client), PHONE);
    if (!before.ok || !before.data) throw new Error("sin cliente");
    const r = await adjustStamps(
      { db: a.client, orgId: a.orgId },
      { customerId: anaId, delta: -2, reason: "canje manual", requestId: randomUUID(), authorizationId: null },
    );
    expect(r).toEqual({
      ok: true,
      data: { ledgerId: expect.any(String), balance: before.data.balance - 2, stamps: Math.max(0, before.data.balance - 2) },
    });
    const denied = await adjustStamps(
      { db: cashier.client, orgId: a.orgId },
      { customerId: anaId, delta: 1, reason: "x", requestId: randomUUID(), authorizationId: null },
    );
    expect(denied).toEqual({ ok: false, error: "forbidden" });
    const zero = await adjustStamps(
      { db: a.client, orgId: a.orgId },
      { customerId: anaId, delta: 0, reason: "x", requestId: randomUUID(), authorizationId: null },
    );
    expect(zero).toEqual({ ok: false, error: "invalid" });
  });
});

describe("canje de sellos (0059)", () => {
  const PHONE2 = "+529981112233";
  let bobId = "";

  beforeAll(async () => {
    const category = (
      await admin.from("products").select("category_id").eq("id", cat.bebida).single<{ category_id: string }>()
    ).data!.category_id;
    const program = await admin.from("loyalty_programs").select("id").eq("org_id", a.orgId).single<{ id: string }>();
    const t = await admin
      .from("loyalty_targets")
      .insert({ org_id: a.orgId, program_id: program.data!.id, role: "reward", category_id: category });
    expect(t.error).toBeNull();
    const r = await registerCustomer(ctxOf(a.client), { phoneE164: PHONE2, displayName: "Beto" });
    if (!r.ok || !r.data.customer) throw new Error("sin cliente");
    bobId = r.data.customer.id;
    const adj = await adjustStamps(
      { db: a.client, orgId: a.orgId },
      { customerId: bobId, delta: 10, reason: "saldo de prueba", requestId: randomUUID(), authorizationId: null },
    );
    expect(adj.ok).toBe(true);
  }, 60_000);

  it("getOrderLoyalty trae redeem; redeemReward y removeReward cuadran con la base", async () => {
    const o = await freshOrder(a);
    const ctx = ctxOf(a.client, o.branch);
    const linked = await linkCustomer(ctx, o.orderId, o.version, bobId);
    if (!linked.ok) throw new Error(linked.error);
    o.version = linked.data.version;
    const item = await addOk(a.orgId, a.client, o, cat.bebida, 1, []);

    const before = await getOrderLoyalty(ctx, o.orderId);
    expect(before).toMatchObject({
      ok: true,
      data: {
        redeem: {
          available: 10,
          reserved: 0,
          rewardsInOrder: 0,
          canRedeem: true,
          options: [{ itemId: item.item_id, amountCents: 3500 }],
        },
      },
    });

    const red = await redeemReward(ctx, {
      orderId: o.orderId,
      expectedVersion: o.version,
      itemId: item.item_id,
      reason: null,
      authorizationId: null,
    });
    if (!red.ok) throw new Error(red.error);
    expect(red.data).toMatchObject({ rewardId: expect.any(String), amountCents: 3500, discount_cents: 3500 });
    expect(red.data.version).toBe(o.version + 1);

    const mid = await getOrderLoyalty(ctx, o.orderId);
    expect(mid).toMatchObject({ ok: true, data: { redeem: { reserved: 10, rewardsInOrder: 1, canRedeem: false } } });

    const again = { orderId: o.orderId, itemId: item.item_id, reason: null, authorizationId: null };
    expect(await redeemReward(ctx, { ...again, expectedVersion: o.version })).toEqual({ ok: false, error: "stale" });
    expect(await redeemReward(ctx, { ...again, expectedVersion: red.data.version })).toEqual({
      ok: false,
      error: "conflict",
    });

    const rem = await removeReward(ctx, {
      orderId: o.orderId,
      expectedVersion: red.data.version,
      rewardId: red.data.rewardId,
    });
    expect(rem).toEqual({
      ok: true,
      data: {
        version: red.data.version + 1,
        subtotal_cents: expect.any(Number),
        tax_cents: expect.any(Number),
        total_cents: expect.any(Number),
        discount_cents: 0,
      },
    });
    const after = await getOrderLoyalty(ctx, o.orderId);
    expect(after).toMatchObject({ ok: true, data: { redeem: { reserved: 0, rewardsInOrder: 0, canRedeem: true } } });
  });

  it("cuenta sin cliente: redeem es null; mesero sin permiso: forbidden", async () => {
    const o = await freshOrder(a);
    const bare = await getOrderLoyalty(ctxOf(a.client, o.branch), o.orderId);
    expect(bare).toMatchObject({ ok: true, data: { redeem: null } });
    const item = await addOk(a.orgId, a.client, o, cat.bebida, 1, []);
    const linked = await linkCustomer(ctxOf(a.client, o.branch), o.orderId, o.version, bobId);
    if (!linked.ok) throw new Error(linked.error);
    const denied = await redeemReward(ctxOf(waiter.client, o.branch), {
      orderId: o.orderId,
      expectedVersion: linked.data.version,
      itemId: item.item_id,
      reason: null,
      authorizationId: null,
    });
    expect(denied).toEqual({ ok: false, error: "forbidden" });
  });
});
