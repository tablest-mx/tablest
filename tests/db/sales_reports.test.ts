import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  createUser,
  type OrgMember,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";

/**
 * Reportes de ventas, Tarea 1 (0048): permiso `reports.view` (dueño y gerente) y las funciones
 * `sales_report` (resumen, por día, por forma de pago, por producto, por categoría, por
 * empleado, cortes de turno y reembolsos) y `sales_orders_page` (cuentas cobradas paginadas por
 * clave para el CSV).
 *
 * Fixture realista en la sucursal principal (zona `America/Cancun`, UTC−5 todo el año), hecho
 * con las funciones reales (abrir turno, cuenta, agregar, promoción automática, descuento,
 * enviar, anular, cobrar, cancelar, reembolsar, cerrar turno). Después, con el rol dueño de la
 * base y los disparadores apagados dentro de UNA transacción, se mueven las horas (cobro, pago,
 * reembolso, apertura y cierre de turno) a fechas fijas para probar fronteras de día, semana y
 * mes. Los importes esperados están calculados a mano (precios múltiplos de 116: IVA exacto).
 *
 * Catálogo: Quesadilla 5800 (IVA 800, "Antojitos"), Agua 2320 (IVA 320, "Bebidas"); promoción
 * automática 3x2 en Agua.
 *
 * Turnos (hora local de Cancún), todos con fondo de 10000:
 *   SH1 31-oct 09:00 → 1-nov 00:30  O0 (31-oct 23:59, efectivo 5800)
 *                                    O1 (1-nov 00:01, terminal 5800 + propina 200)
 *   SH2 1-nov 09:00 → 2-nov 00:30   O1b (1-nov 23:59, Agua, efectivo 2320)
 *                                    O2 (2-nov 00:01, Agua, efectivo 2320; abre y cobra el cajero)
 *   SH3 3-nov 09:00 → 22:00          R1: reembolso de O1 (semana pasada) 1500 por terminal, 10:00
 *   SH4 4-nov 09:00 → 22:00          O3 (14:00, mesa; abre el mesero, cobra el cajero): 3 Agua
 *                                    (3x2: −2320) + 1 Quesadilla, descuento 10 % (−1044) → total
 *                                    9396, IVA 1296; terminal 5000 + propina 500 y efectivo 4396
 *                                    (recibe 5000); entrada de efectivo 2000 a las 12:00
 *   SH5 5-nov 09:00 → 22:00          O4 (20:00): Quesadilla + Agua ANULADA; transferencia 5800 +
 *                                    propina 300. O5 cancelada (18:00)
 *   SH6 6-nov 09:00 → 22:00          R2: reembolso de O3 1000 + propina 100 en efectivo, 12:00
 * Otra sucursal (zona America/Mexico_City, UTC−6): una venta de 5800 el 3-nov 05:30 UTC (2-nov
 * 23:30 allá; 3-nov 00:30 en Cancún) que nunca aparece en los reportes de la principal.
 */

const env = loadLocalEnv();
const MIGRATION = path.resolve(__dirname, "../../supabase/migrations/0048_sales_reports.sql");

type J = Record<string, unknown>;
type Rows = J[];

/** Hora local de Cancún (UTC−5 fijo) → instante ISO. */
const L = (local: string) => `${local}:00-05:00`;
const iso = (v: unknown) => new Date(v as string).toISOString();

const W = { from: L("2026-11-02T00:00"), to: L("2026-11-09T00:00") }; // semana lunes–domingo
const P = { from: L("2026-10-26T00:00"), to: L("2026-11-02T00:00") }; // semana anterior
const NOV = { from: L("2026-11-01T00:00"), to: L("2026-12-01T00:00") };
const OCT = { from: L("2026-10-01T00:00"), to: L("2026-11-01T00:00") };
const EMPTY = { from: L("2026-01-05T00:00"), to: L("2026-01-12T00:00") };

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let waiter: OrgMember;
let cook: OrgMember;
let outsider: TestUser;
const users: string[] = [];

/** Ids del fixture. */
const id = {
  quesadilla: "",
  agua: "",
  antojitos: "",
  bebidas: "",
  table: "",
  branch2: "",
  sh: [] as string[], // SH1..SH6 (índice 0..5)
  shB2: "",
  o: {} as Record<"O0" | "O1" | "O1b" | "O2" | "O3" | "O4" | "O5" | "B2", string>,
  r: {} as Record<"R1" | "R2", string>,
  movement: "",
};
/** Resultado de `close_shift` de cada turno de la principal. */
const closed: J[] = [];

async function rpc<T = J>(client: SupabaseClient, fn: string, args: J): Promise<T> {
  const res = await client.rpc(fn, args);
  if (res.error) throw new Error(`${fn}: ${res.error.message}`);
  return res.data as T;
}

const version = async (orderId: string) =>
  (await pg.query<{ v: number }>("select version as v from public.orders where id = $1", [orderId])).rows[0].v;

const cash = (amount: number, tip = 0, received = amount + tip) => ({
  method: "cash",
  amount_cents: amount,
  tip_cents: tip,
  received_cents: received,
  reference: null,
});
const card = (amount: number, tip = 0) => ({ method: "card", amount_cents: amount, tip_cents: tip, received_cents: null, reference: null });
const transfer = (amount: number, tip = 0) => ({
  method: "transfer",
  amount_cents: amount,
  tip_cents: tip,
  received_cents: null,
  reference: null,
});

async function openShift(branch: string): Promise<string> {
  return (await rpc<{ shift_id: string }>(a.client, "open_shift", { p_org: a.orgId, p_branch: branch, p_opening_cash_cents: 10000 }))
    .shift_id;
}

async function openOrder(client: SupabaseClient, branch: string, table: string | null = null): Promise<string> {
  return (
    await rpc<{ order_id: string }>(client, "open_order", {
      p_org: a.orgId,
      p_branch: branch,
      p_kind: table ? "dine_in" : "takeout",
      p_table: table,
      p_customer_name: null,
    })
  ).order_id;
}

async function add(client: SupabaseClient, orderId: string, product: string, qty: number): Promise<string> {
  return (
    await rpc<{ item_id: string }>(client, "add_item", {
      p_org: a.orgId,
      p_order: orderId,
      p_expected_version: await version(orderId),
      p_product: product,
      p_qty: qty,
      p_note: null,
      p_modifier_ids: [],
    })
  ).item_id;
}

async function pay(client: SupabaseClient, branch: string, orderId: string, payments: J[]): Promise<void> {
  await rpc(client, "pay_order", {
    p_org: a.orgId,
    p_branch: branch,
    p_order: orderId,
    p_expected_version: await version(orderId),
    p_payments: payments,
    p_request_id: randomUUID(),
  });
}

