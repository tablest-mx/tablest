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
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { freshOrder } from "./helpers/orders";
import { unlockStaff } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";

/**
 * Clientes y sellos, Etapa 1 (0058, sección 1): tablas, permisos nuevos (`customer.manage` solo
 * con correo, `reward.redeem`, `loyalty.adjust`), relleno, RLS de solo lectura con
 * `customer_access`, guardias del libro y del cliente, y la FK `orders_customer_fk`.
 */

const env = loadLocalEnv();
const admin = adminClient();
const MIGRATION = path.resolve(__dirname, "../../supabase/migrations/0058_customers_loyalty.sql");
const NEW_KEYS = ["customer.manage", "loyalty.adjust", "reward.redeem"];

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let waiter: OrgMember;
const users: string[] = [];
const orgs: string[] = [];
/** Cliente, cuenta y fila `earn` sembrados en A. */
const seed = { customer: "", order: "", earn: "" };

let pinSeq = 58100;
async function pinEmployee(org: OrgWithOwner, role: "cashier" | "waiter" | "cook"): Promise<SupabaseClient> {
  const pin = String(pinSeq++);
  const res = await createStaff(org.client, admin, { orgId: org.orgId, role, displayName: `Cli ${pin}`, pin });
  if (!res.ok) throw new Error(`alta: ${res.error}`);
  const { data } = await admin.from("memberships").select("user_id").eq("id", res.membershipId).single<{ user_id: string }>();
  if (data) users.push(data.user_id);
  const s = anonClient();
  const u = await unlockStaff(admin, s, { orgId: org.orgId }, res.membershipId, pin);
  if (!u.ok) throw new Error(`PIN: ${u.reason}`);
  return s;
}

/** Da un permiso a un puesto saltándose los disparadores (simula un dato viejo o forzado). */
async function forceGrant(orgId: string, role: string, key: string): Promise<void> {
  await pg.query("begin");
  try {
    await pg.query("set local session_replication_role = replica");
    await pg.query(
      "insert into public.role_permissions (org_id, role, permission_key) values ($1, $2, $3) on conflict do nothing",
      [orgId, role, key],
    );
    await pg.query("commit");
  } catch (e) {
    await pg.query("rollback");
    throw e;
  }
}

async function newCustomer(org: OrgWithOwner, phone: string, name: string | null = null): Promise<string> {
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.customers (org_id, phone_e164, display_name, consent_at, consent_notice_version, consent_by, created_by)
     values ($1, $2, $3, now(), '2026-11-30', $4, $4) returning id`,
    [org.orgId, phone, name, org.membershipId],
  );
  return rows[0].id;
}

/** Ejecuta `sql` y devuelve el código de error (o null si salió bien) sin dejar la conexión abortada. */
async function codeOf(sql: string, params: unknown[] = []): Promise<string | null> {
  await pg.query("begin");
  try {
    await pg.query(sql, params);
    return null;
  } catch (e) {
    return (e as { code?: string }).code ?? "desconocido";
  } finally {
    await pg.query("rollback");
  }
}

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Clientes A ${run}`);
  b = await createOrgWithOwner(`Clientes B ${run}`);
  orgs.push(a.orgId, b.orgId);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  users.push(a.userId, b.userId, manager.userId, cashier.userId, waiter.userId);
  seed.customer = await newCustomer(a, "+529981234567", "Ana");
  seed.order = (await freshOrder(a)).orderId;
  seed.earn = (
    await pg.query<{ id: string }>(
      `insert into public.loyalty_ledger (org_id, customer_id, kind, delta, order_id)
       values ($1, $2, 'earn', 3, $3) returning id`,
      [a.orgId, seed.customer, seed.order],
    )
  ).rows[0].id;
  await pg.query("insert into public.loyalty_programs (org_id, active) values ($1, true)", [a.orgId]);
}, 120_000);

afterAll(async () => {
  try {
    await cleanup(orgs, users);
  } finally {
    await pg?.end();
  }
}, 60_000);

