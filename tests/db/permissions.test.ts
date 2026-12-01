import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";

/**
 * Permisos editables por negocio (especificación, sección 2): el dueño decide qué
 * puede cada rol; el cambio vale al instante y no sale de su negocio.
 */

const ctx = vi.hoisted(() => ({
  session: null as unknown,
  device: null as { orgId: string; branchId: string } | null,
}));

vi.mock("@/lib/supabase/server", async () => {
  const { adminClient: admin } = await import("./helpers");
  return {
    createServerClient: async () => ctx.session,
    createAdminClient: () => admin(),
  };
});
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => ctx.device }));

import { can, loadPermissionMatrix, setRolePermission } from "@/lib/auth/permissions";
import { unlockStaff } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";

const env = loadLocalEnv();
const admin = adminClient();

let db: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let managerA: TestUser;
let cashierA: TestUser;
let cashierB: TestUser;
const userIds: string[] = [];

async function member(org: OrgWithOwner, role: string): Promise<TestUser> {
  const u = await createUser(role);
  userIds.push(u.userId);
  await db.query(
    "insert into public.memberships (org_id, user_id, role, display_name) values ($1, $2, $3, $4)",
    [org.orgId, u.userId, role, `${role} ${u.userId.slice(0, 6)}`],
  );
  return u;
}

function at(session: SupabaseClient | null, org: OrgWithOwner | null = null): void {
  ctx.session = session ?? anonClient();
  ctx.device = org ? { orgId: org.orgId, branchId: org.branchId } : null;
}

async function rolePermissions(orgId: string): Promise<string[]> {
  const { rows } = await db.query<{ k: string }>(
    `select role::text || ':' || permission_key as k
       from public.role_permissions where org_id = $1 order by 1`,
    [orgId],
  );
  return rows.map((r) => r.k);
}

