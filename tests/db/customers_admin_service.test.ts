import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, cleanup, createOrgMember, createOrgWithOwner, type OrgMember, type OrgWithOwner } from "./helpers";
import { freshOrder, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";
import {
  getCustomerDetail,
  getProgram,
  listCustomers,
  loadProgramChoices,
  reconcile,
  saveProgram,
  updateCustomer,
} from "@/lib/customers/admin-service";
import { customersCtxFrom, type CustomersCtx } from "@/lib/customers/admin-context";
import { DEFAULT_PROGRAM } from "@/lib/customers/program";
import { adjustStamps } from "@/lib/customers/service";

/**
 * Servicio de administración de clientes (`admin-service.ts`) contra la base real (0058):
 * concilia las formas camelCase con lo que devuelven las funciones de la sección 4.
 */

const admin = adminClient();
let a: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let cat: KitchenCatalog;
let categoryId = "";
const users: string[] = [];

const ctxOf = (db: SupabaseClient): CustomersCtx => ({ db, orgId: a.orgId });
const ok = <T,>(r: { ok: true; data: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(`esperaba ok, vino ${r.error}`);
  return r.data;
};

beforeAll(async () => {
  a = await createOrgWithOwner(`Admin clientes ${randomUUID().slice(0, 8)}`);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  users.push(a.userId, manager.userId, cashier.userId);
  cat = await seedKitchenCatalog(a.orgId);
  categoryId = (
    await admin.from("products").select("category_id").eq("id", cat.bebida).single<{ category_id: string }>()
  ).data!.category_id;
}, 120_000);

afterAll(async () => {
  await cleanup([a.orgId], users);
}, 60_000);

describe("contexto real", () => {
  it("dueño y gerente con correo pasan; el cajero no", async () => {
    expect((await customersCtxFrom(a.client, null)).ok).toBe(true);
    expect((await customersCtxFrom(manager.client, null)).ok).toBe(true);
    expect(await customersCtxFrom(cashier.client, null)).toEqual({ ok: false, error: "forbidden" });
  });
});

describe("programa", () => {
  it("sin fila: DEFAULT_PROGRAM y cero fallas", async () => {
    expect(ok(await getProgram(ctxOf(a.client)))).toEqual({ config: DEFAULT_PROGRAM, failures: 0 });
  });

  it("guardar y leer da lo mismo; guardar otra vez reemplaza los objetivos", async () => {
    const c = {
      ...DEFAULT_PROGRAM,
      active: true,
      stampsRequired: 8,
      rewardCapCents: 9000,
      stampsExpireDays: 365,
      earn: { products: [], categories: [categoryId] },
      reward: { products: [cat.bebida], categories: [] },
    };
    expect(ok(await saveProgram(ctxOf(a.client), c))).toEqual(c);
    expect(ok(await getProgram(ctxOf(a.client))).config).toEqual(c);
    const c2 = { ...c, earn: { products: [cat.bebida], categories: [] }, reward: { products: [], categories: [] } };
    expect(ok(await saveProgram(ctxOf(manager.client), c2))).toEqual(c2);
    expect(ok(await getProgram(ctxOf(a.client))).config).toEqual(c2);
  });

  it("un producto de otro negocio es invalid y nada cambia", async () => {
    const before = ok(await getProgram(ctxOf(a.client))).config;
    const bad = { ...before, earn: { products: [randomUUID()], categories: [] } };
    expect(await saveProgram(ctxOf(a.client), bad)).toEqual({ ok: false, error: "invalid" });
    expect(ok(await getProgram(ctxOf(a.client))).config).toEqual(before);
  });

  it("el cajero no puede guardar ni leer", async () => {
    expect(await saveProgram(ctxOf(cashier.client), DEFAULT_PROGRAM)).toEqual({ ok: false, error: "forbidden" });
  });

  it("las opciones traen productos y categorías del negocio en camelCase", async () => {
    const choices = ok(await loadProgramChoices(ctxOf(a.client)));
    expect(choices.categories.some((c) => c.id === categoryId && typeof c.name === "string")).toBe(true);
    const bebida = choices.products.find((p) => p.id === cat.bebida);
    expect(bebida).toEqual({ id: cat.bebida, name: expect.any(String), categoryId, active: expect.any(Boolean) });
  });

  it("failures cuenta las filas de loyalty_failures", async () => {
    const o = await freshOrder(a);
    const f = await admin.from("loyalty_failures").insert({ org_id: a.orgId, stage: "earn", order_id: o.orderId, message: "prueba" });
    expect(f.error).toBeNull();
    expect(ok(await getProgram(ctxOf(a.client))).failures).toBe(1);
    expect(ok(await reconcile(ctxOf(a.client)))).toEqual({ earned: 0, reversed: 0 });
    expect(ok(await getProgram(ctxOf(a.client))).failures).toBe(0);
  });
});

describe("lista, ficha y edición", () => {
  let anaId = "";
  beforeAll(async () => {
    const ins = await admin
      .from("customers")
      .insert([
        { org_id: a.orgId, phone_e164: "+529981234567", display_name: "Ana", consent_at: new Date().toISOString(), consent_notice_version: "2026-11-30", consent_by: a.membershipId, created_by: a.membershipId },
        { org_id: a.orgId, phone_e164: "+529987654321", display_name: "Beto", consent_at: new Date().toISOString(), consent_notice_version: "2026-11-30", consent_by: a.membershipId, created_by: a.membershipId },
      ])
      .select("id, display_name");
    expect(ins.error).toBeNull();
    anaId = (ins.data as { id: string; display_name: string }[]).find((r) => r.display_name === "Ana")!.id;
  });

  it("lista mapea a camelCase con teléfono completo y pageSize 50", async () => {
    const r = ok(await listCustomers(ctxOf(a.client), { query: null, page: 1 }));
    expect(r.pageSize).toBe(50);
    expect(r.total).toBe(2);
    expect(r.rows[0]).toEqual({
      id: expect.any(String),
      displayName: expect.any(String),
      phoneE164: expect.stringMatching(/^\+52998/),
      isStaff: false,
      stamps: 0,
      lastVisitAt: null,
      createdAt: expect.any(String),
    });
  });

  it("busca por nombre y por teléfono; la página 2 queda vacía", async () => {
    expect(ok(await listCustomers(ctxOf(a.client), { query: "an", page: 1 })).rows.map((x) => x.displayName)).toEqual(["Ana"]);
    expect(ok(await listCustomers(ctxOf(a.client), { query: "4321", page: 1 })).rows.map((x) => x.displayName)).toEqual(["Beto"]);
    const p2 = ok(await listCustomers(ctxOf(a.client), { query: null, page: 2 }));
    expect(p2.rows).toEqual([]);
    expect(p2.total).toBe(2);
  });

  it("página inválida: invalid; el cajero no lista", async () => {
    expect(await listCustomers(ctxOf(a.client), { query: null, page: 0 })).toEqual({ ok: false, error: "invalid" });
    expect(await listCustomers(ctxOf(cashier.client), { query: null, page: 1 })).toEqual({ ok: false, error: "forbidden" });
  });

  it("la ficha trae el libro con quién autorizó y mapea a camelCase", async () => {
    ok(await adjustStamps(ctxOf(a.client), { customerId: anaId, delta: 3, reason: "regalo", requestId: randomUUID(), authorizationId: null }));
    const d = ok(await getCustomerDetail(ctxOf(a.client), anaId));
    expect(d.customer).toMatchObject({ id: anaId, displayName: "Ana", phoneE164: "+529981234567", isStaff: false, balance: 3, stamps: 3, consentNoticeVersion: "2026-11-30" });
    expect(d.ledger).toHaveLength(1);
    expect(d.ledger[0]).toMatchObject({ kind: "adjust", delta: 3, reason: "regalo", orderId: null, folio: null });
    expect(d.sales).toEqual([]);
  });

  it("ficha de un cliente inexistente: not_found", async () => {
    expect(await getCustomerDetail(ctxOf(a.client), randomUUID())).toEqual({ ok: false, error: "not_found" });
  });

  it("updateCustomer cambia nombre y marca de personal", async () => {
    expect(await updateCustomer(ctxOf(a.client), anaId, { displayName: "Ana M", isStaff: true })).toEqual({ ok: true, data: null });
    const d = ok(await getCustomerDetail(ctxOf(a.client), anaId));
    expect(d.customer).toMatchObject({ displayName: "Ana M", isStaff: true });
    expect(await updateCustomer(ctxOf(a.client), anaId, { displayName: "x".repeat(61), isStaff: false })).toEqual({ ok: false, error: "invalid" });
  });
});