describe("permisos customer.manage / reward.redeem / loyalty.adjust", () => {
  const permsOf = async (orgId: string, role: string) =>
    (
      await pg.query<{ k: string }>(
        `select permission_key as k from public.role_permissions
          where org_id = $1 and role::text = $2 and permission_key = any ($3) order by 1`,
        [orgId, role, NEW_KEYS],
      )
    ).rows.map((r) => r.k);

  it("un negocio nuevo: dueño y gerente las tres; cajero solo reward.redeem; mesero y cocina ninguna", async () => {
    expect(await permsOf(a.orgId, "owner")).toEqual(NEW_KEYS);
    expect(await permsOf(a.orgId, "manager")).toEqual(NEW_KEYS);
    expect(await permsOf(a.orgId, "cashier")).toEqual(["reward.redeem"]);
    expect(await permsOf(a.orgId, "waiter")).toEqual([]);
    expect(await permsOf(a.orgId, "cook")).toEqual([]);
  });

  it("customer.manage no se puede dar a cajero, mesero ni cocina (forbidden); reward.redeem al mesero sí", async () => {
    for (const role of ["cashier", "waiter", "cook"]) {
      expect(await codeOf(
        "insert into public.role_permissions (org_id, role, permission_key) values ($1, $2, 'customer.manage')",
        [a.orgId, role],
      ), role).toBe("42501");
    }
    expect(await codeOf(
      "insert into public.role_permissions (org_id, role, permission_key) values ($1, 'waiter', 'reward.redeem')",
      [a.orgId],
    )).toBeNull();
  });

  it("el relleno de la migración da los permisos a negocios existentes, dos veces sin duplicar", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const match = sql.match(/-- relleno:inicio\r?\n([\s\S]*?)-- relleno:fin/);
    expect(match, "marcadores del relleno en la migración").not.toBeNull();
    const backfill = match![1];
    const rows = async () =>
      (
        await pg.query<{ role: string; k: string }>(
          `select role::text as role, permission_key as k from public.role_permissions
            where org_id = $1 and permission_key = any ($2) order by 1, 2`,
          [b.orgId, NEW_KEYS],
        )
      ).rows;
    const expected = [
      { role: "cashier", k: "reward.redeem" },
      ...["manager", "owner"].flatMap((role) => NEW_KEYS.map((k) => ({ role, k }))),
    ];
    await pg.query("begin");
    try {
      await pg.query("lock table public.orgs in share mode");
      await pg.query("delete from public.role_permissions where org_id = $1 and permission_key = any ($2)", [
        b.orgId,
        NEW_KEYS,
      ]);
      await pg.query(backfill);
      await pg.query(backfill);
      expect(await rows()).toEqual(expected);
    } finally {
      await pg.query("rollback");
    }
  });
});

describe("restricciones de las tablas", () => {
  it("teléfono sin + y nombre de 61 caracteres: rechazo", async () => {
    const insert = (phone: string, name: string | null) =>
      codeOf(
        `insert into public.customers (org_id, phone_e164, display_name, consent_at, consent_notice_version, consent_by, created_by)
         values ($1, $2, $3, now(), '2026-11-30', $4, $4)`,
        [a.orgId, phone, name, a.membershipId],
      );
    expect(await insert("9981234567", null)).toBe("23514");
    expect(await insert("+529980000001", "a".repeat(61))).toBe("23514");
    expect(await insert("+529980000001", " Ana")).toBe("23514");
    expect(await insert("+529980000001", "A\tna")).toBe("23514");
    expect(await insert("+529980000001", "Ana")).toBeNull();
  });

  it("el teléfono es único por negocio (otro negocio puede repetirlo)", async () => {
    expect(await codeOf(
      `insert into public.customers (org_id, phone_e164, consent_at, consent_notice_version, consent_by, created_by)
       values ($1, '+529981234567', now(), '2026-11-30', $2, $2)`,
      [a.orgId, a.membershipId],
    )).toBe("23505");
    expect(await codeOf(
      `insert into public.customers (org_id, phone_e164, consent_at, consent_notice_version, consent_by, created_by)
       values ($1, '+529981234567', now(), '2026-11-30', $2, $2)`,
      [b.orgId, b.membershipId],
    )).toBeNull();
  });

  it("libro: earn con delta negativo, adjust sin request_id y segundo earn de la cuenta: rechazo", async () => {
    const ledger = (cols: string, vals: string, params: unknown[]) =>
      codeOf(`insert into public.loyalty_ledger (org_id, customer_id, ${cols}) values ($1, $2, ${vals})`, [
        a.orgId,
        seed.customer,
        ...params,
      ]);
    expect(await ledger("kind, delta, order_id", "'earn', -1, $3", [seed.order])).toBe("23514");
    expect(await ledger("kind, delta, reason, created_by", "'adjust', 2, 'Canje', $3", [a.membershipId])).toBe("23514");
    expect(await ledger("kind, delta, order_id", "'earn', 2, $3", [seed.order])).toBe("23505");
    expect(
      await ledger("kind, delta, reason, created_by, request_id", "'adjust', 2, 'Canje', $3, $4", [
        a.membershipId,
        randomUUID(),
      ]),
    ).toBeNull();
    expect(await ledger("kind, delta, reason, created_by, request_id", "'adjust', 0, 'Canje', $3, $4", [
      a.membershipId,
      randomUUID(),
    ])).toBe("23514");
  });

  it("programa: valores por omisión y rangos", async () => {
    const { rows } = await pg.query(
      `select active, stamps_required, reward_cap_cents, max_rewards_per_order, max_stamps_per_order,
              stamps_expire_days, promo_items_earn, reward_items_earn, same_sale_redeem
         from public.loyalty_programs where org_id = $1`,
      [a.orgId],
    );
    expect(rows[0]).toEqual({
      active: true,
      stamps_required: 10,
      reward_cap_cents: null,
      max_rewards_per_order: 1,
      max_stamps_per_order: 10,
      stamps_expire_days: null,
      promo_items_earn: true,
      reward_items_earn: false,
      same_sale_redeem: false,
    });
    expect(await codeOf("update public.loyalty_programs set stamps_required = 101 where org_id = $1", [a.orgId])).toBe(
      "23514",
    );
    expect(await codeOf("insert into public.loyalty_programs (org_id) values ($1)", [a.orgId])).toBe("23505");
  });

  it("objetivos: exactamente un producto o una categoría", async () => {
    const programId = (
      await pg.query<{ id: string }>("select id from public.loyalty_programs where org_id = $1", [a.orgId])
    ).rows[0].id;
    const categoryId = (
      await pg.query<{ id: string }>(
        "insert into public.categories (org_id, name, sort_order) values ($1, $2, 1) returning id",
        [a.orgId, `Kekas ${randomUUID().slice(0, 6)}`],
      )
    ).rows[0].id;
    const target = (product: string | null, category: string | null) =>
      codeOf(
        `insert into public.loyalty_targets (org_id, program_id, role, product_id, category_id)
         values ($1, $2, 'earn', $3, $4)`,
        [a.orgId, programId, product, category],
      );
    expect(await target(null, null)).toBe("23514");
    expect(await target(null, categoryId)).toBeNull();
  });
});

