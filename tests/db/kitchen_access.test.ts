import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { adminClient, anonClient, cleanup, createOrgWithOwner, type OrgWithOwner } from "./helpers";
import { listPinStaff, staffHome, unlockStaff } from "@/lib/auth/pin-access";
import { kitchenAccessFor, staffRoleFor } from "@/lib/auth/route-facts";
import { createStaff, resetStaffPin } from "@/lib/auth/staff";

/**
 * Pantalla de cocina, Tarea 3: el puesto `cook` en la aplicación. Se da de alta con PIN como
 * cajero y mesero, entra con PIN, su pantalla de inicio es /cocina, y los datos que el proxy
 * usa para decidir rutas (puesto de la cuenta con PIN y permiso de cocina) salen de la base
 * con la sesión de quien entra.
 */

const admin = adminClient();
let a: OrgWithOwner;
let b: OrgWithOwner;
const staffUsers: string[] = [];

let pinSeq = 41000;
const freshPin = () => String(pinSeq++);

async function employee(org: OrgWithOwner, role: "cashier" | "waiter" | "cook", pin = freshPin()) {
  const res = await createStaff(org.client, admin, { orgId: org.orgId, role, displayName: `Cocina ${pin}`, pin });
  if (!res.ok) throw new Error(`alta: ${res.error}`);
  const { data } = await admin
    .from("memberships")
    .select("user_id")
    .eq("id", res.membershipId)
    .single<{ user_id: string }>();
  if (data) staffUsers.push(data.user_id);
  return { id: res.membershipId, pin, userId: data?.user_id ?? "" };
}

async function session(org: OrgWithOwner, id: string, pin: string): Promise<SupabaseClient> {
  const s = anonClient();
  const res = await unlockStaff(admin, s, { orgId: org.orgId }, id, pin);
  if (!res.ok) throw new Error(`PIN: ${res.reason}`);
  return s;
}

const device = (org: OrgWithOwner) => ({ orgId: org.orgId, branchId: org.branchId, deviceId: randomUUID() });

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Cocina acceso A ${run}`);
  b = await createOrgWithOwner(`Cocina acceso B ${run}`);
}, 60_000);

afterAll(async () => {
  await cleanup([a?.orgId, b?.orgId].filter(Boolean) as string[], [a?.userId, b?.userId, ...staffUsers].filter(Boolean) as string[]);
}, 60_000);

describe("alta del puesto de cocina", () => {
  it("el dueño da de alta a un cocinero con PIN; entra con PIN y aparece en la pantalla de entrada", async () => {
    const cook = await employee(a, "cook");
    const { data } = await admin.from("memberships").select("role, pin_hash").eq("id", cook.id).single();
    expect(data?.role).toBe("cook");
    expect(data?.pin_hash).toBeTruthy();
    expect((await listPinStaff(admin, a.orgId)).map((s) => s.id)).toContain(cook.id);
    const s = await session(a, cook.id, cook.pin);
    expect((await s.auth.getUser()).data.user?.id).toBe(cook.userId);
  });

  it("al cocinero se le puede restablecer el PIN como a cajero y mesero", async () => {
    const cook = await employee(a, "cook");
    const next = freshPin();
    expect(await resetStaffPin(a.client, admin, { orgId: a.orgId, membershipId: cook.id, pin: next })).toEqual({ ok: true });
    await session(a, cook.id, next);
  });
});

describe("a dónde va cada quien tras entrar con PIN", () => {
  it("cocina a /cocina; cajero y mesero a la caja; algo ajeno o mal formado, a la caja", async () => {
    const cook = await employee(a, "cook");
    const cashier = await employee(a, "cashier");
    const waiter = await employee(a, "waiter");
    expect(await staffHome(admin, a.orgId, cook.id)).toBe("/cocina");
    expect(await staffHome(admin, a.orgId, cashier.id)).toBe("/caja");
    expect(await staffHome(admin, a.orgId, waiter.id)).toBe("/caja");
    // La membresía debe ser de ese negocio.
    expect(await staffHome(admin, b.orgId, cook.id)).toBe("/caja");
    expect(await staffHome(admin, a.orgId, "no-es-uuid")).toBe("/caja");
  });
});

describe("datos del proxy: puesto y permiso de cocina, leídos con la sesión", () => {
  it("staffRoleFor: el puesto de la cuenta con PIN en su negocio; null en otro negocio o si se desactiva", async () => {
    const cook = await employee(a, "cook");
    const s = await session(a, cook.id, cook.pin);
    expect(await staffRoleFor(s, cook.userId, a.orgId)).toBe("cook");
    expect(await staffRoleFor(s, cook.userId, b.orgId)).toBeNull();
    expect(await staffRoleFor(s, cook.userId, "no-es-uuid")).toBeNull();
    const cashier = await employee(a, "cashier");
    const cs = await session(a, cashier.id, cashier.pin);
    expect(await staffRoleFor(cs, cashier.userId, a.orgId)).toBe("cashier");
    // Lectura con RLS: un compañero del negocio ve los puestos (el proxy siempre pasa el id de
    // la propia sesión); sin sesión no se ve nada.
    expect(await staffRoleFor(cs, cook.userId, a.orgId)).toBe("cook");
    expect(await staffRoleFor(anonClient(), cook.userId, a.orgId)).toBeNull();
    await admin.from("memberships").update({ active: false }).eq("id", cook.id);
    expect(await staffRoleFor(cs, cook.userId, a.orgId)).toBeNull();
  });

  it("kitchenAccessFor: cocina y dueño sí; cajero y mesero no; sin sesión no", async () => {
    const cook = await employee(a, "cook");
    const cashier = await employee(a, "cashier");
    const waiter = await employee(a, "waiter");
    expect(await kitchenAccessFor(await session(a, cook.id, cook.pin), device(a))).toBe(true);
    expect(await kitchenAccessFor(await session(a, cashier.id, cashier.pin), device(a))).toBe(false);
    expect(await kitchenAccessFor(await session(a, waiter.id, waiter.pin), device(a))).toBe(false);
    expect(await kitchenAccessFor(a.client, device(a))).toBe(true);
    expect(await kitchenAccessFor(a.client, null)).toBe(true);
    expect(await kitchenAccessFor(anonClient(), device(a))).toBe(false);
    // Un empleado con PIN en la caja de OTRO negocio no tiene negocio actual.
    expect(await kitchenAccessFor(await session(a, cook.id, cook.pin), device(b))).toBe(false);
  });

  it("si el dueño le da el permiso de cocina al cajero, el cajero entra; si se lo quita al cocinero, no", async () => {
    const cashier = await employee(a, "cashier");
    const cook = await employee(a, "cook");
    const cs = await session(a, cashier.id, cashier.pin);
    const ks = await session(a, cook.id, cook.pin);
    const grant = await a.client
      .from("role_permissions")
      .insert({ org_id: a.orgId, role: "cashier", permission_key: "kitchen.manage" });
    expect(grant.error).toBeNull();
    const revoke = await a.client
      .from("role_permissions")
      .delete()
      .eq("org_id", a.orgId)
      .eq("role", "cook")
      .eq("permission_key", "kitchen.manage");
    expect(revoke.error).toBeNull();
    try {
      expect(await kitchenAccessFor(cs, device(a))).toBe(true);
      expect(await kitchenAccessFor(ks, device(a))).toBe(false);
    } finally {
      await admin.from("role_permissions").delete().eq("org_id", a.orgId).eq("role", "cashier").eq("permission_key", "kitchen.manage");
      await admin.from("role_permissions").insert({ org_id: a.orgId, role: "cook", permission_key: "kitchen.manage" });
    }
  });
});