async function refund(branch: string, orderId: string, amount: number, tip: number, method: string): Promise<string> {
  return (
    await rpc<{ refund_id: string }>(a.client, "refund_order", {
      p_org: a.orgId,
      p_branch: branch,
      p_order: orderId,
      p_amount_cents: amount,
      p_tip_cents: tip,
      p_method: method,
      p_reason: "Cliente inconforme",
      p_request_id: randomUUID(),
    })
  ).refund_id;
}

/** Cierra contando exactamente lo esperado (0 si lo esperado es negativo). */
async function closeShift(branch: string, shift: string): Promise<J> {
  const s = await rpc<{ methods: Record<string, { expected_cents: number }> }>(a.client, "get_shift_summary", {
    p_org: a.orgId,
    p_branch: branch,
    p_shift: shift,
  });
  const counted = (m: string) => Math.max(0, s.methods[m].expected_cents);
  return rpc(a.client, "close_shift", {
    p_org: a.orgId,
    p_branch: branch,
    p_shift: shift,
    p_counted_cash_cents: counted("cash"),
    p_counted_card_cents: counted("card"),
    p_counted_transfer_cents: counted("transfer"),
    p_note: null,
    p_tip_members: [],
  });
}

async function buildFixture(): Promise<void> {
  const admin = adminClient();
  const one = async (q: PromiseLike<{ data: { id: string } | null; error: { message: string } | null }>, what: string) => {
    const r = await q;
    if (r.error || !r.data) throw new Error(`${what}: ${r.error?.message ?? "sin datos"}`);
    return r.data.id;
  };
  const iva = await one(
    admin.from("taxes").select("id").eq("org_id", a.orgId).eq("name", "IVA 16 %").single<{ id: string }>(),
    "IVA",
  );
  id.antojitos = await one(admin.from("categories").insert({ org_id: a.orgId, name: "Antojitos", sort_order: 1 }).select("id").single(), "cat");
  id.bebidas = await one(admin.from("categories").insert({ org_id: a.orgId, name: "Bebidas", sort_order: 2 }).select("id").single(), "cat");
  const prod = (name: string, category: string, price: number) =>
    one(
      admin
        .from("products")
        .insert({ org_id: a.orgId, category_id: category, tax_id: iva, name, base_price_cents: price, active: true })
        .select("id")
        .single(),
      name,
    );
  id.quesadilla = await prod("Quesadilla", id.antojitos, 5800);
  id.agua = await prod("Agua", id.bebidas, 2320);
  const promo = await one(
    admin
      .from("promotions")
      .insert({ org_id: a.orgId, name: "3x2 en aguas", kind: "x_for_y", buy_qty: 3, pay_qty: 2 })
      .select("id")
      .single(),
    "promoción",
  );
  await one(
    admin.from("promotion_targets").insert({ org_id: a.orgId, promotion_id: promo, product_id: id.agua, section_id: null }).select("id").single(),
    "objetivo",
  );
  id.table = await one(
    admin.from("dining_tables").insert({ org_id: a.orgId, branch_id: a.branchId, name: "Mesa 7", sort_order: 1 }).select("id").single(),
    "mesa",
  );
  const br = a.branchId;

  // SH1
  id.sh.push(await openShift(br));
  id.o.O0 = await openOrder(a.client, br);
  await add(a.client, id.o.O0, id.quesadilla, 1);
  await pay(a.client, br, id.o.O0, [cash(5800)]);
  id.o.O1 = await openOrder(a.client, br);
  await add(a.client, id.o.O1, id.quesadilla, 1);
  await pay(a.client, br, id.o.O1, [card(5800, 200)]);
  closed.push(await closeShift(br, id.sh[0]));

  // SH2
  id.sh.push(await openShift(br));
  id.o.O1b = await openOrder(a.client, br);
  await add(a.client, id.o.O1b, id.agua, 1);
  await pay(a.client, br, id.o.O1b, [cash(2320)]);
  id.o.O2 = await openOrder(cashier.client, br);
  await add(cashier.client, id.o.O2, id.agua, 1);
  await pay(cashier.client, br, id.o.O2, [cash(2320)]);
  closed.push(await closeShift(br, id.sh[1]));

  // SH3: reembolso de una venta de la semana pasada.
  id.sh.push(await openShift(br));
  id.r.R1 = await refund(br, id.o.O1, 1500, 0, "card");
  closed.push(await closeShift(br, id.sh[2]));

  // SH4: promoción, descuento manual, propina y pago dividido; entrada de efectivo.
  id.sh.push(await openShift(br));
  id.movement = (
    await rpc<{ movement_id: string }>(a.client, "add_cash_movement", {
      p_org: a.orgId,
      p_shift: id.sh[3],
      p_kind: "in",
      p_amount_cents: 2000,
      p_reason: "Cambio",
    })
  ).movement_id;
  id.o.O3 = await openOrder(waiter.client, br, id.table);
  await add(waiter.client, id.o.O3, id.agua, 3);
  await add(waiter.client, id.o.O3, id.quesadilla, 1);
  await rpc(a.client, "apply_discount", {
    p_org: a.orgId,
    p_branch: br,
    p_order: id.o.O3,
    p_expected_version: await version(id.o.O3),
    p_kind: "percent",
    p_value: 1000,
    p_reason: "Cliente frecuente",
    p_authorization: null,
  });
  await pay(cashier.client, br, id.o.O3, [card(5000, 500), cash(4396, 0, 5000)]);
  closed.push(await closeShift(br, id.sh[3]));

  // SH5: línea anulada y cuenta cancelada.
  id.sh.push(await openShift(br));
  id.o.O4 = await openOrder(a.client, br);
  await add(a.client, id.o.O4, id.quesadilla, 1);
  const water = await add(a.client, id.o.O4, id.agua, 1);
  await rpc(a.client, "send_to_kitchen", { p_org: a.orgId, p_order: id.o.O4, p_expected_version: await version(id.o.O4) });
  await rpc(a.client, "void_item", {
    p_org: a.orgId,
    p_order: id.o.O4,
    p_item: water,
    p_expected_version: await version(id.o.O4),
    p_reason: "Error de captura",
    p_authorization: null,
  });
  await pay(a.client, br, id.o.O4, [transfer(5800, 300)]);
  id.o.O5 = await openOrder(a.client, br);
  await add(a.client, id.o.O5, id.quesadilla, 1);
  await rpc(a.client, "cancel_order", {
    p_org: a.orgId,
    p_order: id.o.O5,
    p_expected_version: await version(id.o.O5),
    p_reason: "Se fue el cliente",
    p_authorization: null,
  });
  closed.push(await closeShift(br, id.sh[4]));

  // SH6: reembolso parcial (con propina) de O3, en otro día.
  id.sh.push(await openShift(br));
  id.r.R2 = await refund(br, id.o.O3, 1000, 100, "cash");
  closed.push(await closeShift(br, id.sh[5]));

  // Otra sucursal, otra zona horaria.
  id.branch2 = await one(admin.from("branches").insert({ org_id: a.orgId, name: "Sucursal Centro" }).select("id").single(), "sucursal 2");
  await pg.query("update public.branches set timezone = 'America/Mexico_City' where id = $1", [id.branch2]);
  id.shB2 = await openShift(id.branch2);
  id.o.B2 = await openOrder(a.client, id.branch2);
  await add(a.client, id.o.B2, id.quesadilla, 1);
  await pay(a.client, id.branch2, id.o.B2, [cash(5800)]);
  await closeShift(id.branch2, id.shB2);

  // Horas fijas (dentro de UNA transacción, disparadores apagados solo en ella).
  await pg.query("begin");
  try {
    await pg.query("set local session_replication_role = replica");
    const sale = async (orderId: string, at: string) => {
      await pg.query(
        "update public.orders set opened_at = $2::timestamptz - interval '20 minutes', closed_at = $2 where id = $1",
        [orderId, at],
      );
      await pg.query("update public.payments set created_at = $2 where order_id = $1", [orderId, at]);
    };
    await sale(id.o.O0, L("2026-10-31T23:59"));
    await sale(id.o.O1, L("2026-11-01T00:01"));
    await sale(id.o.O1b, L("2026-11-01T23:59"));
    await sale(id.o.O2, L("2026-11-02T00:01"));
    await sale(id.o.O3, L("2026-11-04T14:00"));
    await sale(id.o.O4, L("2026-11-05T20:00"));
    await sale(id.o.B2, "2026-11-03T05:30:00Z");
    await pg.query(
      "update public.orders set opened_at = $2::timestamptz - interval '20 minutes', cancelled_at = $2 where id = $1",
      [id.o.O5, L("2026-11-05T18:00")],
    );
    await pg.query("update public.refunds set created_at = $2 where id = $1", [id.r.R1, L("2026-11-03T10:00")]);
    await pg.query("update public.refunds set created_at = $2 where id = $1", [id.r.R2, L("2026-11-06T12:00")]);
    await pg.query("update public.cash_movements set created_at = $2 where id = $1", [id.movement, L("2026-11-04T12:00")]);
    const shiftTimes: [string, string][] = [
      ["2026-10-31T09:00", "2026-11-01T00:30"],
      ["2026-11-01T09:00", "2026-11-02T00:30"],
      ["2026-11-03T09:00", "2026-11-03T22:00"],
      ["2026-11-04T09:00", "2026-11-04T22:00"],
      ["2026-11-05T09:00", "2026-11-05T22:00"],
      ["2026-11-06T09:00", "2026-11-06T22:00"],
    ];
    for (const [i, [open, close]] of shiftTimes.entries()) {
      await pg.query("update public.shifts set opened_at = $2, closed_at = $3 where id = $1", [id.sh[i], L(open), L(close)]);
    }
    await pg.query("update public.shifts set opened_at = $2, closed_at = $3 where id = $1", [
      id.shB2,
      "2026-11-03T03:00:00Z",
      "2026-11-03T06:00:00Z",
    ]);
    await pg.query("commit");
  } catch (e) {
    await pg.query("rollback");
    throw e;
  }
}

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Reportes A ${run}`);
  b = await createOrgWithOwner(`Reportes B ${run}`);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  cook = await createOrgMember(a.orgId, "cook");
  outsider = await createUser("outsider");
  users.push(a.userId, b.userId, manager.userId, cashier.userId, waiter.userId, cook.userId, outsider.userId);
  await buildFixture();
}, 180_000);

afterAll(async () => {
  try {
    await cleanup([a, b].filter(Boolean).map((o) => o.orgId), users);
  } finally {
    await pg?.end();
  }
}, 60_000);

const report = (
  kind: unknown,
  range: { from: unknown; to: unknown },
  client: SupabaseClient = a.client,
  branch: unknown = a.branchId,
  org: unknown = a.orgId,
) => client.rpc("sales_report", { p_org: org, p_branch: branch, p_from: range.from, p_to: range.to, p_kind: kind });

async function ok(kind: string, range: { from: string; to: string }, branch: string = a.branchId, client = a.client): Promise<J> {
  const res = await report(kind, range, client, branch);
  if (res.error) throw new Error(`sales_report ${kind}: ${res.error.message}`);
  return res.data as J;
}
const rowsOf = async (kind: string, range: { from: string; to: string }, branch?: string) =>
  (await ok(kind, range, branch)).rows as Rows;

const page = (
  range: { from: unknown; to: unknown },
  after: { closed_at: unknown; id: unknown } | null,
  limit: unknown,
  client: SupabaseClient = a.client,
  branch: unknown = a.branchId,
  org: unknown = a.orgId,
) =>
  client.rpc("sales_orders_page", {
    p_org: org,
    p_branch: branch,
    p_from: range.from,
    p_to: range.to,
    p_after_closed_at: after?.closed_at ?? null,
    p_after_id: after?.id ?? null,
    p_limit: limit,
  });

/** Suma una columna numérica de varias filas. */
const sum = (rows: Rows, key: string) => rows.reduce((s, r) => s + Number(r[key]), 0);

const ZERO_SUMMARY = {
  orders_count: 0,
  gross_cents: 0,
  promotions_cents: 0,
  manual_discount_cents: 0,
  rewards_cents: 0,
  rewards_count: 0,
  discount_cents: 0,
  sales_cents: 0,
  tax_cents: 0,
  tips_cents: 0,
  refunds_count: 0,
  refunds_cents: 0,
  refunds_tax_cents: 0,
  refunds_tips_cents: 0,
  net_sales_cents: 0,
  net_tax_cents: 0,
  net_tips_cents: 0,
  average_ticket_cents: 0,
  cancelled_count: 0,
  by_kind: { dine_in: { orders_count: 0, sales_cents: 0 }, takeout: { orders_count: 0, sales_cents: 0 } },
};

// ---------------------------------------------------------------------------
// Permiso
// ---------------------------------------------------------------------------

describe("permiso reports.view", () => {
  const permsOf = async (orgId: string, role: string) =>
    (
      await pg.query<{ k: string }>(
        "select permission_key as k from public.role_permissions where org_id = $1 and role::text = $2 order by 1",
        [orgId, role],
      )
    ).rows.map((r) => r.k);

  it("un negocio nuevo lo da a dueño y gerente; no a cajero, mesero ni cocina", async () => {
    expect(await permsOf(a.orgId, "owner")).toContain("reports.view");
    expect(await permsOf(a.orgId, "manager")).toContain("reports.view");
    expect(await permsOf(a.orgId, "cashier")).toEqual(["order.manage", "payment.take", "reward.redeem", "shift.manage"]);
    expect(await permsOf(a.orgId, "waiter")).toEqual(["order.manage"]);
    expect(await permsOf(a.orgId, "cook")).toEqual(["kitchen.manage"]);
  });

  it("has_permission por sesión", async () => {
    const has = async (client: SupabaseClient, org = a.orgId) =>
      (await client.rpc("has_permission", { p_org: org, p_key: "reports.view" })).data;
    expect(await has(a.client)).toBe(true);
    expect(await has(manager.client)).toBe(true);
    expect(await has(cashier.client)).toBe(false);
    expect(await has(waiter.client)).toBe(false);
    expect(await has(cook.client)).toBe(false);
    expect(await has(a.client, b.orgId)).toBe(false);
  });

  it("el relleno de la migración no duplica y solo lo da a dueño y gerente", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const match = sql.match(/-- relleno:inicio\r?\n([\s\S]*?)-- relleno:fin/);
    expect(match, "marcadores del relleno en la migración").not.toBeNull();
    const backfill = match![1];
    const rows = async () =>
      (
        await pg.query<{ org: string; role: string }>(
          `select org_id as org, role::text as role from public.role_permissions
            where org_id = any ($1) and permission_key = 'reports.view' order by 1, 2`,
          [[a.orgId, b.orgId]],
        )
      ).rows;
    const expected = [a.orgId, b.orgId].sort().flatMap((org) => ["manager", "owner"].map((role) => ({ org, role })));
    await pg.query("begin");
    try {
      await pg.query("lock table public.orgs in share mode");
      await pg.query("delete from public.role_permissions where org_id = $1 and permission_key = 'reports.view'", [b.orgId]);
      await pg.query(backfill);
      await pg.query(backfill);
      expect(await rows()).toEqual(expected);
    } finally {
      await pg.query("rollback");
    }
  });
});

// ---------------------------------------------------------------------------
// Acceso
// ---------------------------------------------------------------------------

describe("acceso", () => {
  const KINDS = ["summary", "daily", "methods", "products", "categories", "staff", "shifts", "refunds"];

  it("el gerente ve lo mismo que el dueño", async () => {
    for (const kind of KINDS) {
      const owner = await report(kind, W);
      const mgr = await report(kind, W, manager.client);
      expect(mgr.error, kind).toBeNull();
      expect(mgr.data, kind).toEqual(owner.data);
    }
    const p1 = await page(W, null, 10);
    const p2 = await page(W, null, 10, manager.client);
    expect(p2.error).toBeNull();
    expect(p2.data).toEqual(p1.data);
  });

  it("cajero, mesero y cocina: forbidden en todo", async () => {
    for (const m of [cashier, waiter, cook]) {
      for (const kind of KINDS) {
        const res = await report(kind, W, m.client);
        expect(res.data, kind).toBeNull();
        expect(res.error?.message, kind).toBe("forbidden");
        expect(res.error?.code, kind).toBe("42501");
      }
      const p = await page(W, null, 10, m.client);
      expect(p.error?.message).toBe("forbidden");
    }
  });

  it("otro negocio, sucursal ajena o inexistente, usuario sin membresía: forbidden", async () => {
    // El dueño de B contra el negocio A (con la sucursal de A).
    expect((await report("summary", W, b.client)).error?.message).toBe("forbidden");
    expect((await page(W, null, 10, b.client)).error?.message).toBe("forbidden");
    // El dueño de A con la sucursal de B, o una que no existe.
    for (const branch of [b.branchId, randomUUID(), null]) {
      expect((await report("summary", W, a.client, branch)).error?.message).toBe("forbidden");
      expect((await page(W, null, 10, a.client, branch)).error?.message).toBe("forbidden");
    }
    // El dueño de A pidiendo el negocio B con la sucursal de B.
    expect((await report("summary", W, a.client, b.branchId, b.orgId)).error?.message).toBe("forbidden");
    expect((await page(W, null, 10, a.client, b.branchId, b.orgId)).error?.message).toBe("forbidden");
    expect((await report("summary", W, outsider.client)).error?.message).toBe("forbidden");
    expect((await page(W, null, 10, outsider.client)).error?.message).toBe("forbidden");
  });

  it("la clave anónima no puede ejecutarlas", async () => {
    const anon = anonClient();
    const r = await report("summary", W, anon);
    expect(r.data).toBeNull();
    expect(r.error?.code).toBe("42501");
    const p = await page(W, null, 10, anon);
    expect(p.data).toBeNull();
    expect(p.error?.code).toBe("42501");
  });

  it("si el dueño le quita reports.view al gerente, el gerente ya no ve nada", async () => {
    await pg.query("delete from public.role_permissions where org_id = $1 and role = 'manager' and permission_key = 'reports.view'", [
      a.orgId,
    ]);
    try {
      expect((await report("summary", W, manager.client)).error?.message).toBe("forbidden");
      expect((await page(W, null, 10, manager.client)).error?.message).toBe("forbidden");
    } finally {
      await pg.query("insert into public.role_permissions (org_id, role, permission_key) values ($1, 'manager', 'reports.view')", [
        a.orgId,
      ]);
    }
    expect((await report("summary", W, manager.client)).error).toBeNull();
  });

  it("un gerente desactivado ya no ve nada", async () => {
    await pg.query("update public.memberships set active = false where id = $1", [manager.membershipId]);
    try {
      expect((await report("summary", W, manager.client)).error?.message).toBe("forbidden");
    } finally {
      await pg.query("update public.memberships set active = true where id = $1", [manager.membershipId]);
    }
  });
});

// ---------------------------------------------------------------------------
// Validación
// ---------------------------------------------------------------------------

describe("validación (invalid)", () => {
  it("tipo de reporte desconocido o nulo", async () => {
    for (const kind of ["orders", "SUMMARY", "", null]) {
      expect((await report(kind, W)).error?.message, String(kind)).toBe("invalid");
    }
  });

  it("rango vacío, invertido, nulo o infinito", async () => {
    const ranges = [
      { from: W.from, to: W.from },
      { from: W.to, to: W.from },
      { from: null, to: W.to },
      { from: W.from, to: null },
      { from: "-infinity", to: W.to },
      { from: W.from, to: "infinity" },
    ];
    for (const r of ranges) {
      expect((await report("summary", r)).error?.message, JSON.stringify(r)).toBe("invalid");
      expect((await page(r, null, 10)).error?.message, JSON.stringify(r)).toBe("invalid");
    }
  });

  it("más de 400 días: invalid; exactamente 400: bien", async () => {
    const from = L("2025-10-01T00:00");
    const exact = new Date(new Date(from).getTime() + 400 * 86_400_000).toISOString();
    const over = new Date(new Date(from).getTime() + 400 * 86_400_000 + 1000).toISOString();
    expect((await report("summary", { from, to: exact })).error).toBeNull();
    expect((await report("summary", { from, to: over })).error?.message).toBe("invalid");
    expect((await page({ from, to: over }, null, 10)).error?.message).toBe("invalid");
    const daily = await report("daily", { from, to: exact });
    expect(((daily.data as J).rows as Rows).length).toBe(400);
  });

  it("página: límite fuera de 1..1000 o cursor a medias", async () => {
    for (const limit of [0, -1, 1001, null]) {
      expect((await page(W, null, limit)).error?.message, String(limit)).toBe("invalid");
    }
    expect((await page(W, { closed_at: W.from, id: null }, 10)).error?.message).toBe("invalid");
    expect((await page(W, { closed_at: null, id: randomUUID() }, 10)).error?.message).toBe("invalid");
    expect((await page(W, null, 1000)).error).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Resumen
// ---------------------------------------------------------------------------

describe("summary", () => {
  it("semana: descuento + promoción + propina + pago dividido, cancelada fuera, reembolsos de la semana", async () => {
    const s = await ok("summary", W);
    expect(s).toEqual({
      kind: "summary",
      timezone: "America/Cancun",
      from: expect.any(String),
      to: expect.any(String),
      orders_count: 3, // O2, O3, O4 (O5 cancelada no cuenta)
      gross_cents: 20880, // 2320 + 12760 + 5800 (la línea anulada no cuenta)
      promotions_cents: 2320,
      manual_discount_cents: 1044,
      rewards_cents: 0,
      rewards_count: 0,
      discount_cents: 3364,
      sales_cents: 17516, // 2320 + 9396 + 5800, sin propinas
      tax_cents: 2416, // 320 + 1296 + 800
      tips_cents: 800, // 500 + 300
      refunds_count: 2, // R1 (venta de la semana pasada) y R2
      refunds_cents: 2500,
      refunds_tax_cents: 345, // 207 + 138
      refunds_tips_cents: 100,
      net_sales_cents: 15016,
      net_tax_cents: 2071,
      net_tips_cents: 700,
      average_ticket_cents: 5839, // 17516 / 3 = 5838.67
      cancelled_count: 1,
      by_kind: { dine_in: { orders_count: 1, sales_cents: 9396 }, takeout: { orders_count: 2, sales_cents: 8120 } },
    });
    expect(iso(s.from)).toBe(iso(W.from));
    expect(iso(s.to)).toBe(iso(W.to));
  });

  it("semana anterior: el domingo 23:59 cae en ella, el lunes 00:01 no", async () => {
    expect(await ok("summary", P)).toMatchObject({
      orders_count: 3, // O0 (sáb 23:59), O1 (dom 00:01), O1b (dom 23:59)
      gross_cents: 13920,
      discount_cents: 0,
      sales_cents: 13920,
      tax_cents: 1920,
      tips_cents: 200,
      refunds_count: 0, // R1 se hizo esta semana: resta esta semana
      refunds_cents: 0,
      net_sales_cents: 13920,
      average_ticket_cents: 4640,
      cancelled_count: 0,
    });
  });

  it("meses: el 31 a las 23:59 es de octubre; el 1 a las 00:01, de noviembre", async () => {
    expect(await ok("summary", OCT)).toMatchObject({ orders_count: 1, sales_cents: 5800, tax_cents: 800, tips_cents: 0 });
    expect(await ok("summary", NOV)).toMatchObject({
      orders_count: 5,
      gross_cents: 29000,
      discount_cents: 3364,
      sales_cents: 25636,
      tax_cents: 3536,
      tips_cents: 1000,
      refunds_count: 2,
      refunds_cents: 2500,
      refunds_tips_cents: 100,
      net_sales_cents: 23136,
      average_ticket_cents: 5127, // 25636 / 5 = 5127.2
    });
  });

  it("límite superior exclusivo: una venta exactamente en `to` es del periodo siguiente", async () => {
    const at = L("2026-11-02T00:01");
    const before = await ok("summary", { from: P.from, to: at });
    const from = await ok("summary", { from: at, to: W.to });
    expect(before.orders_count).toBe(3);
    expect(from.orders_count).toBe(3);
  });

  it("sin ventas: ceros, sin dividir entre cero", async () => {
    expect(await ok("summary", EMPTY)).toEqual({
      kind: "summary",
      timezone: "America/Cancun",
      from: expect.any(String),
      to: expect.any(String),
      ...ZERO_SUMMARY,
    });
  });

  it("solo la sucursal pedida: la otra sucursal no se mezcla", async () => {
    expect(await ok("summary", W, id.branch2)).toMatchObject({
      timezone: "America/Mexico_City",
      orders_count: 1,
      sales_cents: 5800,
      refunds_count: 0,
    });
  });
});

// ---------------------------------------------------------------------------
// Por día
// ---------------------------------------------------------------------------

describe("daily", () => {
  const zero = { orders_count: 0, sales_cents: 0, tax_cents: 0, discount_cents: 0, tips_cents: 0, refunds_cents: 0, refunds_tax_cents: 0, refunds_tips_cents: 0, net_sales_cents: 0, net_tax_cents: 0 };

  it("semana: los 7 días, en orden, con días sin ventas en cero y reembolsos en su día", async () => {
    expect(await rowsOf("daily", W)).toEqual([
      { ...zero, date: "2026-11-02", orders_count: 1, sales_cents: 2320, tax_cents: 320, net_sales_cents: 2320, net_tax_cents: 320 },
      { ...zero, date: "2026-11-03", refunds_cents: 1500, refunds_tax_cents: 207, net_sales_cents: -1500, net_tax_cents: -207 },
      {
        ...zero,
        date: "2026-11-04",
        orders_count: 1,
        sales_cents: 9396,
        tax_cents: 1296,
        discount_cents: 3364,
        tips_cents: 500,
        net_sales_cents: 9396,
        net_tax_cents: 1296,
      },
      { ...zero, date: "2026-11-05", orders_count: 1, sales_cents: 5800, tax_cents: 800, tips_cents: 300, net_sales_cents: 5800, net_tax_cents: 800 },
      { ...zero, date: "2026-11-06", refunds_cents: 1000, refunds_tax_cents: 138, refunds_tips_cents: 100, net_sales_cents: -1000, net_tax_cents: -138 },
      { ...zero, date: "2026-11-07" },
      { ...zero, date: "2026-11-08" },
    ]);
  });

  it("fronteras 23:59 / 00:01 en la zona de la sucursal", async () => {
    const days = await rowsOf("daily", { from: L("2026-10-31T00:00"), to: L("2026-11-03T00:00") });
    expect(days.map((d) => [d.date, d.orders_count, d.sales_cents])).toEqual([
      ["2026-10-31", 1, 5800],
      ["2026-11-01", 2, 8120],
      ["2026-11-02", 1, 2320],
    ]);
  });

  it("la suma de los días es el resumen", async () => {
    const days = await rowsOf("daily", W);
    const s = await ok("summary", W);
    expect(sum(days, "sales_cents")).toBe(s.sales_cents);
    expect(sum(days, "net_sales_cents")).toBe(s.net_sales_cents);
    expect(sum(days, "refunds_cents")).toBe(s.refunds_cents);
    expect(sum(days, "tips_cents")).toBe(s.tips_cents);
    // El IVA por día descuenta el reembolsado (0051): la gráfica y la tarjeta de IVA coinciden.
    expect(sum(days, "refunds_tax_cents")).toBe(s.refunds_tax_cents);
    expect(sum(days, "net_tax_cents")).toBe(s.net_tax_cents);
  });

  it("los días son los de la zona de la SUCURSAL (no los del servidor ni del equipo)", async () => {
    // 3-nov 05:30 UTC = 2-nov 23:30 en Ciudad de México.
    const days = await rowsOf("daily", {
      from: "2026-11-02T00:00:00-06:00",
      to: "2026-11-04T00:00:00-06:00",
    }, id.branch2);
    expect(days.map((d) => [d.date, d.orders_count])).toEqual([
      ["2026-11-02", 1],
      ["2026-11-03", 0],
    ]);
  });

  it("sin ventas: todos los días en cero", async () => {
    const days = await rowsOf("daily", EMPTY);
    expect(days).toHaveLength(7);
    expect(days.every((d) => d.orders_count === 0 && d.net_sales_cents === 0)).toBe(true);
    expect(days[0].date).toBe("2026-01-05");
  });
});

// ---------------------------------------------------------------------------
// Formas de pago
// ---------------------------------------------------------------------------

describe("methods", () => {
  it("semana: pagos sin propina, reembolsos por su forma, propinas aparte", async () => {
    expect(await rowsOf("methods", W)).toEqual([
      {
        method: "cash",
        payments_count: 2,
        sales_cents: 6716, // O2 2320 + O3 4396 (el cambio no cuenta)
        tips_cents: 0,
        refunds_count: 1,
        refunds_cents: 1000,
        refunds_tips_cents: 100,
        net_sales_cents: 5716,
        collected_cents: 5616,
      },
      {
        method: "card",
        payments_count: 1,
        sales_cents: 5000,
        tips_cents: 500,
        refunds_count: 1,
        refunds_cents: 1500, // de una venta de la semana pasada
        refunds_tips_cents: 0,
        net_sales_cents: 3500,
        collected_cents: 4000,
      },
      {
        method: "transfer",
        payments_count: 1,
        sales_cents: 5800,
        tips_cents: 300,
        refunds_count: 0,
        refunds_cents: 0,
        refunds_tips_cents: 0,
        net_sales_cents: 5800,
        collected_cents: 6100,
      },
    ]);
  });

  it("suman el resumen (ventas, propinas y reembolsos)", async () => {
    for (const range of [W, P, NOV, OCT]) {
      const rows = await rowsOf("methods", range);
      const s = await ok("summary", range);
      expect(sum(rows, "sales_cents")).toBe(s.sales_cents);
      expect(sum(rows, "tips_cents")).toBe(s.tips_cents);
      expect(sum(rows, "refunds_cents")).toBe(s.refunds_cents);
      expect(sum(rows, "net_sales_cents")).toBe(s.net_sales_cents);
    }
  });

  it("sin ventas: las tres formas en cero", async () => {
    const rows = await rowsOf("methods", EMPTY);
    expect(rows.map((r) => r.method)).toEqual(["cash", "card", "transfer"]);
    expect(rows.every((r) => r.sales_cents === 0 && r.collected_cents === 0)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Productos y categorías
// ---------------------------------------------------------------------------

describe("products y categories", () => {
  it("semana: líneas activas de cuentas cobradas (la anulada y la cancelada no cuentan)", async () => {
    expect(await rowsOf("products", W)).toEqual([
      {
        product_id: id.quesadilla,
        name: "Quesadilla",
        category_id: id.antojitos,
        category_name: "Antojitos",
        qty: 2,
        orders_count: 2,
        gross_cents: 11600,
        discount_cents: 580,
        net_cents: 11020,
        tax_cents: 1520,
      },
      {
        product_id: id.agua,
        name: "Agua",
        category_id: id.bebidas,
        category_name: "Bebidas",
        qty: 4,
        orders_count: 2,
        gross_cents: 9280,
        discount_cents: 2784, // 3x2 (2320) + su parte del 10 % (464)
        net_cents: 6496,
        tax_cents: 896,
      },
    ]);
    expect(await rowsOf("categories", W)).toEqual([
      { category_id: id.antojitos, name: "Antojitos", qty: 2, products_count: 1, gross_cents: 11600, discount_cents: 580, net_cents: 11020, tax_cents: 1520 },
      { category_id: id.bebidas, name: "Bebidas", qty: 4, products_count: 1, gross_cents: 9280, discount_cents: 2784, net_cents: 6496, tax_cents: 896 },
    ]);
  });

  it("el neto de productos y de categorías es la venta del resumen (antes de reembolsos)", async () => {
    for (const range of [W, P, NOV]) {
      const s = await ok("summary", range);
      for (const kind of ["products", "categories"]) {
        const rows = await rowsOf(kind, range);
        expect(sum(rows, "net_cents"), kind).toBe(s.sales_cents);
        expect(sum(rows, "gross_cents"), kind).toBe(s.gross_cents);
        expect(sum(rows, "discount_cents"), kind).toBe(s.discount_cents);
        expect(sum(rows, "tax_cents"), kind).toBe(s.tax_cents);
      }
    }
  });

  it("sin ventas: listas vacías", async () => {
    expect(await rowsOf("products", EMPTY)).toEqual([]);
    expect(await rowsOf("categories", EMPTY)).toEqual([]);
    expect(await rowsOf("staff", EMPTY)).toEqual([]);
    expect(await rowsOf("shifts", EMPTY)).toEqual([]);
    expect(await rowsOf("refunds", EMPTY)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Empleados, reembolsos y cortes
// ---------------------------------------------------------------------------

describe("staff", () => {
  it("quién abrió y quién cobró, con totales", async () => {
    const rows = await rowsOf("staff", W);
    const by = Object.fromEntries(rows.map((r) => [r.membership_id as string, r]));
    expect(Object.keys(by).sort()).toEqual([a.membershipId, cashier.membershipId, waiter.membershipId].sort());
    expect(by[cashier.membershipId]).toEqual({
      membership_id: cashier.membershipId,
      display_name: "cashier de prueba",
      role: "cashier",
      opened_count: 1,
      opened_sales_cents: 2320,
      closed_count: 2,
      closed_sales_cents: 11716,
      closed_tips_cents: 500,
      rewards_count: 0,
      rewards_cents: 0,
    });
    expect(by[waiter.membershipId]).toMatchObject({ opened_count: 1, opened_sales_cents: 9396, closed_count: 0, closed_sales_cents: 0, closed_tips_cents: 0 });
    expect(by[a.membershipId]).toMatchObject({ role: "owner", opened_count: 1, opened_sales_cents: 5800, closed_count: 1, closed_sales_cents: 5800, closed_tips_cents: 300 });
    // Orden: más cobrado primero.
    expect(rows.map((r) => r.membership_id)).toEqual([cashier.membershipId, a.membershipId, waiter.membershipId]);
    const s = await ok("summary", W);
    expect(sum(rows, "opened_sales_cents")).toBe(s.sales_cents);
    expect(sum(rows, "closed_sales_cents")).toBe(s.sales_cents);
    expect(sum(rows, "closed_tips_cents")).toBe(s.tips_cents);
  });
});

describe("refunds", () => {
  it("los reembolsos del periodo, en su fecha, aunque la venta sea de otro periodo", async () => {
    const rows = await rowsOf("refunds", W);
    expect(rows).toEqual([
      {
        refund_id: id.r.R1,
        created_at: expect.any(String),
        created_at_local: "2026-11-03T10:00:00",
        order_id: id.o.O1,
        folio: 2,
        order_closed_at: expect.any(String),
        order_closed_at_local: "2026-11-01T00:01:00", // 0050: hora local del cobro original
        method: "card",
        amount_cents: 1500,
        tip_cents: 0,
        tax_cents: 207,
        reason: "Cliente inconforme",
        created_by: a.membershipId,
        created_by_name: expect.stringContaining("Dueño de"),
        authorized_by: null,
        authorized_by_name: null,
      },
      expect.objectContaining({
        refund_id: id.r.R2,
        created_at_local: "2026-11-06T12:00:00",
        order_id: id.o.O3,
        folio: 5,
        method: "cash",
        amount_cents: 1000,
        tip_cents: 100,
        tax_cents: 138,
      }),
    ]);
    expect(iso(rows[0].order_closed_at)).toBe(iso(L("2026-11-01T00:01")));
    expect(await rowsOf("refunds", P)).toEqual([]);
  });
});

describe("shifts (cortes de caja)", () => {
  it("semana: turnos cerrados en ella, con esperado, contado y diferencia por forma de pago", async () => {
    const rows = await rowsOf("shifts", W);
    expect(rows.map((r) => r.shift_id)).toEqual(id.sh.slice(1)); // SH2..SH6 (SH1 cerró el domingo 00:30)
    const sh4 = rows[2];
    expect(sh4).toMatchObject({
      shift_id: id.sh[3],
      opened_by: a.membershipId,
      closed_by: a.membershipId,
      opening_cash_cents: 10000,
      cash_in_cents: 2000,
      cash_out_cents: 0,
      sales_count: 1,
      refunds_count: 0,
      tips_cents: 500,
      note: null,
      methods: {
        cash: { sales_cents: 4396, tips_cents: 0, refunds_cents: 0, expected_cents: 16396, counted_cents: 16396, difference_cents: 0 },
        card: { sales_cents: 5000, tips_cents: 500, refunds_cents: 0, expected_cents: 5500, counted_cents: 5500, difference_cents: 0 },
        transfer: { sales_cents: 0, tips_cents: 0, refunds_cents: 0, expected_cents: 0, counted_cents: 0, difference_cents: 0 },
      },
    });
    expect(iso(sh4.opened_at)).toBe(iso(L("2026-11-04T09:00")));
    expect(iso(sh4.closed_at)).toBe(iso(L("2026-11-04T22:00")));
    // SH3: terminal esperada negativa (reembolso sin ventas), contado 0 → diferencia +1500.
    expect((rows[1].methods as J).card).toEqual({
      sales_cents: 0,
      tips_cents: 0,
      refunds_cents: 1500,
      expected_cents: -1500,
      counted_cents: 0,
      difference_cents: 1500,
    });
    // Cada fila es lo que guardó `close_shift`.
    for (const [i, row] of rows.entries()) {
      const c = closed[i + 1];
      const m = row.methods as Record<string, J>;
      expect(m.cash.expected_cents).toBe(c.expected_cash_cents);
      expect(m.cash.difference_cents).toBe(c.difference_cents);
      expect(m.card.expected_cents).toBe(c.expected_card_cents);
      expect(m.transfer.expected_cents).toBe(c.expected_transfer_cents);
      expect(row.tips_cents).toBe(c.tips_cents);
    }
    expect((await rowsOf("shifts", P)).map((r) => r.shift_id)).toEqual([id.sh[0]]);
  });
});

// ---------------------------------------------------------------------------
// Conciliación con los cortes de turno
// ---------------------------------------------------------------------------

describe("conciliación con get_shift_summary y close_shift", () => {
  // Periodos que contienen turnos ENTEROS (abiertos y cerrados dentro): la suma por forma de
  // pago del reporte debe ser exactamente la de los cortes de esos turnos.
  const cases = [
    { label: "31-oct a 6-nov (SH1..SH6)", range: { from: L("2026-10-31T00:00"), to: L("2026-11-07T00:00") }, shifts: [0, 1, 2, 3, 4, 5] },
    { label: "3 a 6-nov (SH3..SH6)", range: { from: L("2026-11-03T00:00"), to: L("2026-11-07T00:00") }, shifts: [2, 3, 4, 5] },
  ];

  it.each(cases)("$label", async ({ range, shifts }) => {
    const methods = await rowsOf("methods", range);
    const cuts = await rowsOf("shifts", range);
    expect(cuts.map((c) => c.shift_id)).toEqual(shifts.map((i) => id.sh[i]));
    const summaries = await Promise.all(
      shifts.map((i) => rpc<J>(a.client, "get_shift_summary", { p_org: a.orgId, p_branch: a.branchId, p_shift: id.sh[i] })),
    );
    for (const method of ["cash", "card", "transfer"]) {
      const row = methods.find((r) => r.method === method)!;
      const per = summaries.map((s) => (s.methods as Record<string, J>)[method]);
      // Ventas, propinas y reembolsos (importe + propina) por forma de pago.
      expect(row.sales_cents, method).toBe(sum(per, "sales_cents"));
      expect(row.tips_cents, method).toBe(sum(per, "tips_cents"));
      expect(Number(row.refunds_cents) + Number(row.refunds_tips_cents), method).toBe(sum(per, "refunds_cents"));
      // Lo que entró por esa forma = esperado del corte (efectivo: sin fondo ni movimientos).
      const stored = shifts.map((i) => closed[i]);
      const key = method === "cash" ? "expected_cash_cents" : `expected_${method}_cents`;
      const expected = sum(stored, key);
      const fund = method === "cash" ? summaries.reduce((t, s) => t + Number(s.opening_cash_cents) + Number(s.cash_in_cents) - Number(s.cash_out_cents), 0) : 0;
      expect(row.collected_cents, method).toBe(expected - fund);
      // Y los cortes del reporte traen los mismos números que `get_shift_summary`.
      expect(sum(cuts.map((c) => (c.methods as Record<string, J>)[method]), "sales_cents")).toBe(sum(per, "sales_cents"));
    }
    // Propinas: el corte congela por turno `max(propinas − propinas reembolsadas, 0)`; SH6
    // reembolsó 100 de propina sin tener propinas propias, así que su corte guarda 0 y la suma
    // de cortes queda 100 arriba de las propinas netas reales del periodo (que sí las restan).
    const s = await ok("summary", range);
    expect(s.net_tips_cents).toBe(Number(s.tips_cents) - Number(s.refunds_tips_cents));
    expect(sum(shifts.map((i) => closed[i]), "tips_cents")).toBe(Number(s.net_tips_cents) + 100);
    // Número de ventas y de reembolsos.
    expect(s.orders_count).toBe(sum(summaries, "sales_count"));
    expect(s.refunds_count).toBe(sum(summaries, "refunds_count"));
  });

  it("valores a mano del periodo completo", async () => {
    const methods = await rowsOf("methods", cases[0].range);
    expect(methods.map((r) => [r.method, r.sales_cents, r.tips_cents, r.collected_cents])).toEqual([
      ["cash", 14836, 0, 13736],
      ["card", 10800, 700, 10000],
      ["transfer", 5800, 300, 6100],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Cuentas paginadas (CSV)
// ---------------------------------------------------------------------------

describe("sales_orders_page", () => {
  it("pagina por clave (closed_at, id) sin saltar ni repetir", async () => {
    const p1 = (await page(W, null, 2)).data as J;
    const r1 = p1.rows as Rows;
    expect(r1.map((r) => r.order_id)).toEqual([id.o.O2, id.o.O3]);
    expect(p1.next).toEqual({ closed_at: r1[1].closed_at, id: id.o.O3 });
    const p2 = (await page(W, p1.next as { closed_at: string; id: string }, 2)).data as J;
    expect((p2.rows as Rows).map((r) => r.order_id)).toEqual([id.o.O4]);
    expect(p2.next).toBeNull();
    // Página llena sin más filas: la siguiente viene vacía.
    const full = (await page(W, null, 3)).data as J;
    expect((full.rows as Rows).length).toBe(3);
    const after = (await page(W, full.next as { closed_at: string; id: string }, 3)).data as J;
    expect(after.rows).toEqual([]);
    expect(after.next).toBeNull();
  });

  it("fila completa: folio, etiqueta, importes, pagos por forma y reembolsos hasta el fin del periodo", async () => {
    const rows = ((await page(W, null, 10)).data as J).rows as Rows;
    const o3 = rows.find((r) => r.order_id === id.o.O3)!;
    expect(o3).toEqual({
      order_id: id.o.O3,
      folio: 5,
      closed_at: expect.any(String),
      closed_at_local: "2026-11-04T14:00:00",
      kind: "dine_in",
      table_name: "Mesa 7",
      takeout_number: null,
      customer_name: null,
      opened_by: waiter.membershipId,
      opened_by_name: "waiter de prueba",
      closed_by: cashier.membershipId,
      closed_by_name: "cashier de prueba",
      gross_cents: 12760,
      promotions_cents: 2320,
      manual_discount_cents: 1044,
      rewards_cents: 0,
      discount_cents: 3364,
      total_cents: 9396,
      tax_cents: 1296,
      subtotal_cents: 8100,
      tip_cents: 500,
      cash_cents: 4396,
      card_cents: 5000,
      transfer_cents: 0,
      payments_count: 2,
      refunds_count: 1,
      refunded_cents: 1000,
      refunded_tip_cents: 100,
    });
    expect(iso(o3.closed_at)).toBe(iso(L("2026-11-04T14:00")));
    expect(rows.map((r) => r.folio)).toEqual([4, 5, 6]);
    const o4 = rows.find((r) => r.order_id === id.o.O4)!;
    expect(o4).toMatchObject({ kind: "takeout", table_name: null, takeout_number: 1, gross_cents: 5800, total_cents: 5800, transfer_cents: 5800, tip_cents: 300 });
    // Σ de la página = resumen.
    const s = await ok("summary", W);
    expect(sum(rows, "total_cents")).toBe(s.sales_cents);
    expect(sum(rows, "tip_cents")).toBe(s.tips_cents);
    expect(sum(rows, "cash_cents") + sum(rows, "card_cents") + sum(rows, "transfer_cents")).toBe(s.sales_cents);
  });

  it("los reembolsos de cada cuenta son los hechos antes del fin del periodo (cifra estable)", async () => {
    const inP = ((await page(P, null, 10)).data as J).rows as Rows;
    expect(inP.map((r) => r.order_id)).toEqual([id.o.O0, id.o.O1, id.o.O1b]);
    expect(inP.find((r) => r.order_id === id.o.O1)).toMatchObject({ refunded_cents: 0, refunds_count: 0, card_cents: 5800, tip_cents: 200 });
    const both = ((await page({ from: P.from, to: W.to }, null, 10)).data as J).rows as Rows;
    expect(both.find((r) => r.order_id === id.o.O1)).toMatchObject({ refunded_cents: 1500, refunds_count: 1 });
  });

  it("sin ventas: página vacía", async () => {
    expect((await page(EMPTY, null, 10)).data).toMatchObject({ rows: [], next: null, timezone: "America/Cancun" });
  });
});
