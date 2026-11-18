import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient, cleanup, createOrgWithOwner, type OrgWithOwner } from "./helpers";
import { unlockStaff } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";
import { kitchenCtxFrom } from "@/lib/kitchen/context";

/**
 * Pantalla de cocina, Tarea 5: contexto de la pantalla /cocina. Exige `kitchen.manage`; la
 * sucursal del cocinero sale SOLO de la caja vinculada; dueño o gerente con correo eligen una
 * sucursal de su negocio.
 */

const admin = adminClient();
let a: OrgWithOwner;
let b: OrgWithOwner;
let branch2: string;
const staffUsers: string[] = [];
let pinSeq = 5100;

async function employee(org: OrgWithOwner, role: "cashier" | "cook"): Promise<SupabaseClient> {
  const pin = String(pinSeq++);
  const res = await createStaff(org.client, admin, { orgId: org.orgId, role, displayName: `Ctx ${pin}`, pin });
  if (!res.ok) throw new Error(`alta: ${res.error}`);
  const { data } = await admin.from("memberships").select("user_id").eq("id", res.membershipId).single<{ user_id: string }>();
  if (data) staffUsers.push(data.user_id);
  const s = anonClient();
  const u = await unlockStaff(admin, s, { orgId: org.orgId }, res.membershipId, pin);
  if (!u.ok) throw new Error(`PIN: ${u.reason}`);
  return s;
}

const device = (org: OrgWithOwner, branchId = org.branchId) => ({ orgId: org.orgId, branchId, deviceId: randomUUID() });

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Cocina ctx A ${run}`);
  b = await createOrgWithOwner(`Cocina ctx B ${run}`);
  const created = await admin
    .from("branches")
    .insert({ org_id: a.orgId, name: "Segunda" })
    .select("id")
    .single<{ id: string }>();
  if (created.error) throw new Error(created.error.message);
  branch2 = created.data.id;
}, 60_000);

afterAll(async () => {
  await cleanup([a.orgId, b.orgId], [a.userId, b.userId, ...staffUsers]);
});

describe("kitchenCtxFrom", () => {
  it("cocinero en su caja vinculada: sucursal de la caja; ignora una sucursal pedida", async () => {
    const cook = await employee(a, "cook");
    const r = await kitchenCtxFrom(cook, device(a), null, branch2);
    expect(r.ok && r.data.orgId).toBe(a.orgId);
    expect(r.ok && r.data.branchId).toBe(a.branchId);
  });

  it("cocinero sin caja vinculada o con la de otro negocio: sin contexto", async () => {
    const cook = await employee(a, "cook");
    expect(await kitchenCtxFrom(cook, null)).toEqual({ ok: false, error: "unauthenticated" });
    expect(await kitchenCtxFrom(cook, device(b))).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("cajero (sin kitchen.manage): forbidden", async () => {
    const cashier = await employee(a, "cashier");
    expect(await kitchenCtxFrom(cashier, device(a))).toEqual({ ok: false, error: "forbidden" });
  });

  it("dueño sin caja vinculada: necesita elegir sucursal; la elige entre las de su negocio", async () => {
    expect(await kitchenCtxFrom(a.client, null, a.orgId)).toEqual({ ok: false, error: "no_device" });
    const r = await kitchenCtxFrom(a.client, null, a.orgId, branch2);
    expect(r.ok && r.data.branchId).toBe(branch2);
  });

  it("dueño con caja vinculada: usa esa sucursal salvo que elija otra", async () => {
    const same = await kitchenCtxFrom(a.client, device(a), a.orgId);
    expect(same.ok && same.data.branchId).toBe(a.branchId);
    const other = await kitchenCtxFrom(a.client, device(a), a.orgId, branch2);
    expect(other.ok && other.data.branchId).toBe(branch2);
  });

  it("sucursal de otro negocio, mal formada o sin sesión: nunca", async () => {
    expect(await kitchenCtxFrom(a.client, null, a.orgId, b.branchId)).toEqual({ ok: false, error: "forbidden" });
    expect(await kitchenCtxFrom(a.client, null, a.orgId, "no-es-uuid")).toEqual({ ok: false, error: "invalid" });
    expect(await kitchenCtxFrom(anonClient(), null)).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("negocio ajeno pedido por un dueño: no hay contexto", async () => {
    expect(await kitchenCtxFrom(a.client, null, b.orgId, b.branchId)).toEqual({ ok: false, error: "unauthenticated" });
  });
});
