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
import { unlockStaff } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";
import { addOk, payCash, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";
import { reportsCtxFrom } from "@/lib/reports/context";
import {
  getSalesReport,
  listOrdersPage,
  REPORT_KINDS,
  type ReportsCtx,
} from "@/lib/reports/service";

/**
 * Reportes de ventas, Tarea 2: capa de servicio (`getSalesReport`, `listOrdersPage`) y contexto
 * (`reportsCtxFrom`) contra la base real. Las cifras exactas de cada sección las cubre
 * `sales_reports.test.ts`; aquí se prueba el mapeo de respuestas, errores y permisos.
 */

const admin = adminClient();
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let cat: KitchenCatalog;
let branch: string;
const staffUsers: string[] = [];

const range = () => ({ from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000) });
const ctxFor = (client: SupabaseClient, org = a.orgId, br = branch): ReportsCtx => ({ db: client, orgId: org, branchId: br });

async function sale(): Promise<void> {
  const open = await a.client.rpc("open_order", {
    p_org: a.orgId,
    p_branch: branch,
    p_kind: "takeout",
    p_table: null,
    p_customer_name: null,
  });
  if (open.error) throw new Error(open.error.message);
  const o = { ...(open.data as { order_id: string; version: number }) };
  const order = { orderId: o.order_id, version: o.version, branch };
  await addOk(a.orgId, a.client, order, cat.bebida, 2, []);
  await payCash(a, order);
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Reportes svc A ${run}`);
  b = await createOrgWithOwner(`Reportes svc B ${run}`);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  cat = await seedKitchenCatalog(a.orgId);
  branch = a.branchId;
  const shift = await a.client.rpc("open_shift", { p_org: a.orgId, p_branch: branch, p_opening_cash_cents: 10000 });
  if (shift.error) throw new Error(shift.error.message);
  await sale();
  await sale();
}, 90_000);

afterAll(async () => {
  await cleanup([a.orgId, b.orgId], [a.userId, b.userId, manager.userId, cashier.userId, ...staffUsers]);
});

describe("getSalesReport", () => {
  it("dueño y gerente leen cada sección con la forma tipada", async () => {
    for (const client of [a.client, manager.client]) {
      const s = await getSalesReport(ctxFor(client), "summary", range());
      expect(s.ok).toBe(true);
      if (!s.ok) return;
      expect(s.data.ordersCount).toBe(2);
      expect(s.data.salesCents).toBe(14000); // 2 × (2 × 3500), sin propina
      expect(s.data.netSalesCents).toBe(14000);
      expect(s.data.averageTicketCents).toBe(7000);
      expect(s.data.byKind.takeout).toEqual({ ordersCount: 2, salesCents: 14000 });
      expect(s.data.byKind.dineIn).toEqual({ ordersCount: 0, salesCents: 0 });
      expect(typeof s.data.timezone).toBe("string");
    }
    const daily = await getSalesReport(ctxFor(a.client), "daily", range());
    expect(daily.ok && daily.data.reduce((t, r) => t + r.salesCents, 0)).toBe(14000);
    const methods = await getSalesReport(ctxFor(a.client), "methods", range());
    expect(methods.ok && methods.data.map((m) => m.method)).toEqual(["cash", "card", "transfer"]);
    expect(methods.ok && methods.data[0].salesCents).toBe(14000);
    const products = await getSalesReport(ctxFor(a.client), "products", range());
    expect(products.ok && products.data[0]).toMatchObject({ name: "Agua de horchata", qty: 4, netCents: 14000 });
    for (const kind of REPORT_KINDS) {
      const r = await getSalesReport(ctxFor(a.client), kind, range());
      expect(r.ok, kind).toBe(true);
    }
  });

  it("rango sin ventas: ceros, sin error", async () => {
    const from = new Date("2020-01-01T00:00:00Z");
    const r = await getSalesReport(ctxFor(a.client), "summary", { from, to: new Date(from.getTime() + 7 * 86_400_000) });
    expect(r.ok && r.data.ordersCount).toBe(0);
    expect(r.ok && r.data.averageTicketCents).toBe(0);
  });

  it("cajero: forbidden; otro negocio y sucursal ajena: forbidden", async () => {
    expect(await getSalesReport(ctxFor(cashier.client), "summary", range())).toEqual({ ok: false, error: "forbidden" });
    expect(await getSalesReport(ctxFor(b.client), "summary", range())).toEqual({ ok: false, error: "forbidden" });
    expect(await getSalesReport(ctxFor(a.client, a.orgId, b.branchId), "summary", range())).toEqual({
      ok: false,
      error: "forbidden",
    });
  });

  it("entradas malas: invalid sin llegar a la base", async () => {
    const boom = {
      rpc: () => {
        throw new Error("no debe llamar a la base");
      },
    } as unknown as SupabaseClient;
    const ctx = ctxFor(boom);
    const now = new Date();
    const later = new Date(now.getTime() + 1000);
    expect(await getSalesReport(ctx, "nope" as never, { from: now, to: later })).toEqual({ ok: false, error: "invalid" });
    expect(await getSalesReport(ctx, "summary", { from: later, to: now })).toEqual({ ok: false, error: "invalid" });
    expect(await getSalesReport(ctx, "summary", { from: now, to: now })).toEqual({ ok: false, error: "invalid" });
    expect(await getSalesReport(ctx, "summary", { from: new Date(Number.NaN), to: later })).toEqual({ ok: false, error: "invalid" });
    const long = new Date(now.getTime() + 401 * 86_400_000);
    expect(await getSalesReport(ctx, "daily", { from: now, to: long })).toEqual({ ok: false, error: "invalid" });
  });

  it("respuesta con otra forma: failed", async () => {
    const odd = { rpc: async () => ({ data: { rows: [{ date: 5 }] }, error: null }) } as unknown as SupabaseClient;
    expect(await getSalesReport(ctxFor(odd), "daily", range())).toEqual({ ok: false, error: "failed" });
    const nothing = { rpc: async () => ({ data: null, error: null }) } as unknown as SupabaseClient;
    expect(await getSalesReport(ctxFor(nothing), "summary", range())).toEqual({ ok: false, error: "failed" });
  });
});

describe("listOrdersPage", () => {
  it("pagina por clave sin repetir ni omitir cuentas", async () => {
    const first = await listOrdersPage(ctxFor(a.client), range(), null, 1);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.rows).toHaveLength(1);
    expect(first.data.next).not.toBeNull();
    expect(first.data.rows[0]).toMatchObject({ totalCents: 7000, cashCents: 7000, kind: "takeout", paymentsCount: 1 });
    const second = await listOrdersPage(ctxFor(a.client), range(), first.data.next, 1);
    expect(second.ok && second.data.rows).toHaveLength(1);
    expect(second.ok && second.data.rows[0].orderId).not.toBe(first.data.rows[0].orderId);
    const third = await listOrdersPage(ctxFor(a.client), range(), second.ok ? second.data.next : null, 1);
    expect(third.ok && third.data.rows).toHaveLength(0);
    expect(third.ok && third.data.next).toBeNull();
    const all = await listOrdersPage(ctxFor(a.client), range(), null, 1000);
    expect(all.ok && all.data.rows).toHaveLength(2);
    expect(all.ok && all.data.next).toBeNull();
  });

  it("permisos y entradas malas", async () => {
    expect(await listOrdersPage(ctxFor(cashier.client), range(), null, 10)).toEqual({ ok: false, error: "forbidden" });
    expect(await listOrdersPage(ctxFor(a.client), range(), null, 0)).toEqual({ ok: false, error: "invalid" });
    expect(await listOrdersPage(ctxFor(a.client), range(), null, 1001)).toEqual({ ok: false, error: "invalid" });
    expect(await listOrdersPage(ctxFor(a.client), range(), null, 1.5)).toEqual({ ok: false, error: "invalid" });
    expect(await listOrdersPage(ctxFor(a.client), range(), { closedAt: "x", id: randomUUID() }, 10)).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await listOrdersPage(ctxFor(a.client), range(), { closedAt: new Date().toISOString(), id: "no" }, 10)).toEqual({
      ok: false,
      error: "invalid",
    });
  });
});

describe("reportsCtxFrom", () => {
  it("dueño y gerente eligen una sucursal de su negocio", async () => {
    for (const client of [a.client, manager.client]) {
      const r = await reportsCtxFrom(client, null, a.orgId, branch);
      expect(r.ok && r.data).toMatchObject({ orgId: a.orgId, branchId: branch });
    }
  });

  it("sin sucursal elegida ni caja vinculada: no_device; con la caja del negocio, esa sucursal", async () => {
    expect(await reportsCtxFrom(a.client, null, a.orgId)).toEqual({ ok: false, error: "no_device" });
    const r = await reportsCtxFrom(a.client, { orgId: a.orgId, branchId: branch, deviceId: randomUUID() }, a.orgId);
    expect(r.ok && r.data.branchId).toBe(branch);
  });

  it("cajero: forbidden; sin sesión de negocio ajeno o sucursal ajena: forbidden", async () => {
    expect(await reportsCtxFrom(cashier.client, null, a.orgId, branch)).toEqual({ ok: false, error: "forbidden" });
    expect(await reportsCtxFrom(a.client, null, b.orgId, branch)).toEqual({ ok: false, error: "unauthenticated" });
    expect(await reportsCtxFrom(a.client, null, a.orgId, b.branchId)).toEqual({ ok: false, error: "forbidden" });
  });

  it("sucursal mal escrita: invalid; sesión anónima: unauthenticated", async () => {
    expect(await reportsCtxFrom(a.client, null, a.orgId, "no-es-uuid")).toEqual({ ok: false, error: "invalid" });
    expect(await reportsCtxFrom(anonClient(), null, a.orgId, branch)).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("empleado con PIN (cajero) en su caja: forbidden", async () => {
    const created = await createStaff(a.client, admin, { orgId: a.orgId, role: "cashier", displayName: "Rep PIN", pin: "61610" });
    if (!created.ok) throw new Error(`alta: ${created.error}`);
    const row = await admin.from("memberships").select("user_id").eq("id", created.membershipId).single<{ user_id: string }>();
    if (row.data) staffUsers.push(row.data.user_id);
    const s = anonClient();
    const u = await unlockStaff(admin, s, { orgId: a.orgId }, created.membershipId, "61610");
    if (!u.ok) throw new Error(`PIN: ${u.reason}`);
    const device = { orgId: a.orgId, branchId: branch, deviceId: randomUUID() };
    expect(await reportsCtxFrom(s, device, null, branch)).toEqual({ ok: false, error: "forbidden" });
  });
});
