import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import { adminClient, anonClient, cleanup, createOrgWithOwner, type OrgWithOwner } from "./helpers";
import { unlockStaff } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";

/** Borrar una membresía de empleado revoca sus sesiones (migración 0009). */

const env = loadLocalEnv();
const admin = adminClient();
const orgIds: string[] = [];
const userIds: string[] = [];
let db: Client;

async function sessionCount(userId: string): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
    "select count(*)::text as n from auth.sessions where user_id = $1",
    [userId],
  );
  return Number(rows[0].n);
}

async function staffWithSession(org: OrgWithOwner, pin: string) {
  const res = await createStaff(org.client, admin, {
    orgId: org.orgId,
    role: "cashier",
    displayName: `Cajero ${pin}`,
    pin,
  });
  if (!res.ok) throw new Error(`alta de empleado: ${res.error}`);
  const { rows } = await db.query<{ user_id: string }>(
    "select user_id from public.memberships where id = $1",
    [res.membershipId],
  );
  const userId = rows[0].user_id;
  const opened = await unlockStaff(admin, anonClient(), { orgId: org.orgId }, res.membershipId, pin);
  expect(opened).toEqual({ ok: true });
  return { membershipId: res.membershipId, userId };
}

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
});

afterAll(async () => {
  await cleanup(orgIds, userIds);
  await db.end();
});

describe("borrar membresía de empleado", () => {
  it("el dueño la borra por la API y la sesión del empleado desaparece", async () => {
    const org = await createOrgWithOwner(`Borrado ${randomUUID().slice(0, 8)}`);
    orgIds.push(org.orgId);
    userIds.push(org.userId);
    const staff = await staffWithSession(org, "48210");
    expect(await sessionCount(staff.userId)).toBeGreaterThan(0);

    const del = await org.client.from("memberships").delete().eq("id", staff.membershipId).select("id");
    expect(del.error).toBeNull();
    expect(del.data).toHaveLength(1);

    expect(await sessionCount(staff.userId)).toBe(0);
    // La sesión del dueño (cuenta con correo) no se toca.
    expect(await sessionCount(org.userId)).toBeGreaterThan(0);
  });

  it("borrar el negocio completo sigue funcionando y deja sin sesiones al empleado", async () => {
    const org = await createOrgWithOwner(`Cascada ${randomUUID().slice(0, 8)}`);
    userIds.push(org.userId);
    const staff = await staffWithSession(org, "73640");

    const del = await admin.from("orgs").delete().eq("id", org.orgId);
    expect(del.error).toBeNull();
    const { rowCount } = await db.query("select 1 from public.orgs where id = $1", [org.orgId]);
    expect(rowCount).toBe(0);
    expect(await sessionCount(staff.userId)).toBe(0);
  });
});
