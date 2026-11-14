import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { closeShiftIn } from "./helpers/orders";

/**
 * Bloque 3A, Tarea 3 (migración 0016): cuentas (`orders`, `order_items`,
 * `order_item_modifiers`), `open_order`, `cancel_order` (solo cuentas sin líneas
 * enviadas) y `close_shift`. Sesiones reales (PostgREST + RLS); el administrador
 * solo prepara y verifica. Las líneas y opciones se siembran con el administrador
 * porque `add_item` llega en la Tarea 4 (los disparadores sí deben permitirlo).
 */

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember;
let waiter: OrgMember;
const orgIds: string[] = [];
const userIds: string[] = [];

/** Catálogo mínimo de A para sembrar líneas y opciones. */
let productId: string;
let modifierId: string;

const db = () => adminClient();

async function one<T>(q: PromiseLike<{ data: T | null; error: { message: string } | null }>, what: string): Promise<T> {
  const { data, error } = await q;
  if (error || !data) throw new Error(`${what}: ${error?.message ?? "sin datos"}`);
  return data;
}

async function newBranch(orgId: string): Promise<string> {
  const row = await one(
    db()
      .from("branches")
      .insert({ org_id: orgId, name: `Sucursal ${randomUUID().slice(0, 6)}` })
      .select("id")
      .single<{ id: string }>(),
    "sucursal",
  );
  return row.id;
}

async function newTable(orgId: string, branchId: string, active = true): Promise<string> {
  const row = await one(
    db()
      .from("dining_tables")
      .insert({ org_id: orgId, branch_id: branchId, name: `Mesa ${randomUUID().slice(0, 6)}`, active })
      .select("id")
      .single<{ id: string }>(),
    "mesa",
  );
  return row.id;
}

async function openShift(client: SupabaseClient, org: string, branch: string, fund = 50000): Promise<string> {
  const res = await client.rpc("open_shift", { p_org: org, p_branch: branch, p_opening_cash_cents: fund });
  if (res.error) throw new Error(`open_shift: ${res.error.message}`);
  return (res.data as { shift_id: string }).shift_id;
}

function openOrder(
  client: SupabaseClient,
  org: string,
  branch: string,
  kind: string,
  table: string | null,
  name: string | null = null,
) {
  return client.rpc("open_order", {
    p_org: org,
    p_branch: branch,
    p_kind: kind,
    p_table: table,
    p_customer_name: name,
  });
}

interface Opened {
  order_id: string;
  version: number;
  table_id: string | null;
  takeout_number: number | null;
  existing: boolean;
}

async function openTakeout(client: SupabaseClient, org: string, branch: string, name: string | null = null) {
  const res = await openOrder(client, org, branch, "takeout", null, name);
  if (res.error) throw new Error(`open_order: ${res.error.message}`);
  return res.data as Opened;
}

function cancel(
  client: SupabaseClient,
  org: string,
  order: string,
  version: number,
  reason: string | null = "Se equivocó",
) {
  return client.rpc("cancel_order", {
    p_org: org,
    p_order: order,
    p_expected_version: version,
    p_reason: reason,
  });
}

/** `close_shift` (firma del Bloque 3B, 0029) contando solo efectivo; ver `closeShiftIn`. */
function closeShift(client: SupabaseClient, org: string, shift: string, counted: number | null, note: string | null = null) {
  return closeShiftIn(client, org, shift, counted, note);
}

function move(client: SupabaseClient, org: string, shift: string, kind: string, amount: number) {
  return client.rpc("add_cash_movement", {
    p_org: org,
    p_shift: shift,
    p_kind: kind,
    p_amount_cents: amount,
    p_reason: "Prueba",
  });
}

/** Sucursal nueva con turno abierto por el cajero. */
async function fresh(org: OrgWithOwner = a) {
  const branch = await newBranch(org.orgId);
  const shift = await openShift(org.client, org.orgId, branch);
  return { branch, shift };
}

const itemRow = (orderId: string, extra: Record<string, unknown> = {}) => ({
  org_id: a.orgId,
  order_id: orderId,
  product_id: productId,
  name_snapshot: "Quesadilla",
  base_price_cents: 4000,
  tax_rate_bps: 1600,
  tax_kind: "rate",
  qty: 1,
  added_by: a.membershipId,
  line_total_cents: 4000,
  tax_cents: 552,
  ...extra,
});

async function seedItem(orderId: string, extra: Record<string, unknown> = {}): Promise<string> {
  const row = await one(
    db().from("order_items").insert(itemRow(orderId, extra)).select("id").single<{ id: string }>(),
    "línea",
  );
  return row.id;
}

async function seedModifier(itemId: string): Promise<string> {
  const row = await one(
    db()
      .from("order_item_modifiers")
      .insert({
        org_id: a.orgId,
        item_id: itemId,
        modifier_id: modifierId,
        name_snapshot: "Chorizo",
        section_name_snapshot: "Verde",
        price_cents: 0,
      })
      .select("id")
      .single<{ id: string }>(),
    "opción",
  );
  return row.id;
}

/** Marca la línea como enviada (transición única sent_at/round), como lo hará send_to_kitchen. */
async function markSent(itemId: string) {
  const res = await db()
    .from("order_items")
    .update({ sent_at: new Date().toISOString(), round: 1 })
    .eq("id", itemId);
  expect(res.error).toBeNull();
}

