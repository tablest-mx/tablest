import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import { signDevice, verifyDevice } from "@/lib/auth/device";
import { authorizeDeviceLink, authorizeDeviceManager } from "@/lib/auth/link";
import { openStaffSession, unlockStaff } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";

/**
 * Vinculación de la computadora de caja: solo un dueño o gerente activo de ese
 * negocio, con sesión de correo, y solo a una sucursal de ese negocio.
 */

const env = loadLocalEnv();
const admin = adminClient();
let db: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let emailManager: TestUser;
let emailCashier: TestUser;
let exManager: TestUser;
const userIds: string[] = [];

async function member(org: OrgWithOwner, label: string, role: string, active = true): Promise<TestUser> {
  const u = await createUser(label);
  userIds.push(u.userId);
  await db.query(
    "insert into public.memberships (org_id, user_id, role, display_name, active) values ($1, $2, $3, $4, $5)",
    [org.orgId, u.userId, role, label, active],
  );
  return u;
}

/** Sesión real de un empleado con cuenta interna (PIN), del puesto indicado. */
async function pinSession(org: OrgWithOwner, role: "manager" | "cashier", pin: string): Promise<SupabaseClient> {
  // Con PIN solo entran cajeros y meseros; el "gerente con PIN" es una cuenta interna
  // ascendida después con un UPDATE directo.
  const created = await createStaff(org.client, admin, {
    orgId: org.orgId,
    role: "cashier",
    displayName: `PIN ${role}`,
    pin,
  });
  if (!created.ok) throw new Error(created.error);
  const session = anonClient();
  const res = await unlockStaff(admin, session, { orgId: org.orgId }, created.membershipId, pin);
  if (!res.ok) throw new Error(res.reason);
  if (role === "cashier") return session;
  // Ascender la cuenta cierra la sesión que tenía abierta (migración 0007) y con PIN ya
  // no puede volver a entrar. Para seguir probando la defensa en profundidad ("una
  // sesión de cuenta interna no vincula, aunque sea de gerente") el servidor le abre
  // una sesión directamente, saltándose la entrada con PIN.
  await db.query("update public.memberships set role = $1 where id = $2", [role, created.membershipId]);
  const { rows } = await db.query<{ user_id: string }>(
    "select user_id from public.memberships where id = $1",
    [created.membershipId],
  );
  const promoted = anonClient();
  await openStaffSession(admin, promoted, rows[0].user_id);
  return promoted;
}

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Vínculo A ${run}`);
  b = await createOrgWithOwner(`Vínculo B ${run}`);
  emailManager = await member(a, "gerente", "manager");
  emailCashier = await member(a, "cajero", "cashier");
  exManager = await member(a, "exgerente", "manager", false);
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

describe("quién puede vincular la computadora de caja", () => {
  it("el dueño y el gerente con correo sí, a una sucursal de su negocio", async () => {
    for (const user of [a, emailManager]) {
      const res = await authorizeDeviceLink(user.client, { orgId: a.orgId, branchId: a.branchId });
      expect(res).toMatchObject({ ok: true, orgId: a.orgId, branchId: a.branchId });
    }
  });

  it("lo autorizado se firma y la cookie devuelve exactamente ese negocio, sucursal y equipo", async () => {
    const res = await authorizeDeviceLink(a.client, { orgId: a.orgId, branchId: a.branchId });
    if (!res.ok) throw new Error(res.error);
    const deviceId = randomUUID();
    expect(verifyDevice(signDevice({ ...res, deviceId }))).toEqual({
      orgId: a.orgId,
      branchId: a.branchId,
      deviceId,
    });
  });

  it("sin sesión no", async () => {
    expect(await authorizeDeviceLink(anonClient(), { orgId: a.orgId, branchId: a.branchId })).toEqual({
      ok: false,
      error: "unauthenticated",
    });
  });

  it("un cajero con correo o un gerente desactivado no", async () => {
    for (const user of [emailCashier, exManager]) {
      expect(await authorizeDeviceLink(user.client, { orgId: a.orgId, branchId: a.branchId })).toEqual({
        ok: false,
        error: "forbidden",
      });
    }
  });

  it("una sesión abierta con PIN no, aunque sea de gerente", async () => {
    const manager = await pinSession(a, "manager", "70010");
    const cashier = await pinSession(a, "cashier", "70020");
    for (const session of [manager, cashier]) {
      expect(await authorizeDeviceLink(session, { orgId: a.orgId, branchId: a.branchId })).toEqual({
        ok: false,
        error: "forbidden",
      });
      expect(await authorizeDeviceManager(session, a.orgId)).toEqual({ ok: false, error: "forbidden" });
    }
  });

  it("el dueño de otro negocio no puede vincular a este, ni mezclando negocio y sucursal", async () => {
    const attempts = [
      { orgId: a.orgId, branchId: a.branchId },
      // Su negocio, sucursal ajena: la cookie apuntaría a una sucursal de otro.
      { orgId: b.orgId, branchId: a.branchId },
      // Negocio ajeno, su sucursal.
      { orgId: a.orgId, branchId: b.branchId },
    ];
    for (const attempt of attempts) {
      expect(await authorizeDeviceLink(b.client, attempt), JSON.stringify(attempt)).toEqual({
        ok: false,
        error: "forbidden",
      });
    }
  });

  it("identificadores mal formados o inexistentes no", async () => {
    expect(await authorizeDeviceLink(a.client, { orgId: "x", branchId: a.branchId })).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await authorizeDeviceLink(a.client, { orgId: a.orgId, branchId: "x" })).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await authorizeDeviceLink(a.client, { orgId: a.orgId, branchId: randomUUID() })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(await authorizeDeviceLink(a.client, { orgId: randomUUID(), branchId: a.branchId })).toEqual({
      ok: false,
      error: "forbidden",
    });
  });
});
