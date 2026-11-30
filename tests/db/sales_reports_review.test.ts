import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadLocalEnv } from "./helpers/local-env";
import { adminClient, anonClient, cleanup, createOrgMember, createOrgWithOwner, type OrgWithOwner } from "./helpers";
import { setRolePermission } from "@/lib/auth/permissions";
import { unlockStaff } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";
import { reportOrgIdsFor, reportsCtxFrom } from "@/lib/reports/context";
import { handleExportRequest } from "@/lib/reports/export";
import { localMidnight, resolvePeriod } from "@/lib/reports/periods";
import { addOk, freshOrder, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";

/**
 * Reportes de ventas, correcciones de la revisión: lo que se prueba contra la base real.
 */

const env = loadLocalEnv();
const admin = adminClient();
const SCL = "America/Santiago"; // 2026-09-06: la medianoche no existe (00:00 → 01:00)

let pg: Client;
let a: OrgWithOwner;
const users: string[] = [];

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Revisión reportes ${run}`);
  users.push(a.userId);
}, 60_000);

afterAll(async () => {
  try {
    await cleanup(a ? [a.orgId] : [], users);
  } finally {
    await pg?.end();
  }
}, 60_000);

type J = Record<string, unknown>;
async function report(kind: string, from: Date, to: Date, branch = a.branchId): Promise<J> {
  const res = await a.client.rpc("sales_report", {
    p_org: a.orgId,
    p_branch: branch,
    p_from: from.toISOString(),
    p_to: to.toISOString(),
    p_kind: kind,
  });
  if (res.error) throw new Error(`sales_report ${kind}: ${res.error.message}`);
  return res.data as J;
}

let pinSeq = 73000;

/** Da `reports.view` a un rol saltándose el disparador (simula un dato viejo o forzado). */
async function forceGrant(orgId: string, role: string): Promise<void> {
  await pg.query("begin");
  try {
    await pg.query("set local session_replication_role = replica");
    await pg.query(
      "insert into public.role_permissions (org_id, role, permission_key) values ($1, $2, 'reports.view') on conflict do nothing",
      [orgId, role],
    );
    await pg.query("commit");
  } catch (e) {
    await pg.query("rollback");
    throw e;
  }
}

async function pinEmployee(org: OrgWithOwner, role: "cashier" | "waiter" | "cook"): Promise<SupabaseClient> {
  const pin = String(pinSeq++);
  const res = await createStaff(org.client, admin, { orgId: org.orgId, role, displayName: `Rep ${pin}`, pin });
  if (!res.ok) throw new Error(`alta: ${res.error}`);
  const { data } = await admin.from("memberships").select("user_id").eq("id", res.membershipId).single<{ user_id: string }>();
  if (data) users.push(data.user_id);
  const s = anonClient();
  const u = await unlockStaff(admin, s, { orgId: org.orgId }, res.membershipId, pin);
  if (!u.ok) throw new Error(`PIN: ${u.reason}`);
  return s;
}

describe("reports.view: solo cuentas con correo (G6)", () => {
  const W = { from: new Date("2026-11-16T05:00:00Z"), to: new Date("2026-11-23T05:00:00Z") };

  it("el dueño no puede dar reports.view a cajero, mesero ni cocina (app y base)", async () => {
    for (const role of ["cashier", "waiter", "cook"] as const) {
      const r = await setRolePermission(a.client, admin, { orgId: a.orgId, role, permissionKey: "reports.view", enabled: true });
      expect(r).toEqual({ ok: false, error: "not_allowed" });
      const direct = await a.client
        .from("role_permissions")
        .insert({ org_id: a.orgId, role, permission_key: "reports.view" });
      expect(direct.error?.code).toBe("42501");
    }
    const { rows } = await pg.query(
      "select role from public.role_permissions where org_id = $1 and permission_key = 'reports.view' order by role",
      [a.orgId],
    );
    expect(rows.map((r) => r.role)).toEqual(["owner", "manager"]);
    // Al gerente sí se le puede quitar y volver a dar.
    expect(await setRolePermission(a.client, admin, { orgId: a.orgId, role: "manager", permissionKey: "reports.view", enabled: false })).toEqual({ ok: true });
    expect(await setRolePermission(a.client, admin, { orgId: a.orgId, role: "manager", permissionKey: "reports.view", enabled: true })).toEqual({ ok: true });
  });

  it("cajero con PIN y el permiso forzado: forbidden al llamar las funciones directo", async () => {
    const cashierPin = await pinEmployee(a, "cashier");
    await forceGrant(a.orgId, "cashier");
    try {
      const has = await cashierPin.rpc("has_permission", { p_org: a.orgId, p_key: "reports.view" });
      expect(has.data).toBe(true); // el permiso está, pero la cuenta es de empleado
      const rep = await cashierPin.rpc("sales_report", {
        p_org: a.orgId,
        p_branch: a.branchId,
        p_from: W.from.toISOString(),
        p_to: W.to.toISOString(),
        p_kind: "summary",
      });
      expect(rep.error?.code).toBe("42501");
      expect(rep.data).toBeNull();
      const page = await cashierPin.rpc("sales_orders_page", {
        p_org: a.orgId,
        p_branch: a.branchId,
        p_from: W.from.toISOString(),
        p_to: W.to.toISOString(),
        p_after_closed_at: null,
        p_after_id: null,
        p_limit: 10,
      });
      expect(page.error?.code).toBe("42501");
    } finally {
      await pg.query("delete from public.role_permissions where org_id = $1 and role = 'cashier' and permission_key = 'reports.view'", [a.orgId]);
    }
  });

  it("/reportes y /reportes/export usan el MISMO criterio (correo + has_permission)", async () => {
    const cashier = await createOrgMember(a.orgId, "cashier"); // cuenta con correo
    const manager = await createOrgMember(a.orgId, "manager");
    users.push(cashier.userId, manager.userId);
    const exportStatus = async (client: SupabaseClient) =>
      (
        await handleExportRequest(
          new URL(`http://localhost/reportes/export?kind=dias&org=${a.orgId}&branch=${a.branchId}&d=2026-11-18`),
          (org, br) => reportsCtxFrom(client, null, org, br),
        )
      ).status;

    // Sin permiso: ninguna de las dos.
    expect(await reportOrgIdsFor(cashier.client)).toEqual([]);
    expect(await exportStatus(cashier.client)).toBe(403);
    // Gerente: las dos.
    expect(await reportOrgIdsFor(manager.client)).toEqual([a.orgId]);
    expect(await exportStatus(manager.client)).toBe(200);
    // Cajero con correo y el permiso (forzado): las dos, igual.
    await forceGrant(a.orgId, "cashier");
    try {
      expect(await reportOrgIdsFor(cashier.client)).toEqual([a.orgId]);
      expect(await exportStatus(cashier.client)).toBe(200);
    } finally {
      await pg.query("delete from public.role_permissions where org_id = $1 and role = 'cashier' and permission_key = 'reports.view'", [a.orgId]);
    }
    // Cuenta de empleado con PIN: ninguna.
    const pinCook = await pinEmployee(a, "cook");
    expect(await reportOrgIdsFor(pinCook)).toEqual([]);
    // Sin caja vinculada la cuenta interna ni siquiera tiene contexto (401); con ella, 403.
    expect([401, 403]).toContain(await exportStatus(pinCook));
  });
});