const orderOf = async (id: string) =>
  one(db().from("orders").select("*").eq("id", id).single<Record<string, unknown>>(), "cuenta");

async function seedCatalog(orgId: string) {
  const category = await one(
    db().from("categories").insert({ org_id: orgId, name: "Antojitos", sort_order: 1 }).select("id").single<{ id: string }>(),
    "categoría",
  );
  const tax = await one(
    db().from("taxes").select("id").eq("org_id", orgId).eq("name", "IVA 16 %").single<{ id: string }>(),
    "impuesto",
  );
  const product = await one(
    db()
      .from("products")
      .insert({ org_id: orgId, category_id: category.id, tax_id: tax.id, name: "Quesadilla", base_price_cents: 4000 })
      .select("id")
      .single<{ id: string }>(),
    "producto",
  );
  const group = await one(
    db()
      .from("modifier_groups")
      .insert({ org_id: orgId, name: "Complementos", min_select: 0, max_select: 5, sort_order: 1 })
      .select("id")
      .single<{ id: string }>(),
    "grupo",
  );
  const modifier = await one(
    db()
      .from("modifiers")
      .insert({ org_id: orgId, group_id: group.id, name: "Crema", price_cents: 800, sort_order: 1 })
      .select("id")
      .single<{ id: string }>(),
    "opción de catálogo",
  );
  return { productId: product.id, modifierId: modifier.id };
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Cuentas A ${run}`);
  b = await createOrgWithOwner(`Cuentas B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(cashier.userId, waiter.userId);
  ({ productId, modifierId } = await seedCatalog(a.orgId));
}, 60_000);

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