describe("guardias", () => {
  it("el libro no se edita ni se borra, ni con service_role", async () => {
    const upd = await admin.from("loyalty_ledger").update({ delta: 9 }).eq("id", seed.earn);
    expect(upd.error?.message).toBe("conflict");
    const del = await admin.from("loyalty_ledger").delete().eq("id", seed.earn);
    expect(del.error?.message).toBe("conflict");
    const { rows } = await pg.query("select delta from public.loyalty_ledger where id = $1", [seed.earn]);
    expect(rows).toEqual([{ delta: 3 }]);
  });

  it("cliente: created_at y consentimiento inmutables; se anonimiza y no se des-anonimiza; no se borra", async () => {
    const id = await newCustomer(a, "+529987654321", "Luis");
    expect(await codeOf("update public.customers set created_at = now() - interval '1 day' where id = $1", [id])).toBe(
      "P0001",
    );
    expect(await codeOf("update public.customers set consent_notice_version = '2027-01-01' where id = $1", [id])).toBe(
      "P0001",
    );
    expect(await codeOf("delete from public.customers where id = $1", [id])).toBe("P0001");
    await pg.query(
      "update public.customers set phone_e164 = null, display_name = null, anonymized_at = now() where id = $1",
      [id],
    );
    expect(await codeOf(
      "update public.customers set anonymized_at = null, phone_e164 = '+529987654321' where id = $1",
      [id],
    )).toBe("P0001");
    // Anonimizado con nombre: rechazo del check.
    expect(await codeOf("update public.customers set display_name = 'X' where id = $1", [id])).toBe("23514");
  });

  it("borrar el negocio borra en cascada clientes, programa, objetivos, libro, fallas y cuentas ligadas", async () => {
    const c = await createOrgWithOwner(`Clientes C ${randomUUID().slice(0, 8)}`);
    users.push(c.userId);
    const customer = await newCustomer(c, "+529981110000", "Eva");
    const order = (await freshOrder(c)).orderId;
    await pg.query("update public.orders set customer_id = $1 where id = $2", [customer, order]);
    await pg.query(
      "insert into public.loyalty_ledger (org_id, customer_id, kind, delta, order_id) values ($1, $2, 'earn', 1, $3)",
      [c.orgId, customer, order],
    );
    const program = (
      await pg.query<{ id: string }>("insert into public.loyalty_programs (org_id) values ($1) returning id", [c.orgId])
    ).rows[0].id;
    const category = (
      await pg.query<{ id: string }>(
        "insert into public.categories (org_id, name, sort_order) values ($1, 'Kekas', 1) returning id",
        [c.orgId],
      )
    ).rows[0].id;
    await pg.query(
      "insert into public.loyalty_targets (org_id, program_id, role, category_id) values ($1, $2, 'earn', $3)",
      [c.orgId, program, category],
    );
    await pg.query(
      "insert into public.loyalty_failures (org_id, stage, order_id, message) values ($1, 'earn', $2, 'x')",
      [c.orgId, order],
    );
    const del = await admin.from("orgs").delete().eq("id", c.orgId);
    expect(del.error, del.error?.message).toBeNull();
    for (const t of ["customers", "loyalty_programs", "loyalty_targets", "loyalty_ledger", "loyalty_failures", "orders"]) {
      const { rows } = await pg.query<{ n: number }>(`select count(*)::int as n from public.${t} where org_id = $1`, [
        c.orgId,
      ]);
      expect(rows[0].n, t).toBe(0);
    }
  });
});

