import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  adminClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";

/**
 * Bloque 3A, Tarea 1 (migración 0014): permisos `order.manage` y `shift.manage` y
 * mesas por sucursal. Sesiones reales (PostgREST + RLS); el administrador solo
 * prepara y verifica.
 */

let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: TestUser;
let cashier: TestUser;
let waiter: TestUser;
let branch2: string;
const orgIds: string[] = [];
const userIds: string[] = [];

async function permsOf(orgId: string, role: string): Promise<string[]> {
  const { data, error } = await adminClient()
    .from("role_permissions")
    .select("permission_key")
    .eq("org_id", orgId)
    .eq("role", role);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => r.permission_key as string).sort();
}

async function addMember(org: OrgWithOwner, role: "manager" | "cashier" | "waiter"): Promise<TestUser> {
  const user = await createUser(role);
  userIds.push(user.userId);
  const { error } = await adminClient()
    .from("memberships")
    .insert({ org_id: org.orgId, user_id: user.userId, role, display_name: `${role} de prueba` });
  if (error) throw new Error(error.message);
  return user;
}

const uniq = (label: string) => `${label} ${randomUUID().slice(0, 6)}`;

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Mesas A ${run}`);
  b = await createOrgWithOwner(`Mesas B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  manager = await addMember(a, "manager");
  cashier = await addMember(a, "cashier");
  waiter = await addMember(a, "waiter");
  const second = await adminClient()
    .from("branches")
    .insert({ org_id: a.orgId, name: "Sucursal 2" })
    .select("id")
    .single<{ id: string }>();
  if (second.error) throw new Error(second.error.message);
  branch2 = second.data.id;
}, 60_000);

afterAll(async () => {
  await cleanup(orgIds, userIds);
}, 60_000);

describe("permisos order.manage y shift.manage", () => {
  it("un negocio nuevo da order.manage a los cuatro puestos y shift.manage a dueño, gerente y cajero", async () => {
    for (const role of ["owner", "manager", "cashier", "waiter"]) {
      expect(await permsOf(a.orgId, role), role).toContain("order.manage");
    }
    for (const role of ["owner", "manager", "cashier"]) {
      expect(await permsOf(a.orgId, role), role).toContain("shift.manage");
    }
    expect(await permsOf(a.orgId, "waiter")).not.toContain("shift.manage");
    // Cajero y mesero no reciben nada más.
    expect(await permsOf(a.orgId, "cashier")).toEqual(["order.manage", "payment.take", "reward.redeem", "shift.manage"]);
    expect(await permsOf(a.orgId, "waiter")).toEqual(["order.manage"]);
    // Y lo ven a través de has_permission con su propia sesión.
    const has = async (u: TestUser, key: string) =>
      (await u.client.rpc("has_permission", { p_org: a.orgId, p_key: key })).data;
    expect(await has(waiter, "order.manage")).toBe(true);
    expect(await has(waiter, "shift.manage")).toBe(false);
    expect(await has(cashier, "shift.manage")).toBe(true);
  });
});