describe("open_order", () => {
  it("sin turno abierto falla con no_open_shift (mesa y para llevar)", async () => {
    const branch = await newBranch(a.orgId);
    const table = await newTable(a.orgId, branch);
    for (const res of [
      await openOrder(cashier.client, a.orgId, branch, "dine_in", table),
      await openOrder(cashier.client, a.orgId, branch, "takeout", null),
    ]) {
      expect(res.error?.message).toBe("no_open_shift");
      expect(res.error?.code).toBe("P0001");
    }
    const { count } = await db().from("orders").select("id", { count: "exact", head: true }).eq("branch_id", branch);
    expect(count).toBe(0);
  });

  it("abre una cuenta de mesa y abrirla otra vez devuelve la misma con existing true", async () => {
    const { branch, shift } = await fresh();
    const table = await newTable(a.orgId, branch);
    const first = await openOrder(waiter.client, a.orgId, branch, "dine_in", table, "  Familia López  ");
    expect(first.error).toBeNull();
    const o1 = first.data as Opened;
    expect(o1).toMatchObject({ version: 1, table_id: table, takeout_number: null, existing: false });
    const row = await orderOf(o1.order_id);
    expect(row).toMatchObject({
      org_id: a.orgId,
      branch_id: branch,
      shift_id: shift,
      kind: "dine_in",
      table_id: table,
      takeout_number: null,
      customer_name: "Familia López",
      status: "open",
      version: 1,
      subtotal_cents: 0,
      tax_cents: 0,
      total_cents: 0,
      opened_by: waiter.membershipId,
      split_from_order_id: null,
    });
    const again = await openOrder(cashier.client, a.orgId, branch, "dine_in", table);
    expect(again.error).toBeNull();
    expect(again.data).toEqual({ ...o1, existing: true });
    const { count } = await db().from("orders").select("id", { count: "exact", head: true }).eq("table_id", table);
    expect(count).toBe(1);
  });

  it("una mesa con cuenta cancelada admite una cuenta nueva", async () => {
    const { branch } = await fresh();
    const table = await newTable(a.orgId, branch);
    const o1 = (await openOrder(cashier.client, a.orgId, branch, "dine_in", table)).data as Opened;
    expect((await cancel(cashier.client, a.orgId, o1.order_id, 1)).error).toBeNull();
    const o2 = (await openOrder(cashier.client, a.orgId, branch, "dine_in", table)).data as Opened;
    expect(o2.existing).toBe(false);
    expect(o2.order_id).not.toBe(o1.order_id);
  });

  it("dos cuentas para llevar reciben 1 y 2 en el turno y 1 de nuevo en el turno siguiente", async () => {
    const { branch, shift } = await fresh();
    const t1 = await openTakeout(cashier.client, a.orgId, branch, "Ana");
    const t2 = await openTakeout(waiter.client, a.orgId, branch);
    expect([t1.takeout_number, t2.takeout_number]).toEqual([1, 2]);
    expect(t1.table_id).toBeNull();
    expect((await orderOf(t1.order_id)).customer_name).toBe("Ana");
    for (const t of [t1, t2]) expect((await cancel(cashier.client, a.orgId, t.order_id, 1)).error).toBeNull();
    expect((await closeShift(cashier.client, a.orgId, shift, 50000)).error).toBeNull();
    await openShift(cashier.client, a.orgId, branch);
    expect((await openTakeout(cashier.client, a.orgId, branch)).takeout_number).toBe(1);
  });

  it("los números para llevar no se repiten con aperturas simultáneas de dos sesiones", async () => {
    const { branch } = await fresh();
    const calls = [cashier, waiter, cashier, waiter, cashier, waiter].map((m) =>
      openOrder(m.client, a.orgId, branch, "takeout", null),
    );
    const results = await Promise.all(calls);
    for (const r of results) expect(r.error).toBeNull();
    const numbers = results.map((r) => (r.data as Opened).takeout_number).sort();
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("aperturas simultáneas de la misma mesa dejan una sola cuenta", async () => {
    const { branch } = await fresh();
    const table = await newTable(a.orgId, branch);
    const results = await Promise.all(
      [cashier, waiter, cashier, waiter].map((m) => openOrder(m.client, a.orgId, branch, "dine_in", table)),
    );
    for (const r of results) expect(r.error).toBeNull();
    const ids = new Set(results.map((r) => (r.data as Opened).order_id));
    expect(ids.size).toBe(1);
    expect(results.filter((r) => (r.data as Opened).existing === false)).toHaveLength(1);
    const { count } = await db().from("orders").select("id", { count: "exact", head: true }).eq("table_id", table);
    expect(count).toBe(1);
  });

  it("una mesa inactiva, inexistente, de otra sucursal o de otro negocio se rechaza", async () => {
    const { branch } = await fresh();
    const otherBranch = await newBranch(a.orgId);
    const inactive = await newTable(a.orgId, branch, false);
    const elsewhere = await newTable(a.orgId, otherBranch);
    const foreign = await newTable(b.orgId, b.branchId);
    const cases: Array<[string, string, string]> = [
      ["inactiva", inactive, "invalid"],
      ["de otra sucursal", elsewhere, "not_found"],
      ["inexistente", randomUUID(), "not_found"],
      ["de otro negocio", foreign, "not_found"],
    ];
    for (const [label, table, message] of cases) {
      const res = await openOrder(cashier.client, a.orgId, branch, "dine_in", table);
      expect(res.error?.message, label).toBe(message);
      expect(res.error?.code, label).toBe("P0001");
    }
    const { count } = await db().from("orders").select("id", { count: "exact", head: true }).eq("branch_id", branch);
    expect(count).toBe(0);
  });

  it("argumentos inválidos: tipo, mesa faltante o sobrante y nombre largo", async () => {
    const { branch } = await fresh();
    const table = await newTable(a.orgId, branch);
    const cases: Array<[string, PromiseLike<{ error: { message: string } | null }>]> = [
      ["tipo desconocido", openOrder(cashier.client, a.orgId, branch, "delivery", null)],
      ["tipo nulo", openOrder(cashier.client, a.orgId, branch, null as unknown as string, null)],
      ["mesa sin mesa", openOrder(cashier.client, a.orgId, branch, "dine_in", null)],
      ["para llevar con mesa", openOrder(cashier.client, a.orgId, branch, "takeout", table)],
      ["nombre largo", openOrder(cashier.client, a.orgId, branch, "takeout", null, "x".repeat(121))],
    ];
    for (const [label, call] of cases) expect((await call).error?.message, label).toBe("invalid");
    // Un nombre en blanco se guarda como nulo.
    const o = await openTakeout(cashier.client, a.orgId, branch, "   ");
    expect((await orderOf(o.order_id)).customer_name).toBeNull();
  });

  it("un mesero abre cuentas pero no turnos", async () => {
    const branch = await newBranch(a.orgId);
    const noShift = await waiter.client.rpc("open_shift", {
      p_org: a.orgId,
      p_branch: branch,
      p_opening_cash_cents: 0,
    });
    expect(noShift.error?.message).toBe("forbidden");
    await openShift(cashier.client, a.orgId, branch);
    expect((await openOrder(waiter.client, a.orgId, branch, "takeout", null)).error).toBeNull();
  });

  it("sin order.manage (permiso quitado al rol) falla con forbidden 42501", async () => {
    const org = await createOrgWithOwner(`Cuentas permisos ${randomUUID().slice(0, 6)}`);
    orgIds.push(org.orgId);
    userIds.push(org.userId);
    const member = await createOrgMember(org.orgId, "waiter");
    userIds.push(member.userId);
    await openShift(org.client, org.orgId, org.branchId);
    expect((await openOrder(member.client, org.orgId, org.branchId, "takeout", null)).error).toBeNull();
    await db()
      .from("role_permissions")
      .delete()
      .eq("org_id", org.orgId)
      .eq("role", "waiter")
      .eq("permission_key", "order.manage");
    const res = await openOrder(member.client, org.orgId, org.branchId, "takeout", null);
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
  });

  it("p_org de otro negocio, p_branch ajena y sin sesión se rechazan", async () => {
    const { branch } = await fresh();
    await openShift(b.client, b.orgId, b.branchId);
    const foreignOrg = await openOrder(cashier.client, b.orgId, b.branchId, "takeout", null);
    expect(foreignOrg.error?.message).toBe("forbidden");
    expect(foreignOrg.error?.code).toBe("42501");
    const foreignBranch = await openOrder(cashier.client, a.orgId, b.branchId, "takeout", null);
    expect(foreignBranch.error?.message).toBe("forbidden");
    expect(foreignBranch.error?.code).toBe("42501");
    const anon = await openOrder(anonClient(), a.orgId, branch, "takeout", null);
    expect(anon.error?.code).toBe("42501");
    const { count } = await db().from("orders").select("id", { count: "exact", head: true }).eq("org_id", b.orgId);
    expect(count).toBe(0);
  });
});

describe("cancel_order", () => {
  it("cancelar una cuenta vacía con motivo la deja cancelled y sube la versión", async () => {
    const { branch } = await fresh();
    const o = await openTakeout(waiter.client, a.orgId, branch);
    const res = await cancel(waiter.client, a.orgId, o.order_id, 1, "  Cliente se fue  ");
    expect(res.error).toBeNull();
    expect(res.data).toMatchObject({ order_id: o.order_id, version: 2, status: "cancelled" });
    expect(await orderOf(o.order_id)).toMatchObject({
      status: "cancelled",
      version: 2,
      cancelled_by: waiter.membershipId,
      cancel_reason: "Cliente se fue",
    });
    expect((await orderOf(o.order_id)).cancelled_at).toBeTruthy();
  });

  it("con versión vieja falla con stale y no escribe", async () => {
    const { branch } = await fresh();
    const o = await openTakeout(cashier.client, a.orgId, branch);
    const res = await cancel(cashier.client, a.orgId, o.order_id, 7);
    expect(res.error?.message).toBe("stale");
    expect(res.error?.code).toBe("P0001");
    expect(await orderOf(o.order_id)).toMatchObject({ status: "open", version: 1 });
  });

  it("sin motivo, en blanco, largo o sin versión falla con invalid", async () => {
    const { branch } = await fresh();
    const o = await openTakeout(cashier.client, a.orgId, branch);
    for (const reason of [null, "", "   ", "x".repeat(201)]) {
      expect((await cancel(cashier.client, a.orgId, o.order_id, 1, reason)).error?.message, String(reason)).toBe("invalid");
    }
    const noVersion = await cashier.client.rpc("cancel_order", {
      p_org: a.orgId,
      p_order: o.order_id,
      p_expected_version: null,
      p_reason: "Motivo",
    });
    expect(noVersion.error?.message).toBe("invalid");
    expect((await orderOf(o.order_id)).status).toBe("open");
  });

  it("una cuenta ya cancelada falla con conflict; con una línea enviada y sin autorización, forbidden (Tarea 6)", async () => {
    const { branch } = await fresh();
    const o = await openTakeout(cashier.client, a.orgId, branch);
    expect((await cancel(cashier.client, a.orgId, o.order_id, 1)).error).toBeNull();
    const twice = await cancel(cashier.client, a.orgId, o.order_id, 2);
    expect(twice.error?.message).toBe("conflict");
    expect(twice.error?.code).toBe("P0001");

    const sent = await openTakeout(cashier.client, a.orgId, branch);
    const item = await seedItem(sent.order_id);
    await markSent(item);
    const res = await cancel(cashier.client, a.orgId, sent.order_id, 1);
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
    expect(await orderOf(sent.order_id)).toMatchObject({ status: "open", version: 1 });
  });

  it("una cuenta con líneas sin enviar se puede cancelar", async () => {
    const { branch } = await fresh();
    const o = await openTakeout(cashier.client, a.orgId, branch);
    const item = await seedItem(o.order_id);
    const res = await cancel(cashier.client, a.orgId, o.order_id, 1, "Se fueron");
    expect(res.error).toBeNull();
    expect(res.data).toMatchObject({ status: "cancelled", voided_items: 1 });
    // Cancelar anula TODAS las líneas (también las sin enviar): totales en 0.
    expect(await orderOf(o.order_id)).toMatchObject({
      status: "cancelled",
      total_cents: 0,
      tax_cents: 0,
      subtotal_cents: 0,
      authorized_by: null,
    });
    const row = await one(db().from("order_items").select("*").eq("id", item).single<Record<string, unknown>>(), "línea");
    expect(row).toMatchObject({
      status: "void",
      void_reason: "Se fueron",
      voided_by: cashier.membershipId,
      authorized_by: null,
      sent_at: null,
      round: null,
    });
    expect(row.voided_at).toBeTruthy();
  });

  it("sin order.manage, de otro negocio, inexistente o p_org ajeno se rechaza", async () => {
    const { branch } = await fresh();
    const o = await openTakeout(cashier.client, a.orgId, branch);
    const foreignOrder = await openTakeout(b.client, b.orgId, (await fresh(b)).branch);

    const stranger = await createOrgMember(b.orgId, "cashier");
    userIds.push(stranger.userId);
    // Un miembro de otro negocio: su p_org no es el de la cuenta (forbidden) y, con el suyo, no la ve (not_found).
    const viaTheirOrg = await cancel(stranger.client, a.orgId, o.order_id, 1);
    expect(viaTheirOrg.error?.message).toBe("forbidden");
    expect(viaTheirOrg.error?.code).toBe("42501");
    const viaOwnOrg = await cancel(stranger.client, b.orgId, o.order_id, 1);
    expect(viaOwnOrg.error?.message).toBe("not_found");

    // Mi negocio, cuenta del otro: no existe para mí.
    const crossed = await cancel(cashier.client, a.orgId, foreignOrder.order_id, 1);
    expect(crossed.error?.message).toBe("not_found");
    expect((await cancel(cashier.client, a.orgId, randomUUID(), 1)).error?.message).toBe("not_found");
    expect((await orderOf(o.order_id)).status).toBe("open");
    expect((await orderOf(foreignOrder.order_id)).status).toBe("open");
  });
});

describe("inmutabilidad (disparadores, también con el rol de servicio)", () => {
  it("una cuenta cancelada no se modifica por UPDATE directo ni recibe líneas ni se borra", async () => {
    const { branch } = await fresh();
    const o = await openTakeout(cashier.client, a.orgId, branch);
    const item = await seedItem(o.order_id);
    expect((await cancel(cashier.client, a.orgId, o.order_id, 1)).error).toBeNull();

    for (const patch of [
      { customer_name: "Otro" },
      { status: "open" },
      { total_cents: 1 },
      { version: 99 },
      { cancel_reason: "otro" },
    ]) {
      const res = await db().from("orders").update(patch).eq("id", o.order_id);
      expect(res.error?.message, JSON.stringify(patch)).toBe("conflict");
    }
    expect((await orderOf(o.order_id)).customer_name).toBeNull();
    expect((await db().from("orders").delete().eq("id", o.order_id)).error?.message).toBe("conflict");

    const newItem = await db().from("order_items").insert(itemRow(o.order_id));
    expect(newItem.error?.message).toBe("conflict");
    expect((await db().from("order_items").update({ qty: 5 }).eq("id", item)).error?.message).toBe("conflict");
    expect((await db().from("order_items").delete().eq("id", item)).error?.message).toBe("conflict");
    const newMod = await db()
      .from("order_item_modifiers")
      .insert({
        org_id: a.orgId,
        item_id: item,
        modifier_id: modifierId,
        name_snapshot: "Crema",
        section_name_snapshot: null,
        price_cents: 800,
      });
    expect(newMod.error?.message).toBe("conflict");
  });

  it("una cuenta abierta no cambia de turno, sucursal, mesa, tipo ni número y no se borra", async () => {
    const { branch } = await fresh();
    const table = await newTable(a.orgId, branch);
    const o = (await openOrder(cashier.client, a.orgId, branch, "dine_in", table)).data as Opened;
    const otherBranch = await newBranch(a.orgId);
    const otherShift = await openShift(a.client, a.orgId, otherBranch);
    const patches = [
      { shift_id: otherShift },
      { branch_id: otherBranch },
      { table_id: await newTable(a.orgId, branch) },
      { opened_by: waiter.membershipId },
      { version: 0 },
    ];
    for (const patch of patches) {
      const res = await db().from("orders").update(patch).eq("id", o.order_id);
      expect(res.error?.message, JSON.stringify(patch)).toBe("conflict");
    }
    expect((await db().from("orders").delete().eq("id", o.order_id)).error?.message).toBe("conflict");
    // El nombre sí se puede cambiar mientras está abierta.
    expect((await db().from("orders").update({ customer_name: "Mesa de Luis" }).eq("id", o.order_id)).error).toBeNull();
  });

  it("solo se crean cuentas abiertas, versión 1, en turno abierto y de su sucursal", async () => {
    const { branch, shift } = await fresh();
    const base = {
      org_id: a.orgId,
      branch_id: branch,
      shift_id: shift,
      kind: "takeout",
      takeout_number: 99,
      opened_by: a.membershipId,
    };
    expect((await db().from("orders").insert({ ...base, status: "cancelled" })).error).not.toBeNull();
    expect((await db().from("orders").insert({ ...base, version: 5 })).error?.message).toBe("conflict");
    const otherBranch = await newBranch(a.orgId);
    expect((await db().from("orders").insert({ ...base, branch_id: otherBranch })).error?.message).toBe("invalid");
    const table = await newTable(a.orgId, otherBranch);
    const wrongTable = await db()
      .from("orders")
      .insert({ ...base, kind: "dine_in", takeout_number: null, table_id: table });
    expect(wrongTable.error?.message).toBe("invalid");
    // Restricciones de forma: mesa sin table_id y para llevar sin número.
    expect((await db().from("orders").insert({ ...base, kind: "dine_in", takeout_number: null })).error?.code).toBe("23514");
    expect((await db().from("orders").insert({ ...base, takeout_number: null })).error?.code).toBe("23514");
    expect((await db().from("orders").insert({ ...base, customer_name: " x " })).error?.code).toBe("23514");
    expect((await db().from("orders").insert(base)).error).toBeNull();
    // Mismo número en el mismo turno: índice único.
    expect((await db().from("orders").insert(base)).error?.code).toBe("23505");
  });

  it("no existe índice único de una cuenta abierta por mesa (cuentas hermanas posibles)", async () => {
    const { branch, shift } = await fresh();
    const table = await newTable(a.orgId, branch);
    const o = (await openOrder(cashier.client, a.orgId, branch, "dine_in", table)).data as Opened;
    const sibling = await db().from("orders").insert({
      org_id: a.orgId,
      branch_id: branch,
      shift_id: shift,
      kind: "dine_in",
      table_id: table,
      opened_by: a.membershipId,
      split_from_order_id: o.order_id,
    });
    expect(sibling.error).toBeNull();
  });

  it("una línea enviada no se edita ni se borra; solo pasa a void con sus datos de anulación", async () => {
    const { branch } = await fresh();
    const o = await openTakeout(cashier.client, a.orgId, branch);
    const item = await seedItem(o.order_id);
    const mod = await seedModifier(item);
    // Sin enviar: se puede editar.
    expect((await db().from("order_items").update({ qty: 2, note: "sin cebolla", line_total_cents: 8000 }).eq("id", item)).error).toBeNull();
    // Copias inmutables aun sin enviar.
    for (const patch of [
      { name_snapshot: "Otro" },
      { base_price_cents: 1 },
      { tax_rate_bps: 0 },
      { tax_kind: "exempt" },
      { product_id: randomUUID() },
      { order_id: randomUUID() },
      { added_by: waiter.membershipId },
    ]) {
      expect((await db().from("order_items").update(patch).eq("id", item)).error, JSON.stringify(patch)).not.toBeNull();
    }
    // sent_at y round juntos; round sin sent_at no existe.
    expect((await db().from("order_items").update({ round: 1 }).eq("id", item)).error).not.toBeNull();
    const sentAt = new Date().toISOString();
    expect((await db().from("order_items").update({ sent_at: sentAt, round: 1, qty: 3 }).eq("id", item)).error?.message).toBe("conflict");
    expect((await db().from("order_items").update({ sent_at: sentAt, round: 1 }).eq("id", item)).error).toBeNull();

    // Enviada: nada se edita, ni se borra, ni se mueve sent_at/round.
    for (const patch of [
      { qty: 9 },
      { note: "otra" },
      { line_total_cents: 1 },
      { tax_cents: 1 },
      { sent_at: new Date(Date.now() + 1000).toISOString() },
      { round: 2 },
      { sent_at: null, round: null },
      { name_snapshot: "Otro" },
    ]) {
      expect((await db().from("order_items").update(patch).eq("id", item)).error?.message, JSON.stringify(patch)).toBe("conflict");
    }
    expect((await db().from("order_items").delete().eq("id", item)).error?.message).toBe("conflict");
    // Sus opciones tampoco se tocan.
    expect((await db().from("order_item_modifiers").delete().eq("id", mod)).error?.message).toBe("conflict");
    expect((await db().from("order_item_modifiers").update({ price_cents: 5 }).eq("id", mod)).error?.message).toBe("conflict");
    // Anular sin datos de anulación, o cambiando otra cosa a la vez, no se permite.
    expect((await db().from("order_items").update({ status: "void" }).eq("id", item)).error).not.toBeNull();
    const voidData = { voided_by: a.membershipId, void_reason: "Error del mesero", voided_at: sentAt };
    expect((await db().from("order_items").update({ status: "void", qty: 1, ...voidData }).eq("id", item)).error?.message).toBe("conflict");
    expect((await db().from("order_items").update({ status: "void", ...voidData, authorized_by: a.membershipId }).eq("id", item)).error).toBeNull();
    // Anulada es final.
    expect((await db().from("order_items").update({ status: "active" }).eq("id", item)).error).not.toBeNull();
    expect((await db().from("order_items").update({ void_reason: "otro" }).eq("id", item)).error?.message).toBe("conflict");
    expect((await db().from("order_items").delete().eq("id", item)).error?.message).toBe("conflict");
  });

  it("una línea sin enviar se borra con sus opciones; no se insertan líneas ya enviadas ni anuladas", async () => {
    const { branch } = await fresh();
    const o = await openTakeout(cashier.client, a.orgId, branch);
    const item = await seedItem(o.order_id);
    await seedModifier(item);
    expect((await db().from("order_items").delete().eq("id", item)).error).toBeNull();
    const { count } = await db().from("order_item_modifiers").select("id", { count: "exact", head: true }).eq("item_id", item);
    expect(count).toBe(0);
    for (const extra of [
      { sent_at: new Date().toISOString(), round: 1 },
      { status: "void", voided_by: a.membershipId, void_reason: "x", voided_at: new Date().toISOString() },
    ]) {
      expect((await db().from("order_items").insert(itemRow(o.order_id, extra))).error?.message, JSON.stringify(extra)).toBe("conflict");
    }
    // Restricciones de forma de la línea.
    expect((await db().from("order_items").insert(itemRow(o.order_id, { qty: 0 }))).error?.code).toBe("23514");
    expect((await db().from("order_items").insert(itemRow(o.order_id, { note: "x".repeat(201) }))).error?.code).toBe("23514");
    expect((await db().from("order_items").insert(itemRow(o.order_id, { tax_kind: "otro" }))).error?.code).toBe("23514");
    expect((await db().from("order_items").insert(itemRow(randomUUID()))).error?.code).toBe("23503");
  });
});

describe("close_shift", () => {
  it("con una cuenta abierta falla con open_orders; cancelada, calcula esperado y diferencia", async () => {
    const { branch, shift } = await fresh();
    const o = await openTakeout(cashier.client, a.orgId, branch);
    expect((await move(cashier.client, a.orgId, shift, "in", 2000)).error).toBeNull();
    expect((await move(cashier.client, a.orgId, shift, "out", 500)).error).toBeNull();
    expect((await move(cashier.client, a.orgId, shift, "out", 300)).error).toBeNull();

    const blocked = await closeShift(cashier.client, a.orgId, shift, 51000);
    expect(blocked.error?.message).toBe("open_orders");
    expect(blocked.error?.code).toBe("P0001");
    expect((await db().from("shifts").select("status").eq("id", shift).single()).data?.status).toBe("open");

    expect((await cancel(cashier.client, a.orgId, o.order_id, 1)).error).toBeNull();
    const res = await closeShift(cashier.client, a.orgId, shift, 51000, "  Todo bien  ");
    expect(res.error).toBeNull();
    // 50 000 de fondo + 2 000 − 500 − 300 = 51 200 esperado; contado 51 000 → −200.
    expect(res.data).toMatchObject({
      shift_id: shift,
      expected_cash_cents: 51200,
      counted_cash_cents: 51000,
      difference_cents: -200,
    });
    const row = await one(db().from("shifts").select("*").eq("id", shift).single<Record<string, unknown>>(), "turno");
    expect(row).toMatchObject({
      status: "closed",
      closed_by: cashier.membershipId,
      expected_cash_cents: 51200,
      counted_cash_cents: 51000,
      difference_cents: -200,
      note: "Todo bien",
      opening_cash_cents: 50000,
    });
    expect(row.closed_at).toBeTruthy();
  });

  it("sobrante positivo, turno sin movimientos y nota vacía como nula", async () => {
    const { shift } = await fresh();
    const res = await closeShift(cashier.client, a.orgId, shift, 50500, "  ");
    expect(res.error).toBeNull();
    expect(res.data).toMatchObject({ expected_cash_cents: 50000, difference_cents: 500 });
    expect((await db().from("shifts").select("note").eq("id", shift).single()).data?.note).toBeNull();
  });

  it("un turno cerrado es inmutable, no se cierra dos veces y ya no admite cuentas ni movimientos", async () => {
    const { branch, shift } = await fresh();
    expect((await closeShift(cashier.client, a.orgId, shift, 50000)).error).toBeNull();
    const again = await closeShift(cashier.client, a.orgId, shift, 50000);
    // Bloque 3B (0029): cerrar un turno ya cerrado es `conflict` (antes `no_open_shift`).
    expect(again.error?.message).toBe("conflict");
    expect((await db().from("shifts").update({ note: "otra" }).eq("id", shift)).error?.message).toBe("conflict");
    expect((await openOrder(cashier.client, a.orgId, branch, "takeout", null)).error?.message).toBe("no_open_shift");
    expect((await move(cashier.client, a.orgId, shift, "in", 100)).error?.message).toBe("no_open_shift");
  });

  it("permisos y argumentos: mesero forbidden, contado negativo o nota larga invalid, turno ajeno not_found", async () => {
    const { shift } = await fresh();
    const denied = await closeShift(waiter.client, a.orgId, shift, 50000);
    expect(denied.error?.message).toBe("forbidden");
    expect(denied.error?.code).toBe("42501");
    expect((await closeShift(cashier.client, a.orgId, shift, -1)).error?.message).toBe("invalid");
    expect((await closeShift(cashier.client, a.orgId, shift, null)).error?.message).toBe("invalid");
    expect((await closeShift(cashier.client, a.orgId, shift, 0, "x".repeat(501))).error?.message).toBe("invalid");
    expect((await closeShift(cashier.client, a.orgId, randomUUID(), 0)).error?.message).toBe("not_found");
    // Turno de B: con p_org de B es forbidden; con el mío, not_found.
    const foreign = await openShift(b.client, b.orgId, await newBranch(b.orgId));
    expect((await closeShift(cashier.client, b.orgId, foreign, 0)).error?.message).toBe("forbidden");
    expect((await closeShift(cashier.client, a.orgId, foreign, 0)).error?.message).toBe("not_found");
    expect((await db().from("shifts").select("status").eq("id", foreign).single()).data?.status).toBe("open");
    expect((await db().from("shifts").select("status").eq("id", shift).single()).data?.status).toBe("open");
  });

  it("cerrar y abrir cuenta a la vez nunca deja una cuenta abierta en un turno cerrado", async () => {
    for (let i = 0; i < 4; i++) {
      const { branch, shift } = await fresh();
      const [opened, closed] = await Promise.all([
        openOrder(cashier.client, a.orgId, branch, "takeout", null),
        closeShift(a.client, a.orgId, shift, 50000),
      ]);
      const { data: open } = await db().from("orders").select("id").eq("shift_id", shift).eq("status", "open");
      const { data: shiftRow } = await db().from("shifts").select("status").eq("id", shift).single();
      if (closed.error === null) {
        expect(opened.error?.message).toBe("no_open_shift");
        expect(open).toHaveLength(0);
        expect(shiftRow?.status).toBe("closed");
      } else {
        expect(closed.error.message).toBe("open_orders");
        expect(opened.error).toBeNull();
        expect(open).toHaveLength(1);
        expect(shiftRow?.status).toBe("open");
      }
    }
  });
});

describe("escritura directa, lectura y borrado del negocio", () => {
  it("ningún cliente (ni el dueño) escribe en orders, order_items ni order_item_modifiers (42501)", async () => {
    const { branch, shift } = await fresh();
    const o = await openTakeout(cashier.client, a.orgId, branch);
    const item = await seedItem(o.order_id);
    const mod = await seedModifier(item);
    const before = await orderOf(o.order_id);
    for (const client of [a.client, cashier.client, waiter.client]) {
      const ins = await client.from("orders").insert({
        org_id: a.orgId,
        branch_id: branch,
        shift_id: shift,
        kind: "takeout",
        takeout_number: 50,
        opened_by: a.membershipId,
      });
      expect(ins.error?.code).toBe("42501");
      expect((await client.from("orders").update({ total_cents: 1 }).eq("id", o.order_id)).error?.code).toBe("42501");
      expect((await client.from("orders").delete().eq("id", o.order_id)).error?.code).toBe("42501");
      expect((await client.from("order_items").insert(itemRow(o.order_id))).error?.code).toBe("42501");
      expect((await client.from("order_items").update({ qty: 4 }).eq("id", item)).error?.code).toBe("42501");
      expect((await client.from("order_items").delete().eq("id", item)).error?.code).toBe("42501");
      const insMod = await client.from("order_item_modifiers").insert({
        org_id: a.orgId,
        item_id: item,
        modifier_id: modifierId,
        name_snapshot: "x",
        price_cents: 0,
      });
      expect(insMod.error?.code).toBe("42501");
      expect((await client.from("order_item_modifiers").update({ price_cents: 1 }).eq("id", mod)).error?.code).toBe("42501");
      expect((await client.from("order_item_modifiers").delete().eq("id", mod)).error?.code).toBe("42501");
    }
    expect(await orderOf(o.order_id)).toEqual(before);
    const anon = anonClient();
    expect((await anon.from("orders").insert({ org_id: a.orgId })).error?.code).toBe("42501");
  });

  it("los miembros leen las cuentas de su negocio y un miembro de otro negocio no las ve", async () => {
    const { branch } = await fresh();
    const o = await openTakeout(cashier.client, a.orgId, branch);
    const item = await seedItem(o.order_id);
    await seedModifier(item);
    for (const client of [a.client, cashier.client, waiter.client]) {
      expect((await client.from("orders").select("id").eq("id", o.order_id)).data).toEqual([{ id: o.order_id }]);
      expect((await client.from("order_items").select("id").eq("id", item)).data).toHaveLength(1);
      expect((await client.from("order_item_modifiers").select("id").eq("item_id", item)).data).toHaveLength(1);
    }
    for (const table of ["orders", "order_items", "order_item_modifiers"]) {
      const { data } = await b.client.from(table).select("id").eq("org_id", a.orgId);
      expect(data, table).toEqual([]);
    }
    const anon = await anonClient().from("orders").select("id").eq("id", o.order_id);
    expect(anon.data ?? []).toEqual([]);
  });

  it("las claves a mesas, turnos, productos, opciones, sucursales y membresías no se pueden borrar con cuentas (23503)", async () => {
    const { branch, shift } = await fresh();
    const table = await newTable(a.orgId, branch);
    const o = (await openOrder(cashier.client, a.orgId, branch, "dine_in", table)).data as Opened;
    const item = await seedItem(o.order_id);
    await seedModifier(item);
    const attempts: Array<[string, PromiseLike<{ error: { code?: string } | null }>]> = [
      ["mesa", db().from("dining_tables").delete().eq("id", table)],
      ["turno", db().from("shifts").delete().eq("id", shift)],
      ["producto", db().from("products").delete().eq("id", productId)],
      ["opción", db().from("modifiers").delete().eq("id", modifierId)],
      ["sucursal", db().from("branches").delete().eq("id", branch)],
    ];
    for (const [label, call] of attempts) {
      const res = await call;
      expect(res.error, label).not.toBeNull();
    }
    expect((await db().from("dining_tables").select("id").eq("id", table)).data).toHaveLength(1);
    expect((await db().from("products").select("id").eq("id", productId)).data).toHaveLength(1);
    expect((await db().from("modifiers").select("id").eq("id", modifierId)).data).toHaveLength(1);
    expect(await orderOf(o.order_id)).toMatchObject({ status: "open" });
  });

  it("borrar un negocio con cuentas, líneas y opciones funciona (cascada)", async () => {
    const org = await createOrgWithOwner(`Cuentas cascada ${randomUUID().slice(0, 6)}`);
    userIds.push(org.userId);
    const cat = await seedCatalog(org.orgId);
    const shift = await openShift(org.client, org.orgId, org.branchId);
    const table = await newTable(org.orgId, org.branchId);
    const dineIn = (await openOrder(org.client, org.orgId, org.branchId, "dine_in", table)).data as Opened;
    const takeout = await openTakeout(org.client, org.orgId, org.branchId);
    const base = (orderId: string) => ({
      org_id: org.orgId,
      order_id: orderId,
      product_id: cat.productId,
      name_snapshot: "Quesadilla",
      base_price_cents: 4000,
      tax_rate_bps: 1600,
      tax_kind: "rate",
      qty: 1,
      added_by: org.membershipId,
      line_total_cents: 4000,
      tax_cents: 552,
    });
    const sentItem = await one(
      db().from("order_items").insert(base(dineIn.order_id)).select("id").single<{ id: string }>(),
      "línea enviada",
    );
    const openItem = await one(
      db().from("order_items").insert(base(takeout.order_id)).select("id").single<{ id: string }>(),
      "línea",
    );
    for (const itemId of [sentItem.id, openItem.id]) {
      const r = await db().from("order_item_modifiers").insert({
        org_id: org.orgId,
        item_id: itemId,
        modifier_id: cat.modifierId,
        name_snapshot: "Crema",
        section_name_snapshot: null,
        price_cents: 800,
      });
      expect(r.error).toBeNull();
    }
    expect(shift).toBeTruthy();
    expect((await db().from("order_items").update({ sent_at: new Date().toISOString(), round: 1 }).eq("id", sentItem.id)).error).toBeNull();

    const del = await db().from("orgs").delete().eq("id", org.orgId);
    expect(del.error).toBeNull();
    for (const t of ["orders", "order_items", "order_item_modifiers", "shifts", "dining_tables", "products", "modifiers"]) {
      const { count } = await db().from(t).select("*", { count: "exact", head: true }).eq("org_id", org.orgId);
      expect(count, t).toBe(0);
    }
  });
});