const hasPermission = async (client: SupabaseClient, orgId: string, key: string) =>
  (await client.rpc("has_permission", { p_org: orgId, p_key: key })).data as boolean;

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Permisos A ${run}`);
  b = await createOrgWithOwner(`Permisos B ${run}`);
  managerA = await member(a, "manager");
  cashierA = await member(a, "cashier");
  cashierB = await member(b, "cashier");
}, 60_000);

afterAll(async () => {
  try {
    const orgIds = [a, b].filter(Boolean).map((o) => o.orgId);
    const { rows } = await db.query<{ id: string }>(
      "select id from auth.users where raw_app_meta_data ->> 'org_id' = any($1)",
      [orgIds],
    );
    await cleanup(orgIds, [
      ...[a, b].filter(Boolean).map((o) => o.userId),
      ...userIds,
      ...rows.map((r) => r.id),
    ]);
  } finally {
    await db?.end();
  }
}, 60_000);

describe("edición de permisos por rol", () => {
  it("el dueño da y quita un permiso a un rol y has_permission lo refleja al instante", async () => {
    expect(await hasPermission(cashierA.client, a.orgId, "discount.apply")).toBe(false);
    expect(
      await setRolePermission(a.client, admin, {
        orgId: a.orgId,
        role: "cashier",
        permissionKey: "discount.apply",
        enabled: true,
      }),
    ).toEqual({ ok: true });
    expect(await hasPermission(cashierA.client, a.orgId, "discount.apply")).toBe(true);
    // Repetirlo no falla ni duplica.
    expect(
      await setRolePermission(a.client, admin, {
        orgId: a.orgId,
        role: "cashier",
        permissionKey: "discount.apply",
        enabled: true,
      }),
    ).toEqual({ ok: true });
    expect((await rolePermissions(a.orgId)).filter((k) => k === "cashier:discount.apply")).toHaveLength(1);

    expect(
      await setRolePermission(a.client, admin, {
        orgId: a.orgId,
        role: "cashier",
        permissionKey: "discount.apply",
        enabled: false,
      }),
    ).toEqual({ ok: true });
    expect(await hasPermission(cashierA.client, a.orgId, "discount.apply")).toBe(false);
    expect(
      await setRolePermission(a.client, admin, {
        orgId: a.orgId,
        role: "cashier",
        permissionKey: "discount.apply",
        enabled: false,
      }),
    ).toEqual({ ok: true });

    // Queda en la bitácora quién cambió qué.
    const { rows } = await db.query<{ event: string; actor_membership_id: string; detail: string }>(
      `select event, actor_membership_id, detail from public.access_log
        where org_id = $1 and event like 'permission_%' order by created_at, id`,
      [a.orgId],
    );
    expect(rows).toEqual([
      { event: "permission_granted", actor_membership_id: a.membershipId, detail: "cashier:discount.apply" },
      { event: "permission_revoked", actor_membership_id: a.membershipId, detail: "cashier:discount.apply" },
    ]);
  });

  it("también editando la tabla por la API: insertar y borrar (no hay UPDATE)", async () => {
    const row = { org_id: a.orgId, role: "waiter", permission_key: "sale.cancel" };
    expect((await a.client.from("role_permissions").insert(row)).error).toBeNull();
    const waiter = await member(a, "waiter");
    expect(await hasPermission(waiter.client, a.orgId, "sale.cancel")).toBe(true);
    const moved = await a.client
      .from("role_permissions")
      .update({ permission_key: "sale.refund" })
      .eq("org_id", a.orgId)
      .eq("role", "waiter");
    expect(moved.error?.code).toBe("42501");
    const removed = await a.client
      .from("role_permissions")
      .delete()
      .eq("org_id", a.orgId)
      .eq("role", "waiter")
      .eq("permission_key", "sale.cancel");
    expect(removed.error).toBeNull();
    expect(await hasPermission(waiter.client, a.orgId, "sale.cancel")).toBe(false);
  });

  it("un cajero no puede editarlos: ni con la función del servidor ni por la API", async () => {
    const before = await rolePermissions(a.orgId);
    expect(
      await setRolePermission(cashierA.client, admin, {
        orgId: a.orgId,
        role: "cashier",
        permissionKey: "sale.cancel",
        enabled: true,
      }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(
      await setRolePermission(cashierA.client, admin, {
        orgId: a.orgId,
        role: "manager",
        permissionKey: "sale.cancel",
        enabled: false,
      }),
    ).toEqual({ ok: false, error: "forbidden" });
    const direct = await cashierA.client
      .from("role_permissions")
      .insert({ org_id: a.orgId, role: "cashier", permission_key: "sale.cancel" });
    expect(direct.error?.code).toBe("42501");
    await cashierA.client.from("role_permissions").delete().eq("org_id", a.orgId).eq("role", "manager");
    expect(await rolePermissions(a.orgId)).toEqual(before);
    expect(await hasPermission(cashierA.client, a.orgId, "sale.cancel")).toBe(false);
  });

  it("un cajero con sesión de PIN tampoco", async () => {
    const created = await createStaff(a.client, admin, {
      orgId: a.orgId,
      role: "cashier",
      displayName: "Cajero PIN",
      pin: "43210",
    });
    if (!created.ok) throw new Error(created.error);
    const session = anonClient();
    const res = await unlockStaff(admin, session, { orgId: a.orgId }, created.membershipId, "43210");
    if (!res.ok) throw new Error(res.reason);
    const before = await rolePermissions(a.orgId);
    expect(
      await setRolePermission(session, admin, {
        orgId: a.orgId,
        role: "cashier",
        permissionKey: "sale.cancel",
        enabled: true,
      }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(await rolePermissions(a.orgId)).toEqual(before);
  });

  it("el gerente (sin settings.manage de fábrica) no puede; si el dueño se lo da, sí", async () => {
    const attempt = () =>
      setRolePermission(managerA.client, admin, {
        orgId: a.orgId,
        role: "waiter",
        permissionKey: "discount.apply",
        enabled: true,
      });
    expect(await attempt()).toEqual({ ok: false, error: "forbidden" });
    expect(
      await setRolePermission(a.client, admin, {
        orgId: a.orgId,
        role: "manager",
        permissionKey: "settings.manage",
        enabled: true,
      }),
    ).toEqual({ ok: true });
    expect(await attempt()).toEqual({ ok: true });
    // Ni así toca los permisos del rol dueño.
    expect(
      await setRolePermission(managerA.client, admin, {
        orgId: a.orgId,
        role: "owner" as "manager",
        permissionKey: "settings.manage",
        enabled: false,
      }),
    ).toEqual({ ok: false, error: "owner_locked" });
    await setRolePermission(a.client, admin, {
      orgId: a.orgId,
      role: "manager",
      permissionKey: "settings.manage",
      enabled: false,
    });
    await setRolePermission(a.client, admin, {
      orgId: a.orgId,
      role: "waiter",
      permissionKey: "discount.apply",
      enabled: false,
    });
    expect(await attempt()).toEqual({ ok: false, error: "forbidden" });
  });

  it("los permisos del rol dueño no se editan, ni por el propio dueño", async () => {
    const before = await rolePermissions(a.orgId);
    expect(
      await setRolePermission(a.client, admin, {
        orgId: a.orgId,
        role: "owner" as "manager",
        permissionKey: "settings.manage",
        enabled: false,
      }),
    ).toEqual({ ok: false, error: "owner_locked" });
    await a.client.from("role_permissions").delete().eq("org_id", a.orgId).eq("role", "owner");
    expect(await rolePermissions(a.orgId)).toEqual(before);
    expect(await hasPermission(a.client, a.orgId, "settings.manage")).toBe(true);
  });

  it("el cambio en un negocio no afecta al otro, y el dueño de uno no edita el otro", async () => {
    const beforeB = await rolePermissions(b.orgId);
    expect(
      await setRolePermission(a.client, admin, {
        orgId: a.orgId,
        role: "cashier",
        permissionKey: "sale.refund",
        enabled: true,
      }),
    ).toEqual({ ok: true });
    expect(
      await setRolePermission(a.client, admin, {
        orgId: a.orgId,
        role: "manager",
        permissionKey: "sale.cancel",
        enabled: false,
      }),
    ).toEqual({ ok: true });
    expect(await hasPermission(cashierA.client, a.orgId, "sale.refund")).toBe(true);
    expect(await hasPermission(managerA.client, a.orgId, "sale.cancel")).toBe(false);
    // En B nada cambió: su cajero sigue sin el permiso y su tabla es idéntica.
    expect(await hasPermission(cashierB.client, b.orgId, "sale.refund")).toBe(false);
    expect(await rolePermissions(b.orgId)).toEqual(beforeB);

    // El dueño de A intenta editar B.
    for (const enabled of [true, false]) {
      expect(
        await setRolePermission(a.client, admin, {
          orgId: b.orgId,
          role: enabled ? "cashier" : "manager",
          permissionKey: "sale.cancel",
          enabled,
        }),
      ).toEqual({ ok: false, error: "forbidden" });
    }
    expect(await rolePermissions(b.orgId)).toEqual(beforeB);

    await setRolePermission(a.client, admin, {
      orgId: a.orgId,
      role: "cashier",
      permissionKey: "sale.refund",
      enabled: false,
    });
    await setRolePermission(a.client, admin, {
      orgId: a.orgId,
      role: "manager",
      permissionKey: "sale.cancel",
      enabled: true,
    });
  });

  it("rechaza roles, permisos o negocios que no existen, y a quien no tiene sesión", async () => {
    const before = await rolePermissions(a.orgId);
    const base = { orgId: a.orgId, role: "cashier" as const, permissionKey: "sale.cancel", enabled: true };
    for (const bad of [
      { ...base, role: "admin" as "cashier" },
      { ...base, permissionKey: "no.existe" },
      { ...base, permissionKey: "" },
      { ...base, orgId: "x" },
      { ...base, enabled: "sí" as unknown as boolean },
    ]) {
      expect(await setRolePermission(a.client, admin, bad), JSON.stringify(bad)).toEqual({
        ok: false,
        error: "invalid",
      });
    }
    expect(await setRolePermission(anonClient(), admin, base)).toEqual({
      ok: false,
      error: "unauthenticated",
    });
    expect(await rolePermissions(a.orgId)).toEqual(before);
  });

  it("la matriz que pinta la pantalla es la de ese negocio y solo para quien tiene settings.manage", async () => {
    const matrix = await loadPermissionMatrix(a.client, a.orgId);
    if (!matrix) throw new Error("sin matriz");
    expect(matrix.permissions).toEqual([
      "catalog.manage",
      "clock.correct",
      "clock.export",
      "clock.view",
      "customer.manage",
      "discount.apply",
      "inventory.manage",
      "inventory.view",
      "kitchen.manage",
      "loyalty.adjust",
      "order.manage",
      "payment.take",
      "promotion.remove",
      "reports.view",
      "reward.redeem",
      "sale.cancel",
      "sale.refund",
      "schedule.manage",
      "settings.manage",
      "shift.manage",
      "staff.manage",
    ]);
    expect(matrix.granted.owner.sort()).toEqual(matrix.permissions);
    expect(matrix.granted.manager).not.toContain("settings.manage");
    expect(matrix.granted.manager).toContain("staff.manage");
    expect(matrix.granted.cashier).toEqual(["order.manage", "payment.take", "reward.redeem", "shift.manage"]);
    expect(matrix.granted.waiter).toEqual(["order.manage"]);
    expect(await loadPermissionMatrix(cashierA.client, a.orgId)).toBeNull();
    expect(await loadPermissionMatrix(a.client, b.orgId)).toBeNull();
    expect(await loadPermissionMatrix(anonClient(), a.orgId)).toBeNull();
  });
});

describe("can(permiso) para la sesión actual", () => {
  it("responde por el rol de la sesión en su negocio", async () => {
    at(a.client);
    expect(await can("settings.manage")).toBe(true);
    expect(await can("sale.cancel")).toBe(true);
    at(managerA.client);
    expect(await can("settings.manage")).toBe(false);
    expect(await can("staff.manage")).toBe(true);
    at(cashierA.client);
    expect(await can("sale.cancel")).toBe(false);
    expect(await can("no.existe")).toBe(false);
    expect(await can("")).toBe(false);
  });

  it("sin sesión: false", async () => {
    at(null);
    expect(await can("sale.cancel")).toBe(false);
    at(null, a);
    expect(await can("sale.cancel")).toBe(false);
  });

  it("empleado con PIN: el negocio es el de la caja vinculada; sin caja o en la de otro negocio, false", async () => {
    await setRolePermission(a.client, admin, {
      orgId: a.orgId,
      role: "waiter",
      permissionKey: "discount.apply",
      enabled: true,
    });
    const created = await createStaff(a.client, admin, {
      orgId: a.orgId,
      role: "waiter",
      displayName: "Mesero PIN",
      pin: "43220",
    });
    if (!created.ok) throw new Error(created.error);
    const session = anonClient();
    const res = await unlockStaff(admin, session, { orgId: a.orgId }, created.membershipId, "43220");
    if (!res.ok) throw new Error(res.reason);

    at(session, a);
    expect(await can("discount.apply")).toBe(true);
    expect(await can("sale.cancel")).toBe(false);
    at(session, null);
    expect(await can("discount.apply")).toBe(false);
    at(session, b);
    expect(await can("discount.apply")).toBe(false);
    // Tampoco eligiendo el negocio a mano.
    at(session, b);
    expect(await can("discount.apply", a.orgId)).toBe(false);

    // Quitar el permiso al rol vale para la sesión ya abierta.
    await setRolePermission(a.client, admin, {
      orgId: a.orgId,
      role: "waiter",
      permissionKey: "discount.apply",
      enabled: false,
    });
    at(session, a);
    expect(await can("discount.apply")).toBe(false);
  });

  it("con varios negocios hay que elegir uno propio: no se adivina ni se acepta uno ajeno", async () => {
    const dual = await createUser("dual");
    userIds.push(dual.userId);
    await db.query(
      `insert into public.memberships (org_id, user_id, role, display_name)
       values ($1, $3, 'owner', 'Dueña en A'), ($2, $3, 'waiter', 'Mesera en B')`,
      [a.orgId, b.orgId, dual.userId],
    );
    at(dual.client);
    expect(await can("settings.manage")).toBe(false);
    expect(await can("settings.manage", a.orgId)).toBe(true);
    expect(await can("settings.manage", b.orgId)).toBe(false);
    // En una caja vinculada, el negocio es el de la caja.
    at(dual.client, a);
    expect(await can("settings.manage")).toBe(true);
    at(dual.client, b);
    expect(await can("settings.manage")).toBe(false);
    // Un negocio donde no es miembro, o un id cualquiera: false.
    at(cashierA.client);
    expect(await can("sale.cancel", b.orgId)).toBe(false);
    at(a.client);
    expect(await can("settings.manage", b.orgId)).toBe(false);
    expect(await can("settings.manage", "x")).toBe(false);
    expect(await can("settings.manage", randomUUID())).toBe(false);
  });

  it("un miembro desactivado no puede nada", async () => {
    const off = await member(a, "manager");
    at(off.client);
    expect(await can("staff.manage")).toBe(true);
    await db.query("update public.memberships set active = false where user_id = $1", [off.userId]);
    expect(await can("staff.manage")).toBe(false);
    expect(await can("staff.manage", a.orgId)).toBe(false);
  });
});