// ---------------------------------------------------------------- ventas reales "ahora"

/** Rango alrededor de ahora (las ventas del fixture se cobran en el momento). */
const NOW_RANGE = () => ({ from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000) });

type Sale = { branch: string; orderId: string; version: number; shift: string };

/** Cuenta para llevar en una sucursal nueva con turno abierto; cobrada con `payments`. */
async function sale(
  cat: KitchenCatalog,
  items: { product: string; qty: number }[],
  payments: J[] | ((total: number) => J[]),
  customer: string | null = null,
  into?: { branch: string; shift: string },
): Promise<Sale> {
  let o: Sale;
  if (into) {
    const res = await a.client.rpc("open_order", {
      p_org: a.orgId,
      p_branch: into.branch,
      p_kind: "takeout",
      p_table: null,
      p_customer_name: customer,
    });
    if (res.error) throw new Error(`open_order: ${res.error.message}`);
    const d = res.data as { order_id: string; version: number };
    o = { branch: into.branch, shift: into.shift, orderId: d.order_id, version: d.version };
  } else {
    const f = await freshOrder(a);
    // Sucursal nueva: la cuenta la abre `freshOrder` sin cliente (para un cliente, usar `into`).
    if (customer !== null) throw new Error("cliente: usa `into`");
    o = { branch: f.branch, shift: f.shift, orderId: f.orderId, version: f.version };
  }
  for (const it of items) await addOk(a.orgId, a.client, o, it.product, it.qty, []);
  const total = (await pg.query<{ t: number }>("select total_cents as t from public.orders where id = $1", [o.orderId])).rows[0].t;
  const pay = await a.client.rpc("pay_order", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_payments: typeof payments === "function" ? payments(total) : payments,
    p_request_id: randomUUID(),
  });
  if (pay.error) throw new Error(`pay_order: ${pay.error.message}`);
  return o;
}

