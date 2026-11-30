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
import { unlockStaff } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";

/**
 * Inventario, Etapa 1 (0053): permisos solo-correo `inventory.view`/`inventory.manage`,
 * tablas de costeo con RLS por permiso y la cotización de precio `inventory_quote_price`.
 */

const env = loadLocalEnv();
const admin = adminClient();
const MIGRATION = path.resolve(__dirname, "../../supabase/migrations/0053_inventory_costing.sql");
const INVENTORY_KEYS = ["inventory.manage", "inventory.view"];

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let waiter: OrgMember;
const users: string[] = [];
const item = { a: "", b: "", aSal: "" };

let pinSeq = 76000;
async function pinEmployee(org: OrgWithOwner, role: "cashier" | "waiter" | "cook"): Promise<SupabaseClient> {
  const pin = String(pinSeq++);
  const res = await createStaff(org.client, admin, { orgId: org.orgId, role, displayName: `Inv ${pin}`, pin });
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

const newItem = async (orgId: string, name: string, extra: Record<string, unknown> = {}) =>
  (
    await pg.query<{ id: string }>(
      `insert into public.inventory_items (org_id, name, base_unit, purchase_label, purchase_factor)
       values ($1, $2, coalesce($3, 'g'), coalesce($4, 'kg'), coalesce($5::integer, 1000)) returning id`,
      [orgId, name, extra.base_unit ?? null, extra.purchase_label ?? null, extra.purchase_factor ?? null],
    )
  ).rows[0].id;

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Inventario A ${run}`);
  b = await createOrgWithOwner(`Inventario B ${run}`);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  users.push(a.userId, b.userId, manager.userId, cashier.userId, waiter.userId);
  item.a = await newItem(a.orgId, "Nopales");
  item.aSal = await newItem(a.orgId, "Sal");
  item.b = await newItem(b.orgId, "Nopales B");
}, 120_000);

afterAll(async () => {
  try {
    await cleanup([a, b].filter(Boolean).map((o) => o.orgId), users);
  } finally {
    await pg?.end();
  }
}, 60_000);

type Quote = { cost_cc: number; prev_cost_cc: number | null; changed_bps: number | null };

const quote = (
  client: SupabaseClient,
  args: Partial<{ org: unknown; branch: unknown; item: unknown; cost: unknown; source: unknown; note: unknown; request: unknown }> = {},
) =>
  client.rpc("inventory_quote_price", {
    p_org: "org" in args ? args.org : a.orgId,
    p_branch: "branch" in args ? args.branch : a.branchId,
    p_item: "item" in args ? args.item : item.a,
    p_cost_cc: "cost" in args ? args.cost : 320,
    p_source: "source" in args ? args.source : "quote",
    p_note: "note" in args ? args.note : null,
    p_request_id: "request" in args ? args.request : randomUUID(),
  });

const logCount = async (orgId: string, itemId: string) =>
  (
    await pg.query<{ n: number }>(
      "select count(*)::int as n from public.inventory_price_log where org_id = $1 and item_id = $2",
      [orgId, itemId],
    )
  ).rows[0].n;

describe("permisos inventory.view / inventory.manage", () => {
  const permsOf = async (orgId: string, role: string) =>
    (
      await pg.query<{ k: string }>(
        `select permission_key as k from public.role_permissions
          where org_id = $1 and role::text = $2 and permission_key like 'inventory.%' order by 1`,
        [orgId, role],
      )
    ).rows.map((r) => r.k);

  it("un negocio nuevo los da a dueño y gerente; no a cajero, mesero ni cocina", async () => {
    expect(await permsOf(a.orgId, "owner")).toEqual(INVENTORY_KEYS);
    expect(await permsOf(a.orgId, "manager")).toEqual(INVENTORY_KEYS);
    for (const role of ["cashier", "waiter", "cook"]) expect(await permsOf(a.orgId, role)).toEqual([]);
  });

  it("no se pueden dar a cajero, mesero ni cocina (forbidden); al gerente sí", async () => {
    for (const key of INVENTORY_KEYS) {
      for (const role of ["cashier", "waiter", "cook"]) {
        const direct = await a.client.from("role_permissions").insert({ org_id: a.orgId, role, permission_key: key });
        expect(direct.error?.code, `${role} ${key}`).toBe("42501");
        await expect(
          pg.query("insert into public.role_permissions (org_id, role, permission_key) values ($1, $2, $3)", [a.orgId, role, key]),
        ).rejects.toMatchObject({ code: "42501", message: "forbidden" });
      }
      await pg.query("delete from public.role_permissions where org_id = $1 and role = 'manager' and permission_key = $2", [a.orgId, key]);
      await pg.query("insert into public.role_permissions (org_id, role, permission_key) values ($1, 'manager', $2)", [a.orgId, key]);
    }
    expect(await permsOf(a.orgId, "manager")).toEqual(INVENTORY_KEYS);
  });

  it("el relleno de la migración da ambos a dueño y gerente existentes, sin duplicar", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const match = sql.match(/-- relleno:inicio\r?\n([\s\S]*?)-- relleno:fin/);
    expect(match, "marcadores del relleno en la migración").not.toBeNull();
    const backfill = match![1];
    const rows = async () =>
      (
        await pg.query<{ org: string; role: string; k: string }>(
          `select org_id as org, role::text as role, permission_key as k from public.role_permissions
            where org_id = any ($1) and permission_key like 'inventory.%' order by 1, 2, 3`,
          [[a.orgId, b.orgId]],
        )
      ).rows;
    const expected = [a.orgId, b.orgId]
      .sort()
      .flatMap((org) => ["manager", "owner"].flatMap((role) => INVENTORY_KEYS.map((k) => ({ org, role, k }))));
    await pg.query("begin");
    try {
      await pg.query("lock table public.orgs in share mode");
      await pg.query("delete from public.role_permissions where org_id = $1 and permission_key like 'inventory.%'", [b.orgId]);
      await pg.query(backfill);
      await pg.query(backfill);
      expect(await rows()).toEqual(expected);
    } finally {
      await pg.query("rollback");
    }
  });
});

describe("lectura por RLS (inventory.view y cuenta con correo)", () => {
  const read = async (client: SupabaseClient, orgId = a.orgId) => {
    const res = await client.from("inventory_items").select("id, org_id").eq("org_id", orgId);
    expect(res.error, res.error?.message).toBeNull();
    return res.data ?? [];
  };

  it("dueño y gerente leen los insumos de su negocio", async () => {
    expect((await read(a.client)).map((r) => r.id).sort()).toEqual([item.a, item.aSal].sort());
    expect((await read(manager.client)).length).toBe(2);
  });

  it("cajero, mesero y otro negocio ven 0 filas", async () => {
    expect(await read(cashier.client)).toEqual([]);
    expect(await read(waiter.client)).toEqual([]);
    expect(await read(b.client)).toEqual([]);
    // Y el dueño de B solo ve lo suyo.
    expect((await read(b.client, b.orgId)).map((r) => r.id)).toEqual([item.b]);
  });

  it("una cuenta interna (PIN) con el permiso forzado no lee costos ni cotiza", async () => {
    const pinCashier = await pinEmployee(a, "cashier");
    await forceGrant(a.orgId, "cashier", "inventory.view");
    await forceGrant(a.orgId, "cashier", "inventory.manage");
    try {
      const has = await pinCashier.rpc("has_permission", { p_org: a.orgId, p_key: "inventory.view" });
      expect(has.data).toBe(true); // el permiso está, pero la cuenta es de empleado
      expect(await read(pinCashier)).toEqual([]);
      const costs = await pinCashier.from("inventory_costs").select("item_id").eq("org_id", a.orgId);
      expect(costs.data).toEqual([]);
      const ins = await pinCashier
        .from("inventory_items")
        .insert({ org_id: a.orgId, name: "Intruso", base_unit: "g", purchase_label: "kg", purchase_factor: 1000 });
      expect(ins.error?.code).toBe("42501");
      const q = await quote(pinCashier);
      expect(q.error?.code).toBe("42501");
      expect(q.error?.message).toBe("forbidden");
    } finally {
      await pg.query("delete from public.role_permissions where org_id = $1 and role = 'cashier' and permission_key like 'inventory.%'", [
        a.orgId,
      ]);
    }
  });

  it("el dueño escribe insumos por la API; el cajero no", async () => {
    const ok = await a.client
      .from("inventory_items")
      .insert({ org_id: a.orgId, name: "Aceite", base_unit: "ml", purchase_label: "botella 1 L", purchase_factor: 1000 })
      .select("id")
      .single<{ id: string }>();
    expect(ok.error, ok.error?.message).toBeNull();
    const bad = await cashier.client
      .from("inventory_items")
      .insert({ org_id: a.orgId, name: "Aceite 2", base_unit: "ml", purchase_label: "botella", purchase_factor: 1000 });
    expect(bad.error?.code).toBe("42501");
    // Sin DELETE: un insumo se desactiva.
    const del = await a.client.from("inventory_items").delete().eq("id", ok.data!.id);
    expect(del.error?.code).toBe("42501");
    // Nadie escribe costos ni historial directo: solo la cotización.
    const cost = await a.client
      .from("inventory_costs")
      .insert({ org_id: a.orgId, branch_id: a.branchId, item_id: ok.data!.id, last_cost_cc: 1 });
    expect(cost.error?.code).toBe("42501");
    await pg.query("delete from public.inventory_items where id = $1", [ok.data!.id]);
  });
});

describe("inventory_quote_price", () => {
  it("registra el costo, devuelve el anterior y la variación; idempotente por request_id", async () => {
    const r1 = await quote(a.client, { cost: 320 });
    expect(r1.error, r1.error?.message).toBeNull();
    expect(r1.data).toEqual({ cost_cc: 320, prev_cost_cc: null, changed_bps: null });

    const request = randomUUID();
    const r2 = await quote(manager.client, { cost: 378, request, source: "purchase", note: "  Central de abasto  " });
    expect(r2.error, r2.error?.message).toBeNull();
    // (378 − 320) × 10000 / 320 = 1812.5 → 1813 (mitades hacia arriba).
    expect(r2.data).toEqual({ cost_cc: 378, prev_cost_cc: 320, changed_bps: 1813 });
    expect(await logCount(a.orgId, item.a)).toBe(2);

    const again = await quote(manager.client, { cost: 378, request, source: "purchase", note: "Central de abasto" });
    expect(again.error).toBeNull();
    expect(again.data).toEqual(r2.data);
    expect(await logCount(a.orgId, item.a)).toBe(2);

    // Mismo request_id con otros datos: conflicto, nada cambia.
    const clash = await quote(manager.client, { cost: 999, request });
    expect(clash.error?.message).toBe("conflict");

    const { rows } = await pg.query(
      `select l.cost_cc::int as cost, l.prev_cost_cc::int as prev, l.source, l.note, l.created_by = $3 as by_manager,
              c.last_cost_cc::int as last
         from public.inventory_price_log l
         join public.inventory_costs c on c.branch_id = l.branch_id and c.item_id = l.item_id
        where l.org_id = $1 and l.request_id = $2`,
      [a.orgId, request, manager.membershipId],
    );
    expect(rows).toEqual([{ cost: 378, prev: 320, source: "purchase", note: "Central de abasto", by_manager: true, last: 378 }]);

    // Baja de precio: variación negativa.
    const down = await quote(a.client, { cost: 300 });
    expect(down.data).toEqual({ cost_cc: 300, prev_cost_cc: 378, changed_bps: -2063 }); // −2063.49 → −2063
  });

  it("variación: mitades hacia arriba (hacia +∞), nula sin anterior", async () => {
    const bps = async (prev: number | null, next: number) =>
      (await pg.query<{ v: string | null }>("select public._inventory_change_bps($1, $2) as v", [prev, next])).rows[0].v;
    expect(await bps(320, 378)).toBe("1813"); // 1812.5
    expect(await bps(320, 318)).toBe("-62"); // −62.5
    expect(await bps(320, 320)).toBe("0");
    expect(await bps(null, 320)).toBeNull();
  });

  it("rechaza costo no positivo, fuente desconocida y nota inválida (invalid)", async () => {
    const before = await logCount(a.orgId, item.aSal);
    for (const args of [
      { cost: 0 },
      { cost: -5 },
      { cost: null },
      { source: "gift" },
      { source: null },
      { note: "x".repeat(201) },
      { note: "línea\nnueva" },
      { request: null },
    ]) {
      const r = await quote(a.client, { item: item.aSal, ...args });
      expect(r.error?.message, JSON.stringify(args)).toBe("invalid");
    }
    // Un costo no entero no llega ni a la función.
    const frac = await quote(a.client, { item: item.aSal, cost: 3.5 });
    expect(frac.error).not.toBeNull();
    expect(await logCount(a.orgId, item.aSal)).toBe(before);
  });

  it("insumo de otro negocio o inexistente: not_found; sucursal ajena: forbidden", async () => {
    expect((await quote(a.client, { item: item.b })).error?.message).toBe("not_found");
    expect((await quote(a.client, { item: randomUUID() })).error?.message).toBe("not_found");
    for (const branch of [b.branchId, randomUUID(), null]) {
      const r = await quote(a.client, { branch });
      expect(r.error?.code, String(branch)).toBe("42501");
      expect(r.error?.message).toBe("forbidden");
    }
    // Dueño de A contra el negocio B.
    expect((await quote(a.client, { org: b.orgId, branch: b.branchId, item: item.b })).error?.code).toBe("42501");
    expect(await logCount(b.orgId, item.b)).toBe(0);
  });

  it("cajero, mesero, anónimo y gerente sin el permiso: forbidden", async () => {
    for (const client of [cashier.client, waiter.client]) {
      const r = await quote(client);
      expect(r.error?.code).toBe("42501");
      expect(r.error?.message).toBe("forbidden");
    }
    const anon = await quote(anonClient());
    expect(anon.error?.code).toBe("42501");
    await pg.query("delete from public.role_permissions where org_id = $1 and role = 'manager' and permission_key = 'inventory.manage'", [
      a.orgId,
    ]);
    try {
      expect((await quote(manager.client)).error?.message).toBe("forbidden");
    } finally {
      await pg.query("insert into public.role_permissions (org_id, role, permission_key) values ($1, 'manager', 'inventory.manage')", [
        a.orgId,
      ]);
    }
  });
});

describe("inventory_price_log es solo-inserción", () => {
  it("ni el servidor puede editarlo ni borrarlo; la cascada del negocio sí", async () => {
    await expect(pg.query("update public.inventory_price_log set cost_cc = 1 where org_id = $1", [a.orgId])).rejects.toMatchObject({
      message: "conflict",
    });
    await expect(pg.query("delete from public.inventory_price_log where org_id = $1", [a.orgId])).rejects.toMatchObject({
      message: "conflict",
    });
    const upd = await a.client.from("inventory_price_log").update({ note: "x" }).eq("org_id", a.orgId);
    expect(upd.error?.code).toBe("42501");

    // Un negocio con historial se puede borrar (cascada de orgs).
    const tmp = await createOrgWithOwner(`Inventario tmp ${randomUUID().slice(0, 8)}`);
    users.push(tmp.userId);
    const tmpItem = await newItem(tmp.orgId, "Jitomate");
    const r = await quote(tmp.client, { org: tmp.orgId, branch: tmp.branchId, item: tmpItem, cost: 250 });
    expect(r.error, r.error?.message).toBeNull();
    await cleanup([tmp.orgId], []);
    expect(await logCount(tmp.orgId, tmpItem)).toBe(0);
  });
});

describe("restricciones (CHECK)", () => {
  const insertItem = (extra: Record<string, unknown>) =>
    pg.query(
      `insert into public.inventory_items (org_id, name, base_unit, purchase_label, purchase_factor, kind, yield_bps)
       values ($1, 'Prueba', $2, 'kg', $3, $4, $5)`,
      [a.orgId, extra.base_unit ?? "g", extra.purchase_factor ?? 1000, extra.kind ?? "raw", "yield_bps" in extra ? extra.yield_bps : null],
    );

  it("yield_bps fuera de 1..100000, unidad, tipo o factor inválidos: rechazados", async () => {
    for (const bad of [{ yield_bps: 0 }, { yield_bps: 100001 }, { yield_bps: -1 }, { base_unit: "kg" }, { kind: "otro" }, { purchase_factor: 0 }]) {
      await expect(insertItem(bad), JSON.stringify(bad)).rejects.toMatchObject({ code: "23514" });
    }
    await pg.query("begin");
    try {
      for (const good of [{ yield_bps: 1 }, { yield_bps: 100000 }, { yield_bps: 8000, kind: "prepared" }, { base_unit: "pza" }]) {
        await insertItem(good);
      }
    } finally {
      await pg.query("rollback");
    }
  });

  it("cantidades y factores de receta: > 0 y porción entre 1000 y 100000", async () => {
    const cat = (
      await pg.query<{ id: string }>("insert into public.categories (org_id, name) values ($1, 'Antojitos') returning id", [a.orgId])
    ).rows[0].id;
    const product = (
      await pg.query<{ id: string }>(
        `insert into public.products (org_id, category_id, tax_id, name)
         select $1, $2, t.id, 'Quesarina' from public.taxes t where t.org_id = $1 and t.name = 'IVA 16 %' returning id`,
        [a.orgId, cat],
      )
    ).rows[0].id;
    const group = (
      await pg.query<{ id: string }>(
        "insert into public.modifier_groups (org_id, name, min_select, max_select) values ($1, 'Guisado', 1, 1) returning id",
        [a.orgId],
      )
    ).rows[0].id;
    const recipe = (qty: number, appliesTo = "all") =>
      pg.query("insert into public.recipe_lines (org_id, product_id, item_id, qty_milli, applies_to) values ($1, $2, $3, $4, $5)", [
        a.orgId,
        product,
        item.a,
        qty,
        appliesTo,
      ]);
    await expect(recipe(0)).rejects.toMatchObject({ code: "23514" });
    await expect(recipe(1000, "delivery")).rejects.toMatchObject({ code: "23514" });
    const portion = (bps: number) =>
      pg.query("insert into public.product_portion (org_id, product_id, group_id, factor_bps) values ($1, $2, $3, $4)", [
        a.orgId,
        product,
        group,
        bps,
      ]);
    await expect(portion(999)).rejects.toMatchObject({ code: "23514" });
    await expect(portion(100001)).rejects.toMatchObject({ code: "23514" });
    // El dueño reemplaza la receta por la API (borrar + insertar).
    const ins = await a.client.from("recipe_lines").insert({ org_id: a.orgId, product_id: product, item_id: item.a, qty_milli: 90000 });
    expect(ins.error, ins.error?.message).toBeNull();
    const del = await a.client.from("recipe_lines").delete().eq("product_id", product);
    expect(del.error, del.error?.message).toBeNull();
    const pp = await a.client.from("product_portion").insert({ org_id: a.orgId, product_id: product, group_id: group, factor_bps: 15000 });
    expect(pp.error, pp.error?.message).toBeNull();
    // Un insumo de otro negocio no entra en la receta (FK compuesta).
    const cross = await a.client.from("recipe_lines").insert({ org_id: a.orgId, product_id: product, item_id: item.b, qty_milli: 1000 });
    expect(cross.error).not.toBeNull();
    // El cajero no escribe recetas.
    const cash = await cashier.client.from("recipe_lines").insert({ org_id: a.orgId, product_id: product, item_id: item.a, qty_milli: 1000 });
    expect(cash.error?.code).toBe("42501");
  });
});
