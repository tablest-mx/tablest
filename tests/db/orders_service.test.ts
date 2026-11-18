import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
import { ins, one, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";

/**
 * Capa de aplicación de cuentas y turnos (Bloque 3A, Tarea 7) contra Supabase local con
 * sesiones reales: funciones de servicio, lecturas paginadas y acciones de servidor.
 * Lo único simulado es de dónde salen la sesión y la cookie de vinculación.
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

import { attemptAuthorization } from "@/lib/auth/authorize";
import { hashPin } from "@/lib/auth/pin";
import { orderCtxFrom, requireOrderCtx } from "@/lib/orders/context";
import { previewLine } from "@/lib/orders/preview";
import {
  addCashMovement,
  addItem,
  cancelOrder,
  closeShift,
  getMenu,
  getOpenShift,
  getOrder,
  listOpenOrders,
  listTables,
  openOrder,
  openShift,
  removeItem,
  sendToKitchen,
  updateItem,
  voidItem,
  type OrderCtx,
} from "@/lib/orders/service";
import type { OrderResult } from "@/lib/orders/errors";
import {
  addCashMovementAction,
  addItemAction,
  cancelOrderAction,
  closeShiftAction,
  getMenuAction,
  getOpenShiftAction,
  getOrderAction,
  listOpenOrdersAction,
  listTablesAction,
  openOrderAction,
  openShiftAction,
  removeItemAction,
  sendToKitchenAction,
  updateItemAction,
  voidItemAction,
} from "@/app/caja/orders-actions";

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember;
let waiter: OrgMember;
let manager: OrgMember & { pin: string };
let catA: KitchenCatalog;
let catB: KitchenCatalog;
const orgIds: string[] = [];
/** Id de equipo de las vinculaciones de prueba (el contexto de cuentas no lo usa). */
const DEVICE_ID = crypto.randomUUID();
const userIds: string[] = [];

const db = () => adminClient();
const ctxFor = (client: SupabaseClient, org: string, branch: string): OrderCtx => ({
  db: client,
  orgId: org,
  branchId: branch,
});
function data<T>(r: OrderResult<T>): T {
  if (!r.ok) throw new Error(`esperaba ok, llegó ${r.error}`);
  return r.data;
}
const newBranch = (org: string, name = "Sucursal") =>
  ins("branches", { org_id: org, name: `${name} ${crypto.randomUUID().slice(0, 6)}` }, "sucursal");

let pinSeq = 520000;
async function managerWithPin(org: OrgWithOwner): Promise<OrgMember & { pin: string }> {
  const m = await createOrgMember(org.orgId, "manager");
  userIds.push(m.userId);
  const pin = String(pinSeq++);
  const set = await db().rpc("set_member_pin", {
    p_org: org.orgId,
    p_membership: m.membershipId,
    p_pin_hash: await hashPin(org.orgId, pin),
    p_pin_length: 6,
    p_actor: m.membershipId,
    p_event: "pin_set",
  });
  if (set.error) throw new Error(`set_member_pin: ${set.error.message}`);
  return { ...m, pin };
}

/**
 * Comprobante de gerente atado a `subject` y al motivo `reason` (0024: la base lo compara con el
 * de la anulación), como lo crea el servidor en el flujo real.
 */
async function receipt(requester: OrgMember, subject: string, reason = "Se cayó"): Promise<string> {
  const res = await attemptAuthorization(db(), {
    orgId: a.orgId,
    requesterId: requester.membershipId,
    membershipId: manager.membershipId,
    pin: manager.pin,
    permissionKey: "sale.cancel",
    subjectId: subject,
    subjectReason: reason,
  });
  if (res.status !== "ok") throw new Error(`comprobante: ${res.status}`);
  return res.authorizationId;
}

beforeAll(async () => {
  a = await createOrgWithOwner("Cuentas A");
  b = await createOrgWithOwner("Cuentas B");
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(cashier.userId, waiter.userId);
  manager = await managerWithPin(a);
  catA = await seedKitchenCatalog(a.orgId);
  catB = await seedKitchenCatalog(b.orgId);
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

describe("servicio: flujo completo de un turno", () => {
  it("cajero abre turno, mesero abre mesa, agrega, envía; el cajero anula con comprobante, cancela y cierra", async () => {
    const branch = a.branchId;
    const cashierCtx = ctxFor(cashier.client, a.orgId, branch);
    const waiterCtx = ctxFor(waiter.client, a.orgId, branch);
    const table = await ins("dining_tables", { org_id: a.orgId, branch_id: branch, name: "Mesa 1", sort_order: 1 }, "mesa");

    // Sin turno abierto no hay cuentas.
    expect(data(await getOpenShift(cashierCtx))).toBeNull();
    expect(await openOrder(waiterCtx, { kind: "dine_in", tableId: table, customerName: null })).toEqual({
      ok: false,
      error: "no_open_shift",
    });

    const shift = data(await openShift(cashierCtx, 50000));
    expect(await openShift(cashierCtx, 50000)).toEqual({ ok: false, error: "shift_already_open" });
    data(await addCashMovement(cashierCtx, shift.shift_id, "in", 2000, "Cambio"));
    data(await addCashMovement(cashierCtx, shift.shift_id, "out", 500, "Hielo"));

    const open = data(await getOpenShift(cashierCtx));
    expect(open).toMatchObject({ id: shift.shift_id, opening_cash_cents: 50000 });
    expect(open!.movements.map((m) => [m.kind, m.amount_cents, m.reason])).toEqual([
      ["in", 2000, "Cambio"],
      ["out", 500, "Hielo"],
    ]);

    const order = data(await openOrder(waiterCtx, { kind: "dine_in", tableId: table, customerName: "  Ana  " }));
    expect(order).toMatchObject({ version: 1, table_id: table, takeout_number: null, existing: false });
    // Abrir otra vez la misma mesa devuelve la misma cuenta.
    expect(data(await openOrder(waiterCtx, { kind: "dine_in", tableId: table, customerName: null }))).toMatchObject({
      order_id: order.order_id,
      existing: true,
    });

    // Quesadilla 4500 + quesillo 500 + crema 800 = 5800
    const added = data(
      await addItem(waiterCtx, {
        orderId: order.order_id,
        expectedVersion: order.version,
        productId: catA.quesadilla,
        qty: 1,
        note: "sin cebolla",
        modifierIds: [catA.quesillo, catA.crema],
      }),
    );
    expect(added).toMatchObject({ version: 2, total_cents: 5800 });
    // Una versión vieja es stale.
    expect(
      await addItem(waiterCtx, {
        orderId: order.order_id,
        expectedVersion: order.version,
        productId: catA.bebida,
        qty: 1,
        note: null,
        modifierIds: [],
      }),
    ).toEqual({ ok: false, error: "stale" });

    const drink = data(
      await addItem(waiterCtx, {
        orderId: order.order_id,
        expectedVersion: added.version,
        productId: catA.bebida,
        qty: 2,
        note: null,
        modifierIds: [],
      }),
    );
    expect(drink.total_cents).toBe(5800 + 7000);
    const edited = data(
      await updateItem(waiterCtx, {
        orderId: order.order_id,
        itemId: drink.item_id,
        expectedVersion: drink.version,
        qty: 1,
        note: null,
        modifierIds: [],
      }),
    );
    expect(edited.total_cents).toBe(5800 + 3500);
    const removed = data(
      await removeItem(waiterCtx, { orderId: order.order_id, itemId: drink.item_id, expectedVersion: edited.version }),
    );
    expect(removed.total_cents).toBe(5800);

    const sent = data(await sendToKitchen(waiterCtx, order.order_id, removed.version));
    expect(sent.round).toBe(1);
    expect(sent.items).toHaveLength(1);
    expect(sent.items[0]).toMatchObject({ item_id: added.item_id, name: "Quesadilla", qty: 1, note: "sin cebolla" });
    expect(sent.items[0].modifiers.map((m) => m.name).sort()).toEqual(["Crema", "Quesillo"]);

    // Cerrar con una cuenta abierta no se puede.
    expect(await closeShift(cashierCtx, shift.shift_id, { cashCents: 51500, cardCents: 0, transferCents: 0 }, null, [])).toEqual({ ok: false, error: "open_orders" });

    // El cajero no puede anular lo enviado sin comprobante; con el del gerente (de ESA línea), sí.
    expect(
      await voidItem(cashierCtx, {
        orderId: order.order_id,
        itemId: added.item_id,
        expectedVersion: sent.version,
        reason: "Se cayó",
        authorizationId: null,
      }),
    ).toEqual({ ok: false, error: "forbidden" });
    const voided = data(
      await voidItem(cashierCtx, {
        orderId: order.order_id,
        itemId: added.item_id,
        expectedVersion: sent.version,
        reason: "Se cayó",
        authorizationId: await receipt(cashier, added.item_id),
      }),
    );
    expect(voided).toMatchObject({ item_id: added.item_id, total_cents: 0 });

    // getOrder trae todas las líneas (también la anulada) con sus opciones.
    const detail = data(await getOrder(cashierCtx, order.order_id));
    expect(detail).toMatchObject({ id: order.order_id, status: "open", version: voided.version, customer_name: "Ana" });
    expect(detail.lines).toHaveLength(1);
    expect(detail.lines[0]).toMatchObject({
      id: added.item_id,
      status: "void",
      round: 1,
      void_reason: "Se cayó",
      line_total_cents: 5800,
      note: "sin cebolla",
    });
    expect(detail.lines[0].modifiers.map((m) => [m.name_snapshot, m.price_cents]).sort()).toEqual([
      ["Crema", 800],
      ["Quesillo", 500],
    ]);

    // Una cuenta sin nada enviado activo se cancela sin comprobante.
    const cancelled = data(
      await cancelOrder(cashierCtx, {
        orderId: order.order_id,
        expectedVersion: voided.version,
        reason: "El cliente se fue",
        authorizationId: null,
      }),
    );
    expect(cancelled).toMatchObject({ order_id: order.order_id, status: "cancelled" });
    expect(data(await listOpenOrders(cashierCtx))).toEqual([]);

    // El efectivo esperado: fondo + entradas - salidas.
    const closed = data(
      await closeShift(cashierCtx, shift.shift_id, { cashCents: 51500, cardCents: 0, transferCents: 0 }, "Todo bien", []),
    );
    expect(closed).toEqual({
      shift_id: shift.shift_id,
      expected_cash_cents: 51500,
      counted_cash_cents: 51500,
      difference_cents: 0,
      expected_card_cents: 0,
      counted_card_cents: 0,
      difference_card_cents: 0,
      expected_transfer_cents: 0,
      counted_transfer_cents: 0,
      difference_transfer_cents: 0,
      tips_cents: 0,
      tip_shares: [],
    });
    expect(data(await getOpenShift(cashierCtx))).toBeNull();
  });

  it("un mesero no abre turno (42501 -> forbidden) y los errores de la base nunca filtran texto", async () => {
    const branch = await newBranch(a.orgId);
    const r = await openShift(ctxFor(waiter.client, a.orgId, branch), 1000);
    expect(r).toEqual({ ok: false, error: "forbidden" });
    // Fuera de rango: la base responde 22003 y sale como invalid.
    expect(await openShift(ctxFor(cashier.client, a.orgId, branch), 2 ** 31)).toEqual({ ok: false, error: "invalid" });
    // Una sucursal de otro negocio, con la sesión de este: nada.
    const foreign = await newBranch(b.orgId);
    const bad = await openShift(ctxFor(cashier.client, a.orgId, foreign), 1000);
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).not.toMatch(/violates|relation|function|schema/i);
  });
});

describe("servicio: lecturas", () => {
  it("devuelven lo de la sucursal y del negocio de la sesión, y nada del otro negocio", async () => {
    const branch = await newBranch(a.orgId, "Lecturas");
    const otherBranch = await newBranch(a.orgId, "Otra");
    const ctx = ctxFor(cashier.client, a.orgId, branch);
    await ins("dining_tables", { org_id: a.orgId, branch_id: branch, name: "B", sort_order: 2 }, "mesa B");
    await ins("dining_tables", { org_id: a.orgId, branch_id: branch, name: "A", sort_order: 1 }, "mesa A");
    await ins("dining_tables", { org_id: a.orgId, branch_id: branch, name: "Apagada", sort_order: 0, active: false }, "mesa off");
    await ins("dining_tables", { org_id: a.orgId, branch_id: otherBranch, name: "Ajena", sort_order: 0 }, "mesa de otra sucursal");

    const tables = data(await listTables(ctx));
    expect(tables.map((t) => t.name)).toEqual(["A", "B"]);

    // Menú: sección con precio por producto, opción inactiva, producto inactivo, categoría inactiva.
    const extras = await ins("modifier_sections", { org_id: a.orgId, group_id: await groupOf(catA.crema), name: "Extras", sort_order: 1 }, "sección");
    const chorizo = await ins(
      "modifiers",
      { org_id: a.orgId, group_id: await groupOf(catA.crema), section_id: extras, name: "Chorizo", price_cents: 0, sort_order: 9 },
      "chorizo",
    );
    await ins("modifiers", { org_id: a.orgId, group_id: await groupOf(catA.crema), name: "Oculto", price_cents: 100, active: false }, "oculto");
    const { error: spErr } = await db()
      .from("section_prices")
      .insert({ org_id: a.orgId, product_id: catA.quesadilla, group_id: await groupOf(catA.crema), section_id: extras, price_cents: 900 });
    if (spErr) throw new Error(spErr.message);
    const taxId = (await one(db().from("taxes").select("id").eq("org_id", a.orgId).limit(1).single<{ id: string }>(), "tax")).id;
    const offCat = await ins("categories", { org_id: a.orgId, name: "Apagada", active: false }, "cat off");
    await ins("products", { org_id: a.orgId, category_id: offCat, tax_id: taxId, name: "En categoría apagada", base_price_cents: 100 }, "p1");
    const cat = (await one(db().from("products").select("category_id").eq("id", catA.quesadilla).single<{ category_id: string }>(), "cat")).category_id;
    await ins("products", { org_id: a.orgId, category_id: cat, tax_id: taxId, name: "Producto apagado", base_price_cents: 100, active: false }, "p2");

    const menu = data(await getMenu(ctx));
    expect(menu.categories.map((c) => c.name)).toEqual(["Antojitos"]);
    expect(menu.products.map((p) => p.name).sort()).toEqual(["Agua de horchata", "Quesadilla"]);
    const q = menu.products.find((p) => p.id === catA.quesadilla)!;
    expect(q).toMatchObject({ base_price_cents: 4500, tax: { kind: "rate", rate_bps: 1600 }, section_prices: { [extras]: 900 } });
    expect(q.groups.map((g) => [g.name, g.min_select, g.max_select])).toEqual([
      ["Guisado", 1, 1],
      ["Complementos", 0, 3],
    ]);
    const comp = q.groups[1];
    expect(comp.sections).toEqual([{ id: extras, name: "Extras", sort_order: 1 }]);
    // Orden por sort_order (Crema y Aguacate empatan en 0; Chorizo es 9) y sin la opción inactiva.
    const names = comp.modifiers.map((m) => m.name);
    expect(names.slice(0, 2).sort()).toEqual(["Aguacate", "Crema"]);
    expect(names[2]).toBe("Chorizo");
    expect(names).toHaveLength(3);
    expect(comp.modifiers.find((m) => m.id === chorizo)).toMatchObject({ section_id: extras, price_cents: 0 });
    expect(menu.products.find((p) => p.id === catA.bebida)!.groups).toEqual([]);
    expect(JSON.parse(JSON.stringify(menu))).toEqual(menu); // serializable

    // La vista previa coincide con lo que cobra el servidor.
    const shift = data(await openShift(ctx, 10000));
    expect(shift.shift_id).toBeTruthy();
    const o = data(await openOrder(ctx, { kind: "takeout", tableId: null, customerName: null }));
    const line = data(
      await addItem(ctx, {
        orderId: o.order_id,
        expectedVersion: o.version,
        productId: catA.quesadilla,
        qty: 2,
        note: null,
        modifierIds: [catA.rajas, chorizo],
      }),
    );
    const preview = previewLine(
      { baseCents: q.base_price_cents, sectionPrices: q.section_prices },
      [
        { sectionId: null, priceCents: 0 },
        { sectionId: extras, priceCents: 0 },
      ],
      2,
    );
    expect(preview).toBe((4500 + 900) * 2);
    expect(line.total_cents).toBe(preview);
    const t2 = data(await openOrder(ctx, { kind: "dine_in", tableId: tables[0].id, customerName: "Luis" }));

    const open = data(await listOpenOrders(ctx));
    expect(open.map((r) => r.id)).toEqual([o.order_id, t2.order_id]);
    expect(open[0]).toMatchObject({ kind: "takeout", takeout_number: 1, total_cents: preview, version: line.version });
    expect(open[1]).toMatchObject({ kind: "dine_in", table_id: tables[0].id, customer_name: "Luis", total_cents: 0 });
    // El nombre de la mesa viaja con la cuenta, también si la mesa se oculta con la cuenta abierta.
    expect(open[0].table_name).toBeNull();
    expect(open[1].table_name).toBe(tables[0].name);
    const off = await db().from("dining_tables").update({ active: false }).eq("id", tables[0].id);
    expect(off.error).toBeNull();
    expect(data(await listTables(ctx)).map((t) => t.id)).not.toContain(tables[0].id);
    expect(data(await listOpenOrders(ctx))[1]).toMatchObject({ table_id: tables[0].id, table_name: tables[0].name });
    const on = await db().from("dining_tables").update({ active: true }).eq("id", tables[0].id);
    expect(on.error).toBeNull();

    // Otra sucursal del mismo negocio no ve estas cuentas ni este turno.
    const elsewhere = ctxFor(cashier.client, a.orgId, otherBranch);
    expect(data(await listOpenOrders(elsewhere))).toEqual([]);
    expect(data(await getOpenShift(elsewhere))).toBeNull();
    expect(await getOrder(elsewhere, o.order_id)).toEqual({ ok: false, error: "not_found" });

    // Aislamiento entre negocios: ni con ids del otro negocio, ni apuntando el contexto a él.
    const bBranch = await newBranch(b.orgId);
    const bShift = data(await openShift(ctxFor(b.client, b.orgId, bBranch), 1000));
    const bOrder = data(await openOrder(ctxFor(b.client, b.orgId, bBranch), { kind: "takeout", tableId: null, customerName: null }));
    const toB = ctxFor(cashier.client, b.orgId, bBranch);
    expect(data(await listOpenOrders(toB))).toEqual([]);
    expect(data(await getOpenShift(toB))).toBeNull();
    expect(data(await listTables(toB))).toEqual([]);
    expect(data(await getMenu(toB))).toEqual({ categories: [], products: [] });
    expect(await getOrder(toB, bOrder.order_id)).toEqual({ ok: false, error: "not_found" });
    expect(await getOrder(ctx, bOrder.order_id)).toEqual({ ok: false, error: "not_found" });
    // El menú del negocio A nunca trae productos de B.
    expect(menu.products.some((p) => p.id === catB.quesadilla)).toBe(false);
    expect(bShift.shift_id).toBeTruthy();
    // Y la escritura con el id de una cuenta ajena no pasa.
    const cross = await addItem(ctx, {
      orderId: bOrder.order_id,
      expectedVersion: 1,
      productId: catA.bebida,
      qty: 1,
      note: null,
      modifierIds: [],
    });
    expect(cross.ok).toBe(false);
  });
});

async function groupOf(modifierId: string): Promise<string> {
  return (await one(db().from("modifiers").select("group_id").eq("id", modifierId).single<{ group_id: string }>(), "grupo")).group_id;
}

describe("contexto", () => {
  it("la sucursal sale solo de la caja vinculada y debe ser del negocio de la sesión", async () => {
    // Sin vinculación: no_device (con sesión válida) y unauthenticated (sin sesión).
    expect(await orderCtxFrom(cashier.client, null, "order.manage")).toEqual({ ok: false, error: "no_device" });
    expect(await orderCtxFrom(anonClient(), { orgId: a.orgId, branchId: a.branchId, deviceId: DEVICE_ID }, "order.manage")).toEqual({
      ok: false,
      error: "unauthenticated",
    });
    // Vinculada a una sucursal de OTRO negocio: no sirve.
    expect(await orderCtxFrom(cashier.client, { orgId: b.orgId, branchId: b.branchId, deviceId: DEVICE_ID }, "order.manage")).toEqual({
      ok: false,
      error: "no_device",
    });
    // Permisos.
    expect(await orderCtxFrom(waiter.client, { orgId: a.orgId, branchId: a.branchId, deviceId: DEVICE_ID }, "shift.manage")).toEqual({
      ok: false,
      error: "forbidden",
    });
    const ok = await orderCtxFrom(waiter.client, { orgId: a.orgId, branchId: a.branchId, deviceId: DEVICE_ID }, "order.manage");
    expect(ok).toMatchObject({ ok: true, data: { orgId: a.orgId, branchId: a.branchId } });
    // `explicitOrgId` ajeno: no hay negocio actual.
    expect(await orderCtxFrom(cashier.client, { orgId: a.orgId, branchId: a.branchId, deviceId: DEVICE_ID }, "order.manage", b.orgId)).toEqual({
      ok: false,
      error: "unauthenticated",
    });
    // El cliente es el de la sesión (nunca el de servicio).
    expect((ok as { data: OrderCtx }).data.db).toBe(waiter.client);
  });

  it("requireOrderCtx usa la sesión y la cookie de la petición", async () => {
    sess.session = cashier.client;
    sess.device = null;
    expect(await requireOrderCtx("order.manage")).toEqual({ ok: false, error: "no_device" });
    sess.device = { orgId: a.orgId, branchId: a.branchId };
    expect(await requireOrderCtx("order.manage")).toMatchObject({ ok: true, data: { orgId: a.orgId, branchId: a.branchId } });
  });
});

describe("acciones", () => {
  it("sin caja vinculada: no_device y no se escribe nada", async () => {
    sess.session = cashier.client;
    sess.device = null;
    const before = await db().from("shifts").select("id", { count: "exact", head: true }).eq("org_id", a.orgId);
    expect(await openShiftAction(1000)).toEqual({ ok: false, error: "no_device" });
    expect(await listOpenOrdersAction()).toEqual({ ok: false, error: "no_device" });
    expect(await getMenuAction()).toEqual({ ok: false, error: "no_device" });
    const after = await db().from("shifts").select("id", { count: "exact", head: true }).eq("org_id", a.orgId);
    expect(after.count).toBe(before.count);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it("sesión anónima: unauthenticated", async () => {
    sess.session = anonClient();
    sess.device = { orgId: a.orgId, branchId: a.branchId };
    expect(await openShiftAction(1000)).toEqual({ ok: false, error: "unauthenticated" });
    expect(await getOpenShiftAction()).toEqual({ ok: false, error: "unauthenticated" });
    expect(await listTablesAction()).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("un mesero que llama una acción de turno recibe forbidden; sí puede leer y abrir cuentas", async () => {
    const branch = await newBranch(a.orgId, "Mesero");
    sess.session = waiter.client;
    sess.device = { orgId: a.orgId, branchId: branch };
    expect(await openShiftAction(1000)).toEqual({ ok: false, error: "forbidden" });
    expect(await closeShiftAction({ shiftId: crypto.randomUUID(), counted: { cashCents: 1000, cardCents: 0, transferCents: 0 }, note: null, tipMembers: [] })).toEqual({ ok: false, error: "forbidden" });
    expect(await addCashMovementAction(crypto.randomUUID(), "in", 100, "x")).toEqual({ ok: false, error: "forbidden" });
    expect(await getOpenShiftAction()).toEqual({ ok: true, data: null });
    expect(await listTablesAction()).toEqual({ ok: true, data: [] });
    // Sin turno: el mesero ve no_open_shift al abrir una cuenta.
    expect(await openOrderAction({ kind: "takeout" })).toEqual({ ok: false, error: "no_open_shift" });
  });

  it("flujo por acciones con la caja vinculada: el negocio y la sucursal no salen de los argumentos", async () => {
    const branch = await newBranch(a.orgId, "Acciones");
    sess.session = a.client;
    sess.device = { orgId: a.orgId, branchId: branch };

    const shift = data((await openShiftAction(30000)) as OrderResult<{ shift_id: string }>);
    expect(revalidate).toHaveBeenCalledWith("/caja", "layout");
    expect(await openShiftAction(30000)).toEqual({ ok: false, error: "shift_already_open" });

    // Argumentos con org/branch de otro negocio: se ignoran.
    const opened = data(
      (await openOrderAction({
        kind: "takeout",
        customerName: "  Pedro ",
        org_id: b.orgId,
        orgId: b.orgId,
        branch_id: b.branchId,
        branchId: b.branchId,
      })) as OrderResult<{ order_id: string; version: number }>,
    );
    const row = await one(
      db().from("orders").select("org_id, branch_id, customer_name").eq("id", opened.order_id).single<{ org_id: string; branch_id: string; customer_name: string }>(),
      "cuenta",
    );
    expect(row).toEqual({ org_id: a.orgId, branch_id: branch, customer_name: "Pedro" });

    // Las acciones de una cuenta abierta no revalidan la página (ver orders-actions.ts).
    revalidate.mockClear();
    const added = data(
      (await addItemAction({
        orderId: opened.order_id,
        expectedVersion: opened.version,
        productId: catA.quesadilla,
        qty: 1,
        note: "  extra salsa ",
        modifierIds: [catA.quesillo, catA.crema],
      })) as OrderResult<{ item_id: string; version: number; total_cents: number }>,
    );
    expect(added.total_cents).toBe(5800);
    const detail = data((await getOrderAction(opened.order_id)) as OrderResult<{ lines: { note: string }[]; total_cents: number }>);
    expect(detail).toMatchObject({ total_cents: 5800 });
    expect(detail.lines[0].note).toBe("extra salsa");

    // Versión vieja -> stale. Cantidad editada y línea quitada pasan por las acciones.
    expect(
      await updateItemAction({ orderId: opened.order_id, itemId: added.item_id, expectedVersion: opened.version, qty: 2, note: null, modifierIds: [catA.rajas] }),
    ).toEqual({ ok: false, error: "stale" });
    const upd = data(
      (await updateItemAction({ orderId: opened.order_id, itemId: added.item_id, expectedVersion: added.version, qty: 2, note: null, modifierIds: [catA.rajas] })) as OrderResult<{ version: number; total_cents: number }>,
    );
    expect(upd.total_cents).toBe(9000);
    const rem = data(
      (await removeItemAction({ orderId: opened.order_id, itemId: added.item_id, expectedVersion: upd.version })) as OrderResult<{ version: number }>,
    );
    const back = data(
      (await addItemAction({ orderId: opened.order_id, expectedVersion: rem.version, productId: catA.bebida, qty: 1, note: null, modifierIds: [] })) as OrderResult<{ item_id: string; version: number }>,
    );
    const sent = data((await sendToKitchenAction(opened.order_id, back.version)) as OrderResult<{ round: number; version: number }>);
    expect(sent.round).toBe(1);
    expect(revalidate).not.toHaveBeenCalled();

    const open = data((await listOpenOrdersAction()) as OrderResult<{ id: string }[]>);
    expect(open.map((r) => r.id)).toEqual([opened.order_id]);
    const sh = data((await getOpenShiftAction()) as OrderResult<{ id: string } | null>);
    expect(sh?.id).toBe(shift.shift_id);

    // Con una cuenta abierta no se cierra el turno; el dueño (sale.cancel) la cancela sin comprobante.
    const closeInput = (cash: number, note: string | null) => ({
      shiftId: shift.shift_id,
      counted: { cashCents: cash, cardCents: 0, transferCents: 0 },
      note,
      tipMembers: [],
    });
    expect(await closeShiftAction(closeInput(30000, null))).toEqual({ ok: false, error: "open_orders" });
    const cancelled = await cancelOrderAction({ orderId: opened.order_id, expectedVersion: sent.version, reason: " Error de captura ", authorizationId: null });
    expect(cancelled).toMatchObject({ ok: true, data: { status: "cancelled", voided_items: 1 } });
    expect(await addCashMovementAction(shift.shift_id, "out", 1500, "Propina")).toMatchObject({ ok: true });
    const closed = await closeShiftAction(closeInput(28500, "ok"));
    expect(closed).toMatchObject({ ok: true, data: { expected_cash_cents: 28500, difference_cents: 0 } });
    // Cerrado: ya no hay turno y las cuentas piden abrir uno.
    expect(await addCashMovementAction(shift.shift_id, "in", 100, "tarde")).toEqual({ ok: false, error: "no_open_shift" });
  });

  it("voidItemAction exige el comprobante de la línea; el de otra línea no sirve", async () => {
    const branch = await newBranch(a.orgId, "Anular");
    sess.session = cashier.client;
    sess.device = { orgId: a.orgId, branchId: branch };
    data((await openShiftAction(1000)) as OrderResult<unknown>);
    const o = data((await openOrderAction({ kind: "takeout" })) as OrderResult<{ order_id: string; version: number }>);
    const l1 = data(
      (await addItemAction({ orderId: o.order_id, expectedVersion: o.version, productId: catA.bebida, qty: 1, note: null, modifierIds: [] })) as OrderResult<{ item_id: string; version: number }>,
    );
    const l2 = data(
      (await addItemAction({ orderId: o.order_id, expectedVersion: l1.version, productId: catA.bebida, qty: 1, note: null, modifierIds: [] })) as OrderResult<{ item_id: string; version: number }>,
    );
    const sent = data((await sendToKitchenAction(o.order_id, l2.version)) as OrderResult<{ version: number }>);
    const wrong = await receipt(cashier, l2.item_id, "x");
    expect(
      await voidItemAction({ orderId: o.order_id, itemId: l1.item_id, expectedVersion: sent.version, reason: "x", authorizationId: wrong }),
    ).toEqual({ ok: false, error: "forbidden" });
    const good = await receipt(cashier, l1.item_id);
    const done = await voidItemAction({ orderId: o.order_id, itemId: l1.item_id, expectedVersion: sent.version, reason: "Se cayó", authorizationId: good });
    expect(done).toMatchObject({ ok: true, data: { item_id: l1.item_id, total_cents: 3500 } });
    // Sin comprobante la cuenta enviada tampoco se cancela por el cajero.
    const v = (done as { data: { version: number } }).data.version;
    expect(await cancelOrderAction({ orderId: o.order_id, expectedVersion: v, reason: "x", authorizationId: null })).toEqual({
      ok: false,
      error: "forbidden",
    });
  });

  it("el orgId de otro negocio como último argumento se niega y no se escribe nada", async () => {
    const branch = await newBranch(a.orgId, "Ajeno");
    sess.session = a.client;
    sess.device = { orgId: a.orgId, branchId: branch };
    const before = await db().from("shifts").select("id", { count: "exact", head: true }).eq("org_id", b.orgId);
    expect(await openShiftAction(1000, b.orgId)).toEqual({ ok: false, error: "unauthenticated" });
    expect(await listTablesAction(b.orgId)).toEqual({ ok: false, error: "unauthenticated" });
    expect(await getMenuAction(b.orgId)).toEqual({ ok: false, error: "unauthenticated" });
    expect(await openShiftAction(1000, 42)).toEqual({ ok: false, error: "invalid" });
    const after = await db().from("shifts").select("id", { count: "exact", head: true }).eq("org_id", b.orgId);
    expect(after.count).toBe(before.count);
    const mine = await db().from("shifts").select("id", { count: "exact", head: true }).eq("branch_id", branch);
    expect(mine.count).toBe(0);
    // Una vinculación de otro negocio (cookie ajena) tampoco da sucursal.
    sess.device = { orgId: b.orgId, branchId: b.branchId };
    expect(await openShiftAction(1000)).toEqual({ ok: false, error: "no_device" });
  });

  it("argumentos inválidos: invalid y la base no se toca", async () => {
    sess.session = a.client;
    sess.device = { orgId: a.orgId, branchId: a.branchId };
    const rpc = vi.spyOn(a.client, "rpc");
    const from = vi.spyOn(a.client, "from");
    const getUser = vi.spyOn(a.client.auth, "getUser");

    const id = crypto.randomUUID();
    const bad = { ok: false, error: "invalid" };
    const base = { orderId: id, itemId: id, expectedVersion: 1, productId: id, qty: 1, note: null, modifierIds: [] as string[], reason: "x", authorizationId: null };
    const big = "x".repeat(201);
    const closeOk = { shiftId: id, counted: { cashCents: 100, cardCents: 0, transferCents: 0 }, note: null, tipMembers: [] as string[] };

    const calls: Promise<unknown>[] = [
      openShiftAction(10.5),
      openShiftAction(2 ** 31),
      openShiftAction(-1),
      openShiftAction("100"),
      openShiftAction(undefined),
      // closeShiftAction (Bloque 3B, 0029): un objeto con los tres contados, la nota y los presentes.
      closeShiftAction({ ...closeOk, shiftId: "no-uuid" }),
      closeShiftAction({ ...closeOk, counted: { ...closeOk.counted, cashCents: 2 ** 31 } }),
      closeShiftAction({ ...closeOk, counted: { ...closeOk.counted, cashCents: 100_000_001 } }),
      closeShiftAction({ ...closeOk, counted: { ...closeOk.counted, cardCents: 100_000_001 } }),
      closeShiftAction({ ...closeOk, counted: { ...closeOk.counted, transferCents: 100_000_001 } }),
      closeShiftAction({ ...closeOk, counted: { ...closeOk.counted, cardCents: -1 } }),
      closeShiftAction({ ...closeOk, counted: { ...closeOk.counted, transferCents: 1.5 } }),
      closeShiftAction({ ...closeOk, counted: { cashCents: 100, cardCents: 0 } }),
      closeShiftAction({ ...closeOk, counted: undefined }),
      closeShiftAction({ ...closeOk, note: "x".repeat(501) }),
      closeShiftAction({ ...closeOk, note: 5 }),
      closeShiftAction({ ...closeOk, tipMembers: undefined }),
      closeShiftAction({ ...closeOk, tipMembers: ["no-uuid"] }),
      closeShiftAction({ ...closeOk, tipMembers: [id, id] }),
      closeShiftAction({ ...closeOk, tipMembers: Array.from({ length: 201 }, () => crypto.randomUUID()) }),
      closeShiftAction("no es objeto"),
      addCashMovementAction(id, "x", 100, "r"),
      addCashMovementAction(id, "in", 0, "r"),
      addCashMovementAction(id, "in", 1.5, "r"),
      addCashMovementAction(id, "in", 2 ** 31, "r"),
      addCashMovementAction(id, "in", 100, "   "),
      addCashMovementAction(id, "in", 100, big),
      getOrderAction("no-uuid"),
      getOrderAction(undefined),
      openOrderAction({ kind: "x" }),
      openOrderAction({}),
      openOrderAction("no es objeto"),
      openOrderAction({ kind: "dine_in" }),
      openOrderAction({ kind: "dine_in", tableId: "no-uuid" }),
      openOrderAction({ kind: "takeout", tableId: id }),
      openOrderAction({ kind: "takeout", customerName: "x".repeat(121) }),
      openOrderAction({ kind: "takeout", customerName: 7 }),
      addItemAction({ ...base, orderId: "no-uuid" }),
      addItemAction({ ...base, productId: "no-uuid" }),
      addItemAction({ ...base, qty: 0 }),
      addItemAction({ ...base, qty: 100 }),
      addItemAction({ ...base, qty: 1.5 }),
      addItemAction({ ...base, expectedVersion: 0 }),
      addItemAction({ ...base, expectedVersion: 2 ** 31 }),
      addItemAction({ ...base, expectedVersion: 1.5 }),
      addItemAction({ ...base, note: big }),
      addItemAction({ ...base, note: 5 }),
      addItemAction({ ...base, modifierIds: Array.from({ length: 51 }, () => crypto.randomUUID()) }),
      addItemAction({ ...base, modifierIds: ["no-uuid"] }),
      addItemAction({ ...base, modifierIds: "x" }),
      updateItemAction({ ...base, itemId: "no-uuid" }),
      updateItemAction({ ...base, qty: 0 }),
      updateItemAction({ ...base, qty: 100 }),
      updateItemAction({ ...base, modifierIds: Array.from({ length: 51 }, () => crypto.randomUUID()) }),
      removeItemAction({ ...base, itemId: "no-uuid" }),
      removeItemAction({ ...base, expectedVersion: 2 ** 31 }),
      sendToKitchenAction("no-uuid", 1),
      sendToKitchenAction(id, 1.5),
      sendToKitchenAction(id, 2 ** 31),
      voidItemAction({ ...base, reason: "" }),
      voidItemAction({ ...base, reason: big }),
      voidItemAction({ ...base, authorizationId: "no-uuid" }),
      voidItemAction({ ...base, itemId: "no-uuid" }),
      cancelOrderAction({ ...base, reason: "   " }),
      cancelOrderAction({ ...base, reason: big }),
      cancelOrderAction({ ...base, authorizationId: 5 }),
      cancelOrderAction({ ...base, expectedVersion: 2 ** 31 }),
    ];
    for (const r of await Promise.all(calls)) expect(r).toEqual(bad);

    expect(rpc).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(getUser).not.toHaveBeenCalled();
    expect(revalidate).not.toHaveBeenCalled();
  });
});