async function refundOf(o: Sale, amount: number, method: string): Promise<void> {
  const r = await a.client.rpc("refund_order", {
    p_org: a.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_amount_cents: amount,
    p_tip_cents: 0,
    p_method: method,
    p_reason: "Prueba",
    p_request_id: randomUUID(),
  });
  if (r.error) throw new Error(`refund_order: ${r.error.message}`);
}

const card = (amount: number) => ({ method: "card", amount_cents: amount, tip_cents: 0, received_cents: null, reference: null });

describe("CSV de reembolsos: cobro original en hora local (G7)", () => {
  let cat: KitchenCatalog;
  let o: Sale;
  beforeAll(async () => {
    cat = await seedKitchenCatalog(a.orgId);
    o = await sale(cat, [{ product: cat.bebida, qty: 2 }], (t) => [card(t)]);
    await refundOf(o, 1000, "card");
  }, 60_000);

  it("sales_report refunds trae order_closed_at_local en la zona de la sucursal", async () => {
    const r = NOW_RANGE();
    const rows = (await report("refunds", r.from, r.to, o.branch)).rows as J[];
    expect(rows).toHaveLength(1);
    const { rows: exp } = await pg.query<{ local: string }>(
      `select to_char(o.closed_at at time zone b.timezone, 'YYYY-MM-DD"T"HH24:MI:SS') as local
         from public.orders o join public.branches b on b.id = o.branch_id where o.id = $1`,
      [o.orderId],
    );
    expect(rows[0].order_closed_at_local).toBe(exp[0].local);
  });

  it("el CSV de reembolsos usa la hora local del cobro original", async () => {
    const res = await handleExportRequest(
      new URL(`http://localhost/reportes/export?kind=reembolsos&org=${a.orgId}&branch=${o.branch}`),
      (org, br) => reportsCtxFrom(a.client, null, org, br),
    );
    expect(res.status).toBe(200);
    const lines = (await res.text()).split("\r\n");
    expect(lines[0]).toContain('"Cobro original (local)"');
    expect(lines[1]).toMatch(/,"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}"$/);
  });
});

