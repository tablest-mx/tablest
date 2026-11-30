import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import {
  adminClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { addOk, closeShiftIn, freshOrder, ins, payCash, seedKitchenCatalog } from "./helpers/orders";

/**
 * Lectura de ventas y caja POR PERMISO (migración 0055, hallazgo M2 de la auditoría): con la
 * sesión real de cada puesto, cuántas filas del negocio se ven por PostgREST en cada tabla.
 * Antes de la 0055 bastaba la membresía: el cocinero leía pagos, reembolsos y cortes.
 *
 *   dueño, gerente, cajero: todo lo de su negocio (sus pantallas cobran, reembolsan y cierran).
 *   mesero (`order.manage`): cuentas, líneas, opciones y ajustes; del turno solo el ABIERTO y
 *     sus movimientos (la pantalla de turno se ve con `order.manage`); ni pagos ni reembolsos.
 *   cocinero (`kitchen.manage`): nada de esto (su tablero va por `kitchen_board`).
 *   otro negocio: nada.
 */

const admin = adminClient();
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let waiter: OrgMember;
let cook: OrgMember;

const TABLES = [
  "orders",
  "order_items",
  "order_item_modifiers",
  "order_adjustments",
  "payments",
  "refunds",
  "shifts",
  "cash_movements",
  "folio_counters",
  "shift_tip_shares",
] as const;
type Table = (typeof TABLES)[number];

/** Lo que existe en A (contado con la clave de servicio en `beforeAll`). */
const existing = {} as Record<Table, number>;

async function visible(client: SupabaseClient, table: Table, orgId: string): Promise<number> {
  const { count, error } = await client.from(table).select("org_id", { count: "exact", head: true }).eq("org_id", orgId);
  if (error) throw new Error(`${table}: ${error.message}`);
  return count ?? 0;
}

async function counts(client: SupabaseClient, orgId: string): Promise<Record<Table, number>> {
  const out = {} as Record<Table, number>;
  for (const t of TABLES) out[t] = await visible(client, t, orgId);
  return out;
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`RLS permiso A ${run}`);
  b = await createOrgWithOwner(`RLS permiso B ${run}`);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  cook = await createOrgMember(a.orgId, "cook");

  // Sucursal 1: turno ABIERTO con un movimiento, una venta cobrada con descuento y reembolso.
  const cat = await seedKitchenCatalog(a.orgId);
  const o = await freshOrder(a);
  await addOk(a.orgId, a.client, o, cat.quesadilla, 1, [cat.rajas]);
  const disc = await a.client.rpc("apply_discount", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_kind: "amount",
    p_value: 500,
    p_reason: "Cliente frecuente",
    p_authorization: null,
  });
  if (disc.error) throw new Error(`apply_discount: ${disc.error.message}`);
  o.version = (disc.data as { version: number }).version;
  const mv = await a.client.rpc("add_cash_movement", {
    p_org: a.orgId, p_shift: o.shift, p_kind: "in", p_amount_cents: 1000, p_reason: "Cambio",
  });
  if (mv.error) throw new Error(`add_cash_movement: ${mv.error.message}`);
  await payCash(a, o);
  const rf = await a.client.rpc("refund_order", {
    p_org: a.orgId, p_branch: o.branch, p_order: o.orderId, p_amount_cents: 100, p_tip_cents: 0,
    p_method: "cash", p_reason: "Producto frío", p_request_id: randomUUID(), p_authorization: null,
  });
  if (rf.error) throw new Error(`refund_order: ${rf.error.message}`);

  // Sucursal 2: turno CERRADO con su movimiento (el mesero no lo ve; el cajero sí).
  const branch2 = await ins("branches", { org_id: a.orgId, name: `Sucursal ${run}` }, "sucursal 2");
  const s2 = await a.client.rpc("open_shift", { p_org: a.orgId, p_branch: branch2, p_opening_cash_cents: 20000 });
  if (s2.error) throw new Error(`open_shift: ${s2.error.message}`);
  const shift2 = (s2.data as { shift_id: string }).shift_id;
  const mv2 = await a.client.rpc("add_cash_movement", {
    p_org: a.orgId, p_shift: shift2, p_kind: "out", p_amount_cents: 500, p_reason: "Gas",
  });
  if (mv2.error) throw new Error(`add_cash_movement 2: ${mv2.error.message}`);
  const closed = await closeShiftIn(a.client, a.orgId, shift2, 19500);
  if (closed.error) throw new Error(`close_shift: ${closed.error.message}`);

  // Datos de B: lo que nadie de A debe ver.
  await freshOrder(b);

  for (const t of TABLES) existing[t] = await visible(admin, t, a.orgId);
}, 120_000);

