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
import { attemptPin, listPinStaff, openStaffSession } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";

/**
 * Pantalla de cocina, Tarea 1 (0041 y 0042): rol `cook` (empleado con PIN), permiso
 * `kitchen.manage` (cocina, gerente y dueño) y modalidad de cocina por negocio
 * (`kitchen_settings.mode`: `printer` por omisión o `screen`). La modalidad la leen todos
 * los miembros activos del negocio; solo la cambian dueño o gerente activo con correo, y
 * solo por `set_kitchen_mode`.
 */

const env = loadLocalEnv();
const COOK_MIGRATION = path.resolve(__dirname, "../../supabase/migrations/0042_kitchen_cook_role.sql");

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let waiter: OrgMember;
let cook: OrgMember;
const users: string[] = [];

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Cocina A ${run}`);
  b = await createOrgWithOwner(`Cocina B ${run}`);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  cook = await createOrgMember(a.orgId, "cook");
  users.push(a.userId, b.userId, manager.userId, cashier.userId, waiter.userId, cook.userId);
}, 60_000);

afterAll(async () => {
  try {
    await cleanup([a, b].filter(Boolean).map((o) => o.orgId), users);
  } finally {
    await pg?.end();
  }
}, 60_000);

const permsOf = async (orgId: string, role: string) =>
  (
    await pg.query<{ k: string }>(
      "select permission_key as k from public.role_permissions where org_id = $1 and role::text = $2 order by 1",
      [orgId, role],
    )
  ).rows.map((r) => r.k);

const setMode = (client: SupabaseClient, mode: unknown, org = a.orgId) =>
  client.rpc("set_kitchen_mode", { p_org: org, p_mode: mode });

const modeRow = async (orgId: string) =>
  (await pg.query<{ mode: string }>("select mode from public.kitchen_settings where org_id = $1", [orgId])).rows;

describe("rol cook y permiso kitchen.manage", () => {
  it("member_role incluye cook", async () => {
    const { rows } = await pg.query<{ l: string }>(
      "select enumlabel as l from pg_enum where enumtypid = 'public.member_role'::regtype order by enumsortorder",
    );
    expect(rows.map((r) => r.l)).toEqual(["owner", "manager", "cashier", "waiter", "cook"]);
  });

  it("un negocio nuevo da kitchen.manage a cocina, gerente y dueño, y no a cajero ni mesero", async () => {
    expect(await permsOf(a.orgId, "cook")).toEqual(["kitchen.manage"]);
    expect(await permsOf(a.orgId, "owner")).toContain("kitchen.manage");
    expect(await permsOf(a.orgId, "manager")).toContain("kitchen.manage");
    expect(await permsOf(a.orgId, "cashier")).toEqual(["order.manage", "payment.take", "reward.redeem", "shift.manage"]);
    expect(await permsOf(a.orgId, "waiter")).toEqual(["order.manage"]);
  });

  it("has_permission por sesión: el cocinero tiene kitchen.manage y nada de ventas; el cajero no la tiene", async () => {
    const has = async (client: SupabaseClient, key: string, org = a.orgId) => {
      const r = await client.rpc("has_permission", { p_org: org, p_key: key });
      expect(r.error).toBeNull();
      return r.data as boolean;
    };
    expect(await has(cook.client, "kitchen.manage")).toBe(true);
    for (const key of ["order.manage", "payment.take", "shift.manage", "catalog.manage", "staff.manage"]) {
      expect(await has(cook.client, key), key).toBe(false);
    }
    expect(await has(cashier.client, "kitchen.manage")).toBe(false);
    expect(await has(waiter.client, "kitchen.manage")).toBe(false);
    expect(await has(manager.client, "kitchen.manage")).toBe(true);
    expect(await has(a.client, "kitchen.manage")).toBe(true);
    // Otro negocio: nada.
    expect(await has(cook.client, "kitchen.manage", b.orgId)).toBe(false);
  });

  it("el cocinero no abre turnos ni cuentas (sin order.manage ni shift.manage)", async () => {
    const shift = await cook.client.rpc("open_shift", {
      p_org: a.orgId,
      p_branch: a.branchId,
      p_opening_cash_cents: 0,
    });
    expect(shift.error?.message).toBe("forbidden");
    const order = await cook.client.rpc("open_order", {
      p_org: a.orgId,
      p_branch: a.branchId,
      p_kind: "takeout",
      p_table: null,
      p_customer_name: null,
    });
    expect(order.error?.message).toBe("forbidden");
  });

  it("el relleno de cocina no duplica y solo da kitchen.manage a cocina", async () => {
    const sql = readFileSync(COOK_MIGRATION, "utf8");
    const match = sql.match(/-- relleno:inicio\r?\n([\s\S]*?)-- relleno:fin/);
    expect(match, "marcadores del relleno en la migración").not.toBeNull();
    const backfill = match![1];
    const rows = async () =>
      (
        await pg.query<{ org: string; role: string }>(
          `select org_id as org, role::text as role from public.role_permissions
            where org_id = any ($1) and permission_key = 'kitchen.manage' order by 1, 2`,
          [[a.orgId, b.orgId]],
        )
      ).rows;
    const expected = [a.orgId, b.orgId]
      .sort()
      .flatMap((org) => ["cook", "manager", "owner"].map((role) => ({ org, role })));
    await pg.query("begin");
    try {
      await pg.query("lock table public.orgs in share mode");
      await pg.query(
        "delete from public.role_permissions where org_id = $1 and role = 'cook' and permission_key = 'kitchen.manage'",
        [b.orgId],
      );
      await pg.query(backfill);
      await pg.query(backfill);
      expect(await rows()).toEqual(expected);
    } finally {
      await pg.query("rollback");
    }
  });

  it("el cocinero es empleado con PIN: entra, aparece en la lista y al ascenderlo pierde el PIN", async () => {
    const admin = adminClient();
    // El alta de la app aún no ofrece `cook` (Tarea 3): se crea como mesero y se cambia el puesto.
    const created = await createStaff(a.client, admin, {
      orgId: a.orgId,
      role: "waiter",
      displayName: "Cocinera PIN",
      pin: "74110",
    });
    if (!created.ok) throw new Error(created.error);
    const { data: m } = await admin.from("memberships").select("user_id").eq("id", created.membershipId).single();
    users.push(m!.user_id as string);
    const toCook = await admin.from("memberships").update({ role: "cook" }).eq("id", created.membershipId);
    expect(toCook.error).toBeNull();

    // Mesero → cocina no cruza la frontera de los puestos con PIN: el PIN se conserva.
    expect(await attemptPin(admin, { orgId: a.orgId, membershipId: created.membershipId, pin: "74110" })).toEqual({
      status: "ok",
      userId: m!.user_id,
    });
    expect((await listPinStaff(admin, a.orgId)).map((s) => s.id)).toContain(created.membershipId);

    // Con sesión de PIN tiene kitchen.manage y no puede cambiar la modalidad.
    const session = anonClient();
    await openStaffSession(admin, session, m!.user_id as string);
    expect((await session.rpc("has_permission", { p_org: a.orgId, p_key: "kitchen.manage" })).data).toBe(true);
    expect((await setMode(session, "screen")).error?.message).toBe("forbidden");

    // El PIN de entrada es único por negocio también entre cocina y caja.
    const dup = await createStaff(a.client, admin, {
      orgId: a.orgId,
      role: "cashier",
      displayName: "Cajero mismo PIN",
      pin: "74110",
    });
    expect(dup).toEqual({ ok: false, error: "pin_taken" });

    // Cocina → gerente cruza la frontera: el PIN se borra y ya no entra con PIN.
    await admin.from("memberships").update({ role: "manager" }).eq("id", created.membershipId);
    const after = await admin.from("memberships").select("pin_hash").eq("id", created.membershipId).single();
    expect(after.data?.pin_hash).toBeNull();
    expect((await listPinStaff(admin, a.orgId)).map((s) => s.id)).not.toContain(created.membershipId);
    // Y la sesión de PIN abierta muere al cambiar de puesto.
    const { rows } = await pg.query<{ n: number }>(
      "select count(*)::int as n from auth.sessions where user_id = $1",
      [m!.user_id],
    );
    expect(rows[0].n).toBe(0);
  });
});

describe("modalidad de cocina", () => {
  it("sin fila no hay modalidad guardada; el valor por omisión de la tabla es printer", async () => {
    expect(await modeRow(a.orgId)).toEqual([]);
    const read = await cashier.client.from("kitchen_settings").select("org_id, mode").eq("org_id", a.orgId);
    expect(read.error).toBeNull();
    expect(read.data).toEqual([]);
    await pg.query("begin");
    try {
      await pg.query("insert into public.kitchen_settings (org_id) values ($1)", [b.orgId]);
      expect(await modeRow(b.orgId)).toEqual([{ mode: "printer" }]);
    } finally {
      await pg.query("rollback");
    }
  });

  it("el dueño cambia a screen; cajero, mesero y cocina leen lo mismo", async () => {
    const r = await setMode(a.client, "screen");
    expect(r.error).toBeNull();
    expect(r.data).toBe("screen");
    for (const client of [a.client, cashier.client, waiter.client, cook.client, manager.client]) {
      const read = await client.from("kitchen_settings").select("org_id, mode").eq("org_id", a.orgId);
      expect(read.error).toBeNull();
      expect(read.data).toEqual([{ org_id: a.orgId, mode: "screen" }]);
    }
  });

  it("el gerente vuelve a printer; repetir el mismo valor no falla", async () => {
    expect((await setMode(manager.client, "printer")).data).toBe("printer");
    expect((await setMode(manager.client, "printer")).data).toBe("printer");
    expect(await modeRow(a.orgId)).toEqual([{ mode: "printer" }]);
  });

  it("cajero, mesero y cocina no cambian la modalidad (ni por la función ni directo a la tabla)", async () => {
    const before = await modeRow(a.orgId);
    for (const m of [cashier, waiter, cook]) {
      const r = await setMode(m.client, "screen");
      expect(r.error?.code).toBe("42501");
      expect(r.error?.message).toBe("forbidden");
      const upd = await m.client.from("kitchen_settings").update({ mode: "screen" }).eq("org_id", a.orgId);
      expect(upd.error?.code).toBe("42501");
      const ins = await m.client.from("kitchen_settings").upsert({ org_id: a.orgId, mode: "screen" });
      expect(ins.error?.code).toBe("42501");
      const del = await m.client.from("kitchen_settings").delete().eq("org_id", a.orgId);
      expect(del.error?.code).toBe("42501");
    }
    expect(await modeRow(a.orgId)).toEqual(before);
  });

  it("otro negocio no lee ni cambia la modalidad", async () => {
    await setMode(a.client, "screen");
    const read = await b.client.from("kitchen_settings").select("org_id, mode").eq("org_id", a.orgId);
    expect(read.data).toEqual([]);
    const r = await setMode(b.client, "printer", a.orgId);
    expect(r.error?.message).toBe("forbidden");
    const upd = await b.client.from("kitchen_settings").update({ mode: "printer" }).eq("org_id", a.orgId);
    expect(upd.error?.code).toBe("42501");
    expect(await modeRow(a.orgId)).toEqual([{ mode: "screen" }]);
    // Lo suyo sí: B guarda su propia modalidad sin tocar la de A.
    expect((await setMode(b.client, "printer", b.orgId)).data).toBe("printer");
    expect(await modeRow(a.orgId)).toEqual([{ mode: "screen" }]);
    expect(await modeRow(b.orgId)).toEqual([{ mode: "printer" }]);
  });

  it("una cuenta interna de empleado (PIN) con rol de gerente no cambia la modalidad", async () => {
    const admin = adminClient();
    const created = await createStaff(a.client, admin, {
      orgId: a.orgId,
      role: "cashier",
      displayName: "PIN gerente cocina",
      pin: "74120",
    });
    if (!created.ok) throw new Error(created.error);
    const { data: m } = await admin.from("memberships").select("user_id").eq("id", created.membershipId).single();
    users.push(m!.user_id as string);
    const session = anonClient();
    await openStaffSession(admin, session, m!.user_id as string);
    // El puesto cambia con la sesión ya abierta (cajero → gerente revoca sus sesiones);
    // se abre otra para probar la base y no la revocación.
    await admin.from("memberships").update({ role: "manager" }).eq("id", created.membershipId);
    const fresh = anonClient();
    await openStaffSession(admin, fresh, m!.user_id as string);
    const before = await modeRow(a.orgId);
    const r = await setMode(fresh, before[0]?.mode === "screen" ? "printer" : "screen");
    expect(r.error?.message).toBe("forbidden");
    expect(await modeRow(a.orgId)).toEqual(before);
  });

  it("un gerente desactivado no cambia la modalidad", async () => {
    const admin = adminClient();
    await admin.from("memberships").update({ active: false }).eq("id", manager.membershipId);
    try {
      expect((await setMode(manager.client, "printer")).error?.message).toBe("forbidden");
    } finally {
      await admin.from("memberships").update({ active: true }).eq("id", manager.membershipId);
    }
  });

  it("sin sesión no lee ni cambia", async () => {
    const anon = anonClient();
    const r = await setMode(anon, "printer");
    expect(r.error?.code).toBe("42501");
    const read = await anon.from("kitchen_settings").select("org_id");
    expect(read.error?.code).toBe("42501");
  });

  it("modos inválidos: invalid, sin cambiar nada; la tabla tiene su propio check", async () => {
    const before = await modeRow(a.orgId);
    for (const bad of ["tablet", "", "SCREEN", " screen", null]) {
      const r = await setMode(a.client, bad);
      expect(r.error?.message, JSON.stringify(bad)).toBe("invalid");
    }
    expect(await modeRow(a.orgId)).toEqual(before);
    const admin = adminClient();
    const ins = await admin.from("kitchen_settings").upsert({ org_id: b.orgId, mode: "tablet" });
    expect(ins.error?.code).toBe("23514");
  });

  it("la fila no cambia de negocio (ni con el servidor)", async () => {
    const upd = await adminClient().from("kitchen_settings").update({ org_id: b.orgId }).eq("org_id", a.orgId);
    expect(upd.error).not.toBeNull();
    expect(await modeRow(a.orgId)).toHaveLength(1);
  });
});