describe("orders_customer_fk", () => {
  it("existe, está validada y apunta a customers (org_id, id)", async () => {
    const { rows } = await pg.query<{ validated: boolean; def: string }>(
      `select convalidated as validated, pg_get_constraintdef(oid) as def
         from pg_constraint where conname = 'orders_customer_fk' and conrelid = 'public.orders'::regclass`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].validated).toBe(true);
    expect(rows[0].def).toMatch(/FOREIGN KEY \(org_id, customer_id\) REFERENCES customers\(org_id, id\)/);
  });

  it("una cuenta no puede apuntar al cliente de otro negocio", async () => {
    const other = await newCustomer(b, "+529982220000");
    expect(await codeOf("update public.orders set customer_id = $1 where id = $2", [other, seed.order])).toBe("23503");
  });
});

describe("lectura por RLS (customer.manage y cuenta con correo)", () => {
  const TABLES = ["customers", "loyalty_ledger", "loyalty_programs"];
  const count = async (client: SupabaseClient, table: string, orgId = a.orgId) => {
    const res = await client.from(table).select("org_id").eq("org_id", orgId);
    expect(res.error, `${table}: ${res.error?.message}`).toBeNull();
    return (res.data ?? []).length;
  };

  it("dueño y gerente con correo ven los datos de su negocio", async () => {
    for (const t of TABLES) {
      expect(await count(a.client, t), t).toBeGreaterThan(0);
      expect(await count(manager.client, t), t).toBeGreaterThan(0);
    }
  });

  it("cajero, mesero y el dueño de otro negocio ven 0 filas", async () => {
    for (const t of TABLES) {
      expect(await count(cashier.client, t), `cajero ${t}`).toBe(0);
      expect(await count(waiter.client, t), `mesero ${t}`).toBe(0);
      expect(await count(b.client, t), `otro negocio ${t}`).toBe(0);
    }
  });

  it("una cuenta interna (PIN) con customer.manage forzado ve 0 filas", async () => {
    const pinCashier = await pinEmployee(a, "cashier");
    await forceGrant(a.orgId, "cashier", "customer.manage");
    try {
      const has = await pinCashier.rpc("has_permission", { p_org: a.orgId, p_key: "customer.manage" });
      expect(has.data).toBe(true);
      for (const t of TABLES) expect(await count(pinCashier, t), t).toBe(0);
      const access = await pinCashier.rpc("customer_access", { p_org: a.orgId });
      expect(access.data).toBe(false);
    } finally {
      await pg.query(
        "delete from public.role_permissions where org_id = $1 and role = 'cashier' and permission_key = 'customer.manage'",
        [a.orgId],
      );
    }
  });

  it("customer_access dice true al dueño y false al cajero", async () => {
    expect((await a.client.rpc("customer_access", { p_org: a.orgId })).data).toBe(true);
    expect((await cashier.client.rpc("customer_access", { p_org: a.orgId })).data).toBe(false);
    expect((await a.client.rpc("customer_access", { p_org: b.orgId })).data).toBe(false);
  });

  it("nadie escribe directo: insert del dueño por la API → 42501", async () => {
    const ins = await a.client.from("customers").insert({
      org_id: a.orgId,
      phone_e164: "+529983330000",
      consent_at: new Date().toISOString(),
      consent_notice_version: "2026-11-30",
      consent_by: a.membershipId,
      created_by: a.membershipId,
    });
    expect(ins.error?.code).toBe("42501");
    const led = await a.client.from("loyalty_ledger").insert({
      org_id: a.orgId,
      customer_id: seed.customer,
      kind: "adjust",
      delta: 5,
      reason: "Intruso",
      request_id: randomUUID(),
      created_by: a.membershipId,
    });
    expect(led.error?.code).toBe("42501");
    const prog = await a.client.from("loyalty_programs").update({ active: false }).eq("org_id", a.orgId);
    expect(prog.error?.code).toBe("42501");
  });
});

describe("índices de apoyo", () => {
  it("existen los índices de cuentas por cliente y de bitácora por membresía", async () => {
    const { rows } = await pg.query<{ name: string }>(
      `select indexname as name from pg_indexes
        where schemaname = 'public' and indexname in ('orders_customer_closed_idx', 'access_log_member_recent_idx')
        order by 1`,
    );
    expect(rows.map((r) => r.name)).toEqual(["access_log_member_recent_idx", "orders_customer_closed_idx"]);
  });
});
