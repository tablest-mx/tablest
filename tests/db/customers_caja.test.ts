import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadLocalEnv } from "./helpers/local-env";
import { cleanup, createOrgMember, createOrgWithOwner, type OrgMember, type OrgWithOwner } from "./helpers";
import { addOk, freshOrder, payCash, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";

/**
 * Clientes y sellos, Etapa 1 (0058, sección 2 "Caja"): búsqueda por teléfono con límite y
 * bitácora sin teléfono, alta con consentimiento, vínculo de cliente a la cuenta abierta y estado
 * de lealtad de la cuenta.
 */

const env = loadLocalEnv();
const PHONE = "+529981234567";

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let waiter: OrgMember;
let cashier: OrgMember;
let cook: OrgMember;
let limited: OrgMember;
let catalog: KitchenCatalog;
const users: string[] = [];
const orgs: string[] = [];

type CustomerJson = {
  id: string;
  display_name: string | null;
  phone_last4: string | null;
  is_staff: boolean;
  balance: number;
  stamps: number;
  stamps_required: number;
  program_active: boolean;
};

const lookup = (client: SupabaseClient, phone: string, org = a.orgId, branch = a.branchId) =>
  client.rpc("customer_lookup", { p_org: org, p_branch: branch, p_phone: phone });

const register = (client: SupabaseClient, phone: string, name: string | null, org = a.orgId, branch = a.branchId) =>
  client.rpc("customer_register", {
    p_org: org,
    p_branch: branch,
    p_phone: phone,
    p_display_name: name,
    p_notice_version: "2026-11-30",
  });

const link = (
  client: SupabaseClient,
  o: { orderId: string; branch: string },
  version: number,
  customer: string | null,
  org = a.orgId,
) =>
  client.rpc("set_order_customer_link", {
    p_org: org,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: version,
    p_customer: customer,
  });

let ana: CustomerJson;

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Caja clientes A ${run}`);
  b = await createOrgWithOwner(`Caja clientes B ${run}`);
  orgs.push(a.orgId, b.orgId);
  waiter = await createOrgMember(a.orgId, "waiter");
  cashier = await createOrgMember(a.orgId, "cashier");
  cook = await createOrgMember(a.orgId, "cook");
  limited = await createOrgMember(a.orgId, "cashier");
  users.push(a.userId, b.userId, waiter.userId, cashier.userId, cook.userId, limited.userId);
  catalog = await seedKitchenCatalog(a.orgId);
}, 120_000);

afterAll(async () => {
  try {
    await cleanup(orgs, users);
  } finally {
    await pg?.end();
  }
}, 60_000);

describe("customer_register", () => {
  it("el mesero registra con nombre: created true, últimos 4 y nunca el teléfono completo", async () => {
    const res = await register(waiter.client, PHONE, "Ana");
    expect(res.error, res.error?.message).toBeNull();
    const out = res.data as { created: boolean; customer: CustomerJson };
    expect(out.created).toBe(true);
    expect(out.customer).toEqual({
      id: expect.any(String),
      display_name: "Ana",
      phone_last4: "4567",
      is_staff: false,
      balance: 0,
      stamps: 0,
      stamps_required: 10,
      program_active: false,
    });
    expect(JSON.stringify(res.data)).not.toContain("+52");
    ana = out.customer;
    const { rows } = await pg.query(
      "select consent_by, created_by, consent_notice_version, phone_e164 from public.customers where id = $1",
      [ana.id],
    );
    expect(rows[0]).toEqual({
      consent_by: waiter.membershipId,
      created_by: waiter.membershipId,
      consent_notice_version: "2026-11-30",
      phone_e164: PHONE,
    });
    const log = await pg.query(
      "select event, detail from public.access_log where org_id = $1 and membership_id = $2 and event = 'customer_registered'",
      [a.orgId, waiter.membershipId],
    );
    expect(log.rows).toEqual([{ event: "customer_registered", detail: ana.id }]);
  });

  it("el mismo teléfono otra vez: created false, sin cliente y sin fila nueva; anota el duplicado", async () => {
    const res = await register(cashier.client, PHONE, "Otra");
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ created: false });
    const { rows } = await pg.query<{ n: number }>(
      "select count(*)::int as n from public.customers where org_id = $1",
      [a.orgId],
    );
    expect(rows[0].n).toBe(1);
    const log = await pg.query(
      "select detail from public.access_log where org_id = $1 and membership_id = $2 and event = 'customer_register_duplicate'",
      [a.orgId, cashier.membershipId],
    );
    expect(log.rows).toEqual([{ detail: null }]);
  });

  it("sin nombre se permite; nombre de 61, con control, versión mala o teléfono sin + → invalid", async () => {
    const ok = await register(cashier.client, "+529980000011", null);
    expect(ok.error, ok.error?.message).toBeNull();
    expect((ok.data as { customer: CustomerJson }).customer.display_name).toBeNull();
    expect((await register(cashier.client, "+529980000012", "a".repeat(61))).error?.message).toBe("invalid");
    expect((await register(cashier.client, "+529980000012", "A\tna")).error?.message).toBe("invalid");
    expect((await register(cashier.client, "9980000012", "Ana")).error?.message).toBe("invalid");
    const badVersion = await cashier.client.rpc("customer_register", {
      p_org: a.orgId,
      p_branch: a.branchId,
      p_phone: "+529980000012",
      p_display_name: null,
      p_notice_version: "nov-2026",
    });
    expect(badVersion.error?.message).toBe("invalid");
  });

  it("el nombre se recorta", async () => {
    const res = await register(cashier.client, "+529980000013", "  Beto  ");
    expect((res.data as { customer: CustomerJson }).customer.display_name).toBe("Beto");
  });

  it("cocinero, otro negocio y sucursal ajena → forbidden", async () => {
    expect((await register(cook.client, "+529980000014", null)).error?.message).toBe("forbidden");
    expect((await register(b.client, "+529980000014", null)).error?.message).toBe("forbidden");
    expect((await register(cashier.client, "+529980000014", null, a.orgId, b.branchId)).error?.message).toBe(
      "forbidden",
    );
  });
});

describe("customer_lookup", () => {
  it("encuentra al cliente y anota customer_lookup con su id", async () => {
    const res = await lookup(waiter.client, PHONE);
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ found: true, customer: ana });
    expect(JSON.stringify(res.data)).not.toContain("+52");
    const log = await pg.query(
      "select detail from public.access_log where org_id = $1 and membership_id = $2 and event = 'customer_lookup'",
      [a.orgId, waiter.membershipId],
    );
    expect(log.rows).toEqual([{ detail: ana.id }]);
  });

  it("no encontrado: {found: false} y customer_lookup_miss sin detalle", async () => {
    const res = await lookup(waiter.client, "+529989999999");
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ found: false });
    const log = await pg.query(
      "select detail from public.access_log where org_id = $1 and membership_id = $2 and event = 'customer_lookup_miss'",
      [a.orgId, waiter.membershipId],
    );
    expect(log.rows).toEqual([{ detail: null }]);
  });

  it("el cliente de otro negocio no aparece", async () => {
    const res = await lookup(b.client, PHONE, b.orgId, b.branchId);
    expect(res.data).toEqual({ found: false });
  });

  it("un cliente anonimizado no aparece", async () => {
    const { rows } = await pg.query<{ id: string }>(
      `insert into public.customers (org_id, phone_e164, consent_at, consent_notice_version, consent_by, created_by)
       values ($1, '+529980000099', now(), '2026-11-30', $2, $2) returning id`,
      [a.orgId, a.membershipId],
    );
    await pg.query(
      "update public.customers set phone_e164 = null, anonymized_at = now() where id = $1",
      [rows[0].id],
    );
    expect((await lookup(a.client, "+529980000099")).data).toEqual({ found: false });
  });

  it("teléfono sin + → invalid; cocinero → forbidden; sucursal ajena → forbidden", async () => {
    expect((await lookup(waiter.client, "9981234567")).error?.message).toBe("invalid");
    expect((await lookup(waiter.client, "")).error?.message).toBe("invalid");
    expect((await lookup(cook.client, PHONE)).error?.message).toBe("forbidden");
    expect((await lookup(waiter.client, PHONE, a.orgId, b.branchId)).error?.message).toBe("forbidden");
  });

  it("ningún detalle de la bitácora del negocio contiene el teléfono", async () => {
    // Los detalles son UUID (hexadecimal) y pueden contener "998" por azar; un
    // teléfono de estas pruebas es "+52" o diez dígitos seguidos que empiezan en 998.
    const { rows } = await pg.query<{ n: number }>(
      "select count(*)::int as n from public.access_log where org_id = $1 and (detail like '%+52%' or detail ~ '998[0-9]{7}')",
      [a.orgId],
    );
    expect(rows[0].n).toBe(0);
  });

  it("20 búsquedas fallidas seguidas: la 21.ª es rate_limited; otra membresía sigue", async () => {
    for (let i = 0; i < 20; i++) {
      const res = await lookup(limited.client, `+5299870000${String(i).padStart(2, "0")}`);
      expect(res.error, `${i}: ${res.error?.message}`).toBeNull();
    }
    const blocked = await lookup(limited.client, PHONE);
    expect(blocked.error?.message).toBe("rate_limited");
    expect(blocked.error?.code).toBe("P0001");
    // El alta también queda cortada para esa membresía.
    expect((await register(limited.client, "+529980000077", null)).error?.message).toBe("rate_limited");
    const other = await lookup(cashier.client, PHONE);
    expect(other.error, other.error?.message).toBeNull();
    expect((other.data as { found: boolean }).found).toBe(true);
  });

  it("120 búsquedas (aciertos) en 10 minutos también cortan", async () => {
    const heavy = await createOrgMember(a.orgId, "cashier");
    users.push(heavy.userId);
    await pg.query(
      `insert into public.access_log (org_id, membership_id, event, detail)
       select $1, $2, 'customer_lookup', $3 from generate_series(1, 120)`,
      [a.orgId, heavy.membershipId, ana.id],
    );
    expect((await lookup(heavy.client, PHONE)).error?.message).toBe("rate_limited");
  });
});

describe("set_order_customer_link", () => {
  it("liga: sube la versión en 1 y copia el nombre si estaba vacío", async () => {
    const o = await freshOrder(a, waiter.client);
    const res = await link(waiter.client, o, o.version, ana.id);
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ version: o.version + 1, customer_id: ana.id, customer_name: "Ana" });
    const { rows } = await pg.query("select customer_id, customer_name, version from public.orders where id = $1", [
      o.orderId,
    ]);
    expect(rows[0]).toEqual({ customer_id: ana.id, customer_name: "Ana", version: o.version + 1 });
  });

  it("no pisa un nombre ya escrito; desligar con null conserva el nombre", async () => {
    const o = await freshOrder(a, waiter.client);
    const named = await waiter.client.rpc("set_order_customer", {
      p_org: a.orgId,
      p_branch: o.branch,
      p_order: o.orderId,
      p_expected_version: o.version,
      p_customer_name: "Mesa de Ana",
    });
    expect(named.error, named.error?.message).toBeNull();
    const v = (named.data as { version: number }).version;
    const linked = await link(waiter.client, o, v, ana.id);
    expect(linked.data).toEqual({ version: v + 1, customer_id: ana.id, customer_name: "Mesa de Ana" });
    const unlinked = await link(waiter.client, o, v + 1, null);
    expect(unlinked.error, unlinked.error?.message).toBeNull();
    expect(unlinked.data).toEqual({ version: v + 2, customer_id: null, customer_name: "Mesa de Ana" });
  });

  it("versión vieja → stale y la cuenta no cambia", async () => {
    const o = await freshOrder(a, waiter.client);
    expect((await link(waiter.client, o, o.version - 1, ana.id)).error?.message).toBe("stale");
    const { rows } = await pg.query("select customer_id from public.orders where id = $1", [o.orderId]);
    expect(rows[0].customer_id).toBeNull();
  });

  it("cuenta cobrada → conflict", async () => {
    const o = await freshOrder(a);
    await addOk(a.orgId, a.client, o, catalog.bebida, 1, []);
    await payCash(a, o);
    expect((await link(a.client, o, o.version, ana.id)).error?.message).toBe("conflict");
  });

  it("cliente de otro negocio o inexistente → not_found; cuenta de otra sucursal → not_found", async () => {
    const o = await freshOrder(a, waiter.client);
    const foreign = await register(b.client, "+529985550000", "Zoe", b.orgId, b.branchId);
    const zoe = (foreign.data as { customer: CustomerJson }).customer.id;
    expect((await link(waiter.client, o, o.version, zoe)).error?.message).toBe("not_found");
    expect((await link(waiter.client, o, o.version, randomUUID())).error?.message).toBe("not_found");
    const otherBranch = await link(waiter.client, { orderId: o.orderId, branch: a.branchId }, o.version, ana.id);
    expect(otherBranch.error?.message).toBe("not_found");
    const { rows } = await pg.query("select customer_id, version from public.orders where id = $1", [o.orderId]);
    expect(rows[0]).toEqual({ customer_id: null, version: o.version });
  });

  it("cocinero → forbidden", async () => {
    const o = await freshOrder(a, waiter.client);
    expect((await link(cook.client, o, o.version, ana.id)).error?.message).toBe("forbidden");
  });
});

describe("loyalty_order_state", () => {
  const state = (client: SupabaseClient, o: { orderId: string; branch: string }) =>
    client.rpc("loyalty_order_state", { p_org: a.orgId, p_branch: o.branch, p_order: o.orderId });

  it("sin programa y sin cliente: apagado, 10 sellos, sin cliente", async () => {
    const o = await freshOrder(a, waiter.client);
    const res = await state(waiter.client, o);
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ program_active: false, stamps_required: 10, customer: null });
  });

  it("ligada: trae al cliente con 0 sellos; el cajero (payment.take) también la lee", async () => {
    const o = await freshOrder(a, waiter.client);
    await link(waiter.client, o, o.version, ana.id);
    const res = await state(cashier.client, o);
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ program_active: false, stamps_required: 10, customer: { ...ana, stamps: 0 } });
    expect(JSON.stringify(res.data)).not.toContain("+52");
  });

  it("con programa activo de 8 sellos lo refleja", async () => {
    await pg.query(
      "insert into public.loyalty_programs (org_id, active, stamps_required) values ($1, true, 8)",
      [a.orgId],
    );
    try {
      const o = await freshOrder(a, waiter.client);
      const res = await state(waiter.client, o);
      expect(res.data).toEqual({ program_active: true, stamps_required: 8, customer: null });
    } finally {
      await pg.query("delete from public.loyalty_programs where org_id = $1", [a.orgId]);
    }
  });

  it("cuenta de otra sucursal o inexistente → not_found; cocinero → forbidden", async () => {
    const o = await freshOrder(a, waiter.client);
    expect((await state(waiter.client, { orderId: o.orderId, branch: a.branchId })).error?.message).toBe("not_found");
    expect((await state(waiter.client, { orderId: randomUUID(), branch: o.branch })).error?.message).toBe("not_found");
    expect((await state(cook.client, o)).error?.message).toBe("forbidden");
  });
});