describe("casos que faltaban (G9)", () => {
  let cat: KitchenCatalog;
  let s1: Sale; // 2 bebidas (7000) por terminal; reembolso de 2000 en EFECTIVO
  let free: string; // producto de precio 0
  beforeAll(async () => {
    cat = await seedKitchenCatalog(a.orgId);
    s1 = await sale(cat, [{ product: cat.bebida, qty: 2 }], (t) => [card(t)]);
    await refundOf(s1, 2000, "cash");
    const { data: tax } = await admin.from("taxes").select("id").eq("org_id", a.orgId).eq("name", "IVA 16 %").single<{ id: string }>();
    const { data: prod, error } = await admin
      .from("products")
      .insert({ org_id: a.orgId, category_id: (await admin.from("products").select("category_id").eq("id", cat.bebida).single<{ category_id: string }>()).data!.category_id, tax_id: tax!.id, name: "Cortesía", base_price_cents: 0, active: true })
      .select("id")
      .single<{ id: string }>();
    if (error) throw new Error(error.message);
    free = prod!.id;
  }, 90_000);

  it("reembolso con otra forma de pago: neto negativo en esa forma y todo cuadra con el resumen", async () => {
    const r = NOW_RANGE();
    const methods = (await report("methods", r.from, r.to, s1.branch)).rows as J[];
    const by = Object.fromEntries(methods.map((m) => [m.method as string, m]));
    expect(by.card).toMatchObject({ payments_count: 1, sales_cents: 7000, refunds_cents: 0, net_sales_cents: 7000 });
    expect(by.cash).toMatchObject({ payments_count: 0, sales_cents: 0, refunds_count: 1, refunds_cents: 2000, net_sales_cents: -2000, collected_cents: -2000 });
    const summary = await report("summary", r.from, r.to, s1.branch);
    expect(summary).toMatchObject({ sales_cents: 7000, refunds_cents: 2000, net_sales_cents: 5000 });
    expect(methods.reduce((t, m) => t + Number(m.net_sales_cents), 0)).toBe(5000);
    // La gráfica por día: el neto del día también es 5000 (reembolso en su día).
    const daily = (await report("daily", r.from, r.to, s1.branch)).rows as J[];
    expect(daily.reduce((t, d) => t + Number(d.net_sales_cents), 0)).toBe(5000);
  });

  it("producto que cambia de categoría después de la venta: cuenta en su categoría ACTUAL (regla de 0048)", async () => {
    const r = NOW_RANGE();
    const before = (await report("categories", r.from, r.to, s1.branch)).rows as J[];
    expect(before).toEqual([expect.objectContaining({ name: "Antojitos", qty: 2, net_cents: 7000 })]);
    const { data: c2 } = await admin.from("categories").insert({ org_id: a.orgId, name: "Bebidas", sort_order: 2 }).select("id").single<{ id: string }>();
    await admin.from("products").update({ category_id: c2!.id }).eq("id", cat.bebida);
    const after = (await report("categories", r.from, r.to, s1.branch)).rows as J[];
    expect(after).toEqual([expect.objectContaining({ category_id: c2!.id, name: "Bebidas", qty: 2, net_cents: 7000 })]);
    const products = (await report("products", r.from, r.to, s1.branch)).rows as J[];
    expect(products[0]).toMatchObject({ category_name: "Bebidas", net_cents: 7000 });
    // Productos y categorías siguen siendo ANTES de reembolsos (el resumen sí los resta).
    expect(after.reduce((t, x) => t + Number(x.net_cents), 0)).toBe(7000);
  });

  it("cuenta con total 0 y sin pagos: cuenta como cuenta, sin pagos ni importes", async () => {
    const z = await sale(cat, [{ product: free, qty: 1 }], []);
    const r = NOW_RANGE();
    const summary = await report("summary", r.from, r.to, z.branch);
    expect(summary).toMatchObject({ orders_count: 1, sales_cents: 0, net_sales_cents: 0, average_ticket_cents: 0 });
    const methods = (await report("methods", r.from, r.to, z.branch)).rows as J[];
    expect(methods.every((m) => m.payments_count === 0 && m.sales_cents === 0)).toBe(true);
    const page = await a.client.rpc("sales_orders_page", {
      p_org: a.orgId,
      p_branch: z.branch,
      p_from: r.from.toISOString(),
      p_to: r.to.toISOString(),
      p_after_closed_at: null,
      p_after_id: null,
      p_limit: 10,
    });
    expect(page.error).toBeNull();
    expect((page.data as { rows: J[] }).rows).toEqual([
      expect.objectContaining({ total_cents: 0, payments_count: 0, cash_cents: 0, card_cents: 0, transfer_cents: 0 }),
    ]);
    const products = (await report("products", r.from, r.to, z.branch)).rows as J[];
    expect(products).toEqual([expect.objectContaining({ product_id: free, qty: 1, net_cents: 0 })]);
  });

  it("CSV de cuentas: cliente con espacio inicial o tipo fecha llega protegido", async () => {
    const into = { branch: s1.branch, shift: s1.shift };
    await sale(cat, [{ product: cat.bebida, qty: 1 }], (t) => [card(t)], "3/4", into);
    await sale(cat, [{ product: cat.bebida, qty: 1 }], (t) => [card(t)], " =1+1", into);
    const res = await handleExportRequest(
      new URL(`http://localhost/reportes/export?kind=ordenes&org=${a.orgId}&branch=${s1.branch}`),
      (org, br) => reportsCtxFrom(a.client, null, org, br),
    );
    const text = await res.text();
    expect(text).toContain(`"'3/4"`);
    // `open_order` puede recortar el espacio; con o sin él, sale con apóstrofo.
    expect(text).toMatch(/"' ?=1\+1"/);
    expect(text).toContain(",35.00,"); // el importe sigue siendo número
  });
});

describe("daily en una zona con cambio de horario a las 00:00 (G2)", () => {
  beforeAll(async () => {
    await pg.query("update public.branches set timezone = $1 where id = $2", [SCL, a.branchId]);
  });
  afterAll(async () => {
    await pg.query("update public.branches set timezone = 'America/Cancun' where id = $1", [a.branchId]);
  });

  it("el día del cambio da UN renglón (sin el 5 de sept colado)", async () => {
    const from = localMidnight("2026-09-06", SCL);
    const to = localMidnight("2026-09-07", SCL);
    const rows = (await report("daily", from, to)).rows as J[];
    expect(rows.map((r) => r.date)).toEqual(["2026-09-06"]);
  });

  it("la semana que contiene el cambio da sus 7 días y la siguiente también", async () => {
    for (const anchor of ["2026-09-06", "2026-09-07"]) {
      const p = resolvePeriod("week", anchor, SCL);
      const rows = (await report("daily", p.from, p.to)).rows as J[];
      expect(rows).toHaveLength(7);
      expect(rows[0].date).toBe(p.fromDate);
      expect(rows[6].date).toBe(p.toDate);
    }
  });
});