describe("mesas (dining_tables)", () => {
  it("un cajero lee las mesas de su negocio y no puede escribirlas", async () => {
    const name = uniq("Mesa lectura");
    const made = await adminClient()
      .from("dining_tables")
      .insert({ org_id: a.orgId, branch_id: a.branchId, name, sort_order: 1 })
      .select("id")
      .single<{ id: string }>();
    expect(made.error).toBeNull();
    const id = made.data!.id;
    await adminClient().from("dining_tables").insert({ org_id: b.orgId, branch_id: b.branchId, name });

    for (const user of [a, manager, cashier, waiter]) {
      const seen = await user.client.from("dining_tables").select("org_id, name").eq("name", name);
      expect(seen.error).toBeNull();
      expect(seen.data).toEqual([{ org_id: a.orgId, name }]);
    }

    const ins = await cashier.client
      .from("dining_tables")
      .insert({ org_id: a.orgId, branch_id: a.branchId, name: uniq("Cajero") });
    expect(ins.error?.code).toBe("42501");
    await cashier.client.from("dining_tables").update({ name: "Hackeada" }).eq("id", id);
    await waiter.client.from("dining_tables").update({ active: false }).eq("id", id);
    const del = await cashier.client.from("dining_tables").delete().eq("id", id);
    expect(del.error?.code).toBe("42501");
    const after = await adminClient().from("dining_tables").select("name, active").eq("id", id).single();
    expect(after.data).toEqual({ name, active: true });
  });

  it("quien tiene catalog.manage crea y renombra mesas y las desactiva (sin borrar)", async () => {
    for (const user of [a, manager]) {
      const name = uniq("Mesa");
      const made = await user.client
        .from("dining_tables")
        .insert({ org_id: a.orgId, branch_id: a.branchId, name, sort_order: 3 })
        .select("id, name, sort_order, active")
        .single<{ id: string; name: string; sort_order: number; active: boolean }>();
      expect(made.error).toBeNull();
      expect(made.data).toMatchObject({ name, sort_order: 3, active: true });
      const id = made.data!.id;

      const renamed = uniq("Terraza");
      const upd = await user.client.from("dining_tables").update({ name: renamed }).eq("id", id).select("name");
      expect(upd.error).toBeNull();
      expect(upd.data).toEqual([{ name: renamed }]);

      const off = await user.client.from("dining_tables").update({ active: false }).eq("id", id).select("active");
      expect(off.data).toEqual([{ active: false }]);

      // Sin DELETE: ni el dueño puede borrarla; la fila sigue ahí.
      const del = await user.client.from("dining_tables").delete().eq("id", id);
      expect(del.error?.code).toBe("42501");
      const still = await adminClient().from("dining_tables").select("active").eq("id", id).single();
      expect(still.data).toEqual({ active: false });
    }
  });

  it("org_id, branch_id e id nunca se pueden cambiar", async () => {
    const made = await adminClient()
      .from("dining_tables")
      .insert({ org_id: a.orgId, branch_id: a.branchId, name: uniq("Fija") })
      .select("id")
      .single<{ id: string }>();
    const id = made.data!.id;
    for (const patch of [{ org_id: b.orgId }, { branch_id: branch2 }, { id: randomUUID() }]) {
      const r = await a.client.from("dining_tables").update(patch).eq("id", id);
      expect(r.error?.code, JSON.stringify(patch)).toBe("42501");
    }
    const row = await adminClient().from("dining_tables").select("org_id, branch_id").eq("id", id).single();
    expect(row.data).toEqual({ org_id: a.orgId, branch_id: a.branchId });
  });

  it("dos mesas con el mismo nombre en una sucursal se rechazan, en otra sucursal no", async () => {
    const name = uniq("Mesa 1");
    const first = await a.client.from("dining_tables").insert({ org_id: a.orgId, branch_id: a.branchId, name });
    expect(first.error).toBeNull();
    const dup = await a.client.from("dining_tables").insert({ org_id: a.orgId, branch_id: a.branchId, name });
    expect(dup.error?.code).toBe("23505");
    const other = await a.client.from("dining_tables").insert({ org_id: a.orgId, branch_id: branch2, name });
    expect(other.error).toBeNull();
    // Otro negocio tampoco choca.
    const foreign = await b.client.from("dining_tables").insert({ org_id: b.orgId, branch_id: b.branchId, name });
    expect(foreign.error).toBeNull();
  });

  it("una mesa no puede apuntar a una sucursal de otro negocio", async () => {
    // Con la clave de servicio (salta RLS): la clave foránea compuesta es la defensa.
    const viaAdmin = await adminClient()
      .from("dining_tables")
      .insert({ org_id: a.orgId, branch_id: b.branchId, name: uniq("Cruzada") });
    expect(viaAdmin.error?.code).toBe("23503");
    // Con sesión de dueño: la clave foránea la rechaza igual; nunca se crea.
    const viaOwner = await a.client
      .from("dining_tables")
      .insert({ org_id: a.orgId, branch_id: b.branchId, name: uniq("Cruzada") });
    expect(viaOwner.error?.code).toBe("23503");
    const leak = await adminClient()
      .from("dining_tables")
      .select("id")
      .eq("branch_id", b.branchId)
      .like("name", "Cruzada%");
    expect(leak.data).toEqual([]);
  });

  it("un nombre vacío, de solo espacios, con espacios en los bordes o de más de 120 caracteres se rechaza", async () => {
    for (const name of ["", "   ", " Mesa", "Mesa ", "x".repeat(121)]) {
      const r = await a.client.from("dining_tables").insert({ org_id: a.orgId, branch_id: a.branchId, name });
      expect(r.error?.code, JSON.stringify(name)).toBe("23514");
    }
    const ok = await a.client
      .from("dining_tables")
      .insert({ org_id: a.orgId, branch_id: a.branchId, name: "y".repeat(120) });
    expect(ok.error).toBeNull();
  });
});
