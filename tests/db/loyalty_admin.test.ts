import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { addOk, freshOrder, payCash, receipt, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";
import { unlockStaff } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";

/**
 * Clientes y sellos, Etapa 1 (0058, sección 4 "Administración"): configuración del programa,
 * lista y ficha de clientes y edición. Todo exige `customer_access` (customer.manage + correo).
 */

const env = loadLocalEnv();
const admin = adminClient();

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let waiter: OrgMember;
let catA: KitchenCatalog;
let catB: KitchenCatalog;
let catAId: string;
const users: string[] = [];
const orgs: string[] = [];
const ids = { ana: "", bea: "", luis: "" };

type Config = {
  active: boolean;
  stamps_required: number;
  reward_cap_cents: number | null;
  max_rewards_per_order: number;
  max_stamps_per_order: number;
  stamps_expire_days: number | null;
  promo_items_earn: boolean;
  reward_items_earn: boolean;
  same_sale_redeem: boolean;
  earn: { products: string[]; categories: string[] };
  reward: { products: string[]; categories: string[] };
};

const save = (client: SupabaseClient, config: unknown, org = a.orgId) =>
  client.rpc("loyalty_program_save", { p_org: org, p_config: config });

const list = (client: SupabaseClient, query: string | null, limit = 50, offset = 0) =>
  client.rpc("customer_list", { p_org: a.orgId, p_query: query, p_limit: limit, p_offset: offset });

const detail = (client: SupabaseClient, customer: string, org = a.orgId) =>
  client.rpc("customer_detail", { p_org: org, p_customer: customer });

const update = (client: SupabaseClient, customer: string, name: string | null, staff: boolean | null) =>
  client.rpc("customer_update", { p_org: a.orgId, p_customer: customer, p_display_name: name, p_is_staff: staff });

const sorted = (xs: string[]) => [...xs].sort();

let pinSeq = 58400;
async function pinCashierWithManage(): Promise<SupabaseClient> {
  const pin = String(pinSeq++);
  const res = await createStaff(a.client, admin, { orgId: a.orgId, role: "cashier", displayName: `Adm ${pin}`, pin });
  if (!res.ok) throw new Error(`alta: ${res.error}`);
  const { data } = await admin.from("memberships").select("user_id").eq("id", res.membershipId).single<{ user_id: string }>();
  if (data) users.push(data.user_id);
  const s = anonClient();
  const u = await unlockStaff(admin, s, { orgId: a.orgId }, res.membershipId, pin);
  if (!u.ok) throw new Error(`PIN: ${u.reason}`);
  return s;
}

async function register(phone: string, name: string | null): Promise<string> {
  const res = await a.client.rpc("customer_register", {
    p_org: a.orgId,
    p_branch: a.branchId,
    p_phone: phone,
    p_display_name: name,
    p_notice_version: "2026-11-30",
  });
  if (res.error) throw new Error(`customer_register: ${res.error.message}`);
  return (res.data as { customer: { id: string } }).customer.id;
}

function config(over: Partial<Config> = {}): Config {
  return {
    active: true,
    stamps_required: 8,
    reward_cap_cents: 5000,
    max_rewards_per_order: 2,
    max_stamps_per_order: 12,
    stamps_expire_days: 365,
    promo_items_earn: false,
    reward_items_earn: true,
    same_sale_redeem: true,
    earn: { products: [], categories: [catAId] },
    reward: { products: [catA.quesadilla, catA.bebida], categories: [] },
    ...over,
  };
}

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Admin clientes A ${run}`);
  b = await createOrgWithOwner(`Admin clientes B ${run}`);
  orgs.push(a.orgId, b.orgId);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  users.push(a.userId, b.userId, manager.userId, cashier.userId, waiter.userId);
  catA = await seedKitchenCatalog(a.orgId);
  catB = await seedKitchenCatalog(b.orgId);
  catAId = (
    await pg.query<{ category_id: string }>("select category_id from public.products where id = $1", [catA.quesadilla])
  ).rows[0].category_id;
  ids.ana = await register("+529981234567", "Ana");
  ids.bea = await register("+529987770000", "Bea");
  ids.luis = await register("+529985550000", "Luis");
}, 180_000);

afterAll(async () => {
  try {
    await cleanup(orgs, users);
  } finally {
    await pg?.end();
  }
}, 60_000);

describe("loyalty_program_save", () => {
  it("guarda y se lee igual por RLS; guardar otra vez reemplaza objetivos sin duplicar", async () => {
    const c = config();
    const res = await save(a.client, c);
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ ...c, reward: { products: sorted(c.reward.products), categories: [] } });

    const prog = await a.client.from("loyalty_programs").select("*").eq("org_id", a.orgId).single();
    expect(prog.data).toMatchObject({
      active: true,
      stamps_required: 8,
      reward_cap_cents: 5000,
      max_rewards_per_order: 2,
      max_stamps_per_order: 12,
      stamps_expire_days: 365,
      promo_items_earn: false,
      reward_items_earn: true,
      same_sale_redeem: true,
      updated_by: a.membershipId,
    });
    const targets = await a.client.from("loyalty_targets").select("role, product_id, category_id").eq("org_id", a.orgId);
    expect(targets.data).toHaveLength(3);

    const again = await save(manager.client, config({ earn: { products: [catA.bebida], categories: [] } }));
    expect(again.error, again.error?.message).toBeNull();
    const after = await a.client
      .from("loyalty_targets")
      .select("role, product_id, category_id")
      .eq("org_id", a.orgId)
      .order("role");
    expect(after.data).toHaveLength(3);
    expect(after.data!.filter((t) => t.role === "earn")).toEqual([
      { role: "earn", product_id: catA.bebida, category_id: null },
    ]);
    const progs = await pg.query<{ n: number }>("select count(*)::int as n from public.loyalty_programs where org_id = $1", [
      a.orgId,
    ]);
    expect(progs.rows[0].n).toBe(1);
    const log = await pg.query<{ n: number }>(
      "select count(*)::int as n from public.access_log where org_id = $1 and event = 'loyalty_program_saved'",
      [a.orgId],
    );
    expect(log.rows[0].n).toBe(2);
  });

  it("nulos permitidos: sin tope y sin vencimiento; apagado sin objetivos", async () => {
    const res = await save(
      a.client,
      config({
        active: false,
        reward_cap_cents: null,
        stamps_expire_days: null,
        earn: { products: [], categories: [] },
        reward: { products: [], categories: [] },
      }),
    );
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toMatchObject({ active: false, reward_cap_cents: null, stamps_expire_days: null });
  });

  it("fuera de rango, ajenos, repetidos, sin earn activo o forma rota → invalid y nada cambia", async () => {
    await save(a.client, config());
    const snapshot = async () =>
      (
        await pg.query(
          `select p.stamps_required, p.active,
                  (select count(*)::int from public.loyalty_targets t where t.org_id = p.org_id) as targets
             from public.loyalty_programs p where p.org_id = $1`,
          [a.orgId],
        )
      ).rows[0];
    const before = await snapshot();
    const bad: unknown[] = [
      config({ stamps_required: 0 }),
      config({ stamps_required: 101 }),
      config({ max_rewards_per_order: 11 }),
      config({ max_stamps_per_order: 0 }),
      config({ reward_cap_cents: 0 }),
      config({ stamps_expire_days: 3651 }),
      config({ stamps_required: 1.5 as unknown as number }),
      config({ earn: { products: [catB.quesadilla], categories: [] } }),
      config({ reward: { products: [], categories: [randomUUID()] } }),
      config({ earn: { products: [catA.bebida, catA.bebida], categories: [] } }),
      config({ active: true, earn: { products: [], categories: [] } }),
      config({ earn: { products: ["no-uuid"], categories: [] } }),
      config({ earn: { products: Array.from({ length: 501 }, () => randomUUID()), categories: [] } }),
      { ...config(), active: "sí" },
      (() => {
        const missing: Record<string, unknown> = { ...config() };
        delete missing.promo_items_earn;
        return missing;
      })(),
      null,
      [],
    ];
    for (const [i, c] of bad.entries()) {
      const res = await save(a.client, c);
      expect(res.error?.message, `caso ${i}`).toBe("invalid");
    }
    expect(await snapshot()).toEqual(before);
  });
});

describe("customer_list", () => {
  type Row = { id: string; display_name: string | null; phone_e164: string; is_staff: boolean; balance: number; stamps: number };

  it("sin búsqueda: todos, con teléfono completo y total", async () => {
    const res = await list(a.client, null);
    expect(res.error, res.error?.message).toBeNull();
    const out = res.data as { total: number; rows: Row[] };
    expect(out.total).toBe(3);
    expect(out.rows.map((r) => r.id).sort()).toEqual([ids.ana, ids.bea, ids.luis].sort());
    expect(out.rows.find((r) => r.id === ids.ana)).toMatchObject({
      display_name: "Ana",
      phone_e164: "+529981234567",
      is_staff: false,
      balance: 0,
      stamps: 0,
      last_visit_at: null,
      created_at: expect.any(String),
    });
  });

  it("búsqueda por dígitos y por nombre; % no es comodín", async () => {
    const byDigits = (await list(a.client, "4567")).data as { total: number; rows: Row[] };
    expect(byDigits.rows.map((r) => r.id)).toEqual([ids.ana]);
    const byName = (await list(a.client, "an")).data as { total: number; rows: Row[] };
    expect(byName.rows.map((r) => r.id)).toEqual([ids.ana]);
    const wild = (await list(a.client, "a%")).data as { total: number; rows: Row[] };
    expect(wild).toEqual({ total: 0, rows: [] });
    const under = (await list(a.client, "_")).data as { total: number };
    expect(under.total).toBe(0);
  });

  it("paginación: total correcto con límite 1", async () => {
    const p1 = (await list(a.client, null, 1, 0)).data as { total: number; rows: Row[] };
    const p2 = (await list(a.client, null, 1, 1)).data as { total: number; rows: Row[] };
    expect(p1.total).toBe(3);
    expect(p2.total).toBe(3);
    expect(p1.rows).toHaveLength(1);
    expect(p2.rows).toHaveLength(1);
    expect(p1.rows[0].id).not.toBe(p2.rows[0].id);
    expect((await list(a.client, null, 0)).error?.message).toBe("invalid");
    expect((await list(a.client, null, 101)).error?.message).toBe("invalid");
    expect((await list(a.client, null, 10, -1)).error?.message).toBe("invalid");
  });

  it("orden: última visita primero", async () => {
    await pg.query("update public.customers set last_visit_at = now() where id = $1", [ids.luis]);
    const out = (await list(a.client, null)).data as { rows: Row[] };
    expect(out.rows[0].id).toBe(ids.luis);
  });

  it("excluye anonimizados", async () => {
    const gone = await register("+529980001111", "Temporal");
    await pg.query(
      "update public.customers set phone_e164 = null, display_name = null, anonymized_at = now() where id = $1",
      [gone],
    );
    const out = (await list(a.client, null)).data as { total: number; rows: Row[] };
    expect(out.rows.map((r) => r.id)).not.toContain(gone);
    expect((await detail(a.client, gone)).error?.message).toBe("not_found");
  });
});

describe("customer_detail", () => {
  it("ficha con constancia, libro (folio y quién autorizó) y solo ventas cobradas", async () => {
    await save(a.client, config({ earn: { products: [], categories: [catAId] }, stamps_required: 10 }));
    const sale = await freshOrder(a);
    const linked = await a.client.rpc("set_order_customer_link", {
      p_org: a.orgId,
      p_branch: sale.branch,
      p_order: sale.orderId,
      p_expected_version: sale.version,
      p_customer: ids.ana,
    });
    sale.version = (linked.data as { version: number }).version;
    await addOk(a.orgId, a.client, sale, catA.bebida, 2, []);
    const paid = await payCash(a, sale);
    // Cuenta abierta ligada: no sale en compras.
    const open = await freshOrder(a);
    await a.client.rpc("set_order_customer_link", {
      p_org: a.orgId,
      p_branch: open.branch,
      p_order: open.orderId,
      p_expected_version: open.version,
      p_customer: ids.ana,
    });
    const auth = await receipt(a, "loyalty.adjust", ids.ana, null, "Tarjeta de papel", 4, cashier.membershipId);
    const adj = await cashier.client.rpc("loyalty_adjust", {
      p_org: a.orgId,
      p_customer: ids.ana,
      p_delta: 4,
      p_reason: "Tarjeta de papel",
      p_request_id: randomUUID(),
      p_authorization: auth,
    });
    expect(adj.error, adj.error?.message).toBeNull();

    const res = await detail(a.client, ids.ana);
    expect(res.error, res.error?.message).toBeNull();
    const out = res.data as {
      customer: Record<string, unknown>;
      ledger: Record<string, unknown>[];
      sales: Record<string, unknown>[];
    };
    expect(out.customer).toMatchObject({
      id: ids.ana,
      display_name: "Ana",
      phone_e164: "+529981234567",
      is_staff: false,
      consent_notice_version: "2026-11-30",
      consent_at: expect.any(String),
      created_at: expect.any(String),
      last_visit_at: expect.any(String),
      balance: 6,
      stamps: 6,
    });
    expect(out.ledger).toHaveLength(2);
    const adjustRow = out.ledger.find((l) => l.kind === "adjust")!;
    expect(adjustRow).toMatchObject({
      delta: 4,
      order_id: null,
      folio: null,
      reason: "Tarjeta de papel",
      created_by_name: "cashier de prueba",
      authorized_by_name: expect.stringContaining("Dueño de"),
    });
    const earnRow = out.ledger.find((l) => l.kind === "earn")!;
    expect(earnRow).toMatchObject({ delta: 2, order_id: sale.orderId, folio: paid.folio, authorized_by_name: null });
    expect(out.sales).toEqual([
      { order_id: sale.orderId, folio: paid.folio, closed_at: expect.any(String), total_cents: paid.total_cents },
    ]);
    const log = await pg.query(
      "select membership_id from public.access_log where org_id = $1 and event = 'customer_viewed' and detail = $2",
      [a.orgId, ids.ana],
    );
    expect(log.rows).toEqual([{ membership_id: a.membershipId }]);
  });

  it("cliente de otro negocio o inexistente → not_found", async () => {
    expect((await detail(a.client, randomUUID())).error?.message).toBe("not_found");
    expect((await detail(b.client, ids.ana, b.orgId)).error?.message).toBe("not_found");
  });
});

describe("customer_update", () => {
  it("marca personal y cambia el nombre; nombre vacío = sin nombre", async () => {
    const res = await update(a.client, ids.bea, "  Beatriz ", true);
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toEqual({ id: ids.bea, display_name: "Beatriz", is_staff: true });
    const cleared = await update(manager.client, ids.bea, "", true);
    expect(cleared.data).toEqual({ id: ids.bea, display_name: null, is_staff: true });
  });

  it("nombre de 61 o con control, o is_staff nulo → invalid; ajeno → not_found; anonimizado → conflict", async () => {
    expect((await update(a.client, ids.luis, "a".repeat(61), false)).error?.message).toBe("invalid");
    expect((await update(a.client, ids.luis, "Lu\nis", false)).error?.message).toBe("invalid");
    expect((await update(a.client, ids.luis, "Luis", null)).error?.message).toBe("invalid");
    expect((await update(a.client, randomUUID(), "Luis", false)).error?.message).toBe("not_found");
    const gone = await register("+529980002222", null);
    await pg.query("update public.customers set phone_e164 = null, anonymized_at = now() where id = $1", [gone]);
    expect((await update(a.client, gone, "X", false)).error?.message).toBe("conflict");
  });
});

describe("permisos: solo customer.manage con correo", () => {
  const expectForbidden = async (who: string, client: SupabaseClient) => {
    expect((await save(client, config())).error?.message, `${who} save`).toBe("forbidden");
    expect((await list(client, null)).error?.message, `${who} list`).toBe("forbidden");
    expect((await detail(client, ids.ana)).error?.message, `${who} detail`).toBe("forbidden");
    expect((await update(client, ids.ana, "X", false)).error?.message, `${who} update`).toBe("forbidden");
  };

  it("cajero, mesero y el dueño de otro negocio → forbidden en las cuatro", async () => {
    await expectForbidden("cajero", cashier.client);
    await expectForbidden("mesero", waiter.client);
    await expectForbidden("otro negocio", b.client);
  });

  it("cuenta interna (PIN) con customer.manage forzado → forbidden en las cuatro", async () => {
    const pinCashier = await pinCashierWithManage();
    await pg.query("begin");
    try {
      await pg.query("set local session_replication_role = replica");
      await pg.query(
        "insert into public.role_permissions (org_id, role, permission_key) values ($1, 'cashier', 'customer.manage') on conflict do nothing",
        [a.orgId],
      );
      await pg.query("commit");
    } catch (e) {
      await pg.query("rollback");
      throw e;
    }
    try {
      const has = await pinCashier.rpc("has_permission", { p_org: a.orgId, p_key: "customer.manage" });
      expect(has.data).toBe(true);
      await expectForbidden("cuenta interna", pinCashier);
    } finally {
      await pg.query(
        "delete from public.role_permissions where org_id = $1 and role = 'cashier' and permission_key = 'customer.manage'",
        [a.orgId],
      );
    }
  });
});
