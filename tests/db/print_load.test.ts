import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { addOk, freshOrder, payCash, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";

/**
 * Lectura de los tickets (`loadTicket`, src/lib/print/load.ts) contra Supabase local con sesiones
 * reales: el mismo acceso que la pantalla que los abre. Lo único simulado: de dónde salen la
 * sesión y la cookie de vinculación, y las traducciones del rótulo.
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
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) =>
    ({ takeoutWord: "Para llevar", "account.tableFallback": "Mesa", "sale.tableFallback": "Mesa" })[key] ?? key,
}));

import { comandaUrl, paidComandaUrl } from "@/lib/print/frame";
import { loadTicket } from "@/lib/print/load";
import { buildTicket } from "@/lib/print/ticket";

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember;
let waiter: OrgMember;
let cat: KitchenCatalog;
const orgIds: string[] = [];
const userIds: string[] = [];

/** Cuenta para llevar de A con una ronda enviada (2 bebidas) y una línea pendiente. */
async function sentOrder() {
  const o = await freshOrder(a, cashier.client);
  await addOk(a.orgId, cashier.client, o, cat.bebida, 2, [], "sin hielo");
  const sent = await cashier.client.rpc("send_to_kitchen", {
    p_org: a.orgId,
    p_order: o.orderId,
    p_expected_version: o.version,
  });
  if (sent.error) throw new Error(sent.error.message);
  o.version = (sent.data as { version: number }).version;
  return { ...o, round: (sent.data as { round: number }).round };
}

const as = (client: unknown, orgId: string, branchId: string) => {
  sess.session = client;
  sess.device = { orgId, branchId };
};

beforeAll(async () => {
  a = await createOrgWithOwner(`Tickets A ${Date.now()}`);
  b = await createOrgWithOwner(`Tickets B ${Date.now()}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(cashier.userId, waiter.userId);
  cat = await seedKitchenCatalog(a.orgId);
});

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

afterEach(() => {
  sess.session = null;
  sess.device = null;
});

describe("loadTicket: comanda y cuenta", () => {
  it("la caja del negocio lee la comanda de su ronda (con o sin marca de reimpresión)", async () => {
    const o = await sentOrder();
    as(cashier.client, a.orgId, o.branch);
    const r = await loadTicket({ kind: "comanda", orderId: o.orderId, round: String(o.round) });
    expect(r.ok).toBe(true);
    if (!r.ok || r.data.kind !== "comanda") throw new Error("esperaba comanda");
    expect(r.data).toMatchObject({ round: o.round, reprint: false, label: "Para llevar 1", widthMm: 80 });
    const lines = buildTicket(r.data, { locale: "es", now: new Date(), timeZone: "UTC" });
    expect((lines ?? []).map((l) => l.text).join("\n")).toContain("sin hielo");

    const again = await loadTicket({ kind: "comanda", orderId: o.orderId, round: String(o.round), reprint: true });
    expect(again.ok && again.data.kind === "comanda" && again.data.reprint).toBe(true);
    expect((await loadTicket({ kind: "cuenta", orderId: o.orderId })).ok).toBe(true);
  });

  it("ronda o cuenta mal formadas: not_found sin leer", async () => {
    const o = await sentOrder();
    as(cashier.client, a.orgId, o.branch);
    for (const round of ["0", "-1", "abc", "1.5", "9999999"]) {
      expect(await loadTicket({ kind: "comanda", orderId: o.orderId, round }), round).toEqual({ ok: false, error: "not_found" });
    }
    expect(await loadTicket({ kind: "cuenta", orderId: "no-es-uuid" })).toEqual({ ok: false, error: "not_found" });
  });

  it("negocio ajeno: con su propia caja no ve la cuenta de A", async () => {
    const o = await sentOrder();
    as(b.client, b.orgId, b.branchId);
    for (const req of [
      { kind: "comanda" as const, orderId: o.orderId, round: String(o.round) },
      { kind: "cuenta" as const, orderId: o.orderId },
      { kind: "recibo" as const, orderId: o.orderId },
    ]) {
      expect(await loadTicket(req), req.kind).toEqual({ ok: false, error: "not_found" });
    }
  });

  it("sin caja vinculada, sin sesión o sin permiso no se lee nada", async () => {
    const o = await sentOrder();
    const req = { kind: "comanda" as const, orderId: o.orderId, round: String(o.round) };
    sess.session = cashier.client;
    sess.device = null;
    expect(await loadTicket(req)).toEqual({ ok: false, error: "no_device" });
    as(anonClient(), a.orgId, o.branch);
    expect(await loadTicket(req)).toEqual({ ok: false, error: "unauthenticated" });

    // El mesero (order.manage) lee la comanda pero no el recibo (payment.take).
    as(waiter.client, a.orgId, o.branch);
    expect((await loadTicket(req)).ok).toBe(true);
    expect(await loadTicket({ kind: "recibo", orderId: o.orderId })).toEqual({ ok: false, error: "forbidden" });

    // Sin order.manage ni payment.take: ni comanda ni cuenta.
    const admin = adminClient();
    const del = await admin
      .from("role_permissions")
      .delete()
      .eq("org_id", a.orgId)
      .eq("role", "waiter")
      .eq("permission_key", "order.manage");
    if (del.error) throw new Error(del.error.message);
    try {
      expect(await loadTicket(req)).toEqual({ ok: false, error: "forbidden" });
      expect(await loadTicket({ kind: "cuenta", orderId: o.orderId })).toEqual({ ok: false, error: "forbidden" });
    } finally {
      await admin.from("role_permissions").insert({ org_id: a.orgId, role: "waiter", permission_key: "order.manage" });
    }
  });
});

describe("loadTicket: recibo", () => {
  it("tras cobrar sin enviar, la comanda de sent_round y el recibo se leen", async () => {
    const o = await freshOrder(a, cashier.client);
    await addOk(a.orgId, cashier.client, o, cat.bebida, 1, []);
    const paid = await payCash(a, o, cashier.client);
    expect(paid.sent_round).toBe(1);
    // Lo que la pantalla de cobro encola al registrarse el cobro.
    expect(paidComandaUrl(paid)).toBe(comandaUrl(o.orderId, 1));
    as(cashier.client, a.orgId, o.branch);
    const comanda = await loadTicket({ kind: "comanda", orderId: o.orderId, round: String(paid.sent_round) });
    expect(comanda.ok && comanda.data.kind === "comanda" && comanda.data.reprint).toBe(false);
    const recibo = await loadTicket({ kind: "recibo", orderId: o.orderId });
    expect(recibo.ok && recibo.data.kind === "recibo" && recibo.data.sale.folio).toBeGreaterThan(0);
  });
});

describe("loadTicket: ticket de prueba (?org de la dirección)", () => {
  it("solo el dueño o gerente con correo de ESE negocio; ?org ajeno o mal formado no", async () => {
    sess.session = a.client;
    expect((await loadTicket({ kind: "prueba", org: a.orgId })).ok).toBe(true);
    expect(await loadTicket({ kind: "prueba", org: b.orgId })).toEqual({ ok: false, error: "forbidden" });
    expect(await loadTicket({ kind: "prueba", org: "" })).toEqual({ ok: false, error: "invalid" });
    expect(await loadTicket({ kind: "prueba", org: "x' or 1=1" })).toEqual({ ok: false, error: "invalid" });
    sess.session = cashier.client;
    expect(await loadTicket({ kind: "prueba", org: a.orgId })).toEqual({ ok: false, error: "forbidden" });
    sess.session = anonClient();
    expect(await loadTicket({ kind: "prueba", org: a.orgId })).toEqual({ ok: false, error: "unauthenticated" });
  });
});