afterAll(async () => {
  await cleanup(
    [a?.orgId, b?.orgId].filter(Boolean) as string[],
    [a?.userId, b?.userId, manager?.userId, cashier?.userId, waiter?.userId, cook?.userId].filter(Boolean) as string[],
  );
}, 60_000);

describe("lectura de ventas y caja por permiso (0055)", () => {
  it("los datos de prueba existen (control con la clave de servicio)", () => {
    expect(existing).toMatchObject({
      orders: 1,
      order_items: 1,
      order_item_modifiers: 1,
      order_adjustments: 1,
      payments: 1,
      refunds: 1,
      shifts: 2,
      cash_movements: 2,
      folio_counters: 1,
    });
  });

  it("dueño, gerente y cajero ven todo lo de su negocio", async () => {
    for (const [who, client] of [
      ["dueño", a.client],
      ["gerente", manager.client],
      ["cajero", cashier.client],
    ] as const) {
      expect(await counts(client, a.orgId), who).toEqual(existing);
    }
  });

  it("el mesero ve cuentas y líneas, el turno abierto y sus movimientos; ni pagos, ni reembolsos, ni folios", async () => {
    expect(await counts(waiter.client, a.orgId)).toEqual({
      orders: 1,
      order_items: 1,
      order_item_modifiers: 1,
      order_adjustments: 1,
      payments: 0,
      refunds: 0,
      shifts: 1,
      cash_movements: 1,
      folio_counters: 0,
      shift_tip_shares: 0,
    });
    const { data } = await waiter.client.from("shifts").select("status").eq("org_id", a.orgId);
    expect(data).toEqual([{ status: "open" }]);
  });

  it("el cocinero no ve ninguna fila de ventas ni de caja", async () => {
    const zero = Object.fromEntries(TABLES.map((t) => [t, 0]));
    expect(await counts(cook.client, a.orgId)).toEqual(zero);
  });

  it("otro negocio no ve nada de A", async () => {
    const zero = Object.fromEntries(TABLES.map((t) => [t, 0]));
    expect(await counts(b.client, a.orgId)).toEqual(zero);
  });

  it("es por permiso, no por puesto: el cocinero con payment.take ve pagos; al quitárselo, ya no", async () => {
    const grant = await admin
      .from("role_permissions")
      .insert({ org_id: a.orgId, role: "cook", permission_key: "payment.take" });
    expect(grant.error).toBeNull();
    try {
      expect(await visible(cook.client, "payments", a.orgId)).toBe(1);
      expect(await visible(cook.client, "orders", a.orgId)).toBe(1);
    } finally {
      await admin.from("role_permissions").delete().match({ org_id: a.orgId, role: "cook", permission_key: "payment.take" });
    }
    expect(await visible(cook.client, "payments", a.orgId)).toBe(0);
  });

  it("una membresía desactivada deja de ver lo que su permiso le daba", async () => {
    await admin.from("memberships").update({ active: false }).eq("id", cashier.membershipId);
    try {
      expect(await visible(cashier.client, "payments", a.orgId)).toBe(0);
      expect(await visible(cashier.client, "shifts", a.orgId)).toBe(0);
    } finally {
      await admin.from("memberships").update({ active: true }).eq("id", cashier.membershipId);
    }
  });
});
