import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";

/**
 * Huecos de las membresías cerrados en 0005:
 *   - el cliente no inserta membresías (ni el dueño en su propio negocio);
 *   - un negocio nunca se queda sin dueño activo.
 */

const env = loadLocalEnv();
const orgIds: string[] = [];
const userIds: string[] = [];
let db: Client;

async function newOrg(label: string): Promise<OrgWithOwner> {
  const org = await createOrgWithOwner(`${label} ${randomUUID().slice(0, 8)}`);
  orgIds.push(org.orgId);
  userIds.push(org.userId);
  return org;
}

async function newUser(label: string): Promise<TestUser> {
  const u = await createUser(label);
  userIds.push(u.userId);
  return u;
}

/** Segundo dueño de un negocio, dado de alta por el servidor. */
async function addOwner(org: OrgWithOwner): Promise<TestUser & { membershipId: string }> {
  const u = await newUser("owner2");
  const { rows } = await db.query<{ id: string }>(
    `insert into public.memberships (org_id, user_id, role, display_name)
     values ($1, $2, 'owner', 'Segunda dueña') returning id`,
    [org.orgId, u.userId],
  );
  return { ...u, membershipId: rows[0].id };
}

async function activeOwners(orgId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    "select count(*)::int as n from public.memberships where org_id = $1 and role = 'owner' and active",
    [orgId],
  );
  return rows[0].n;
}

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
});

afterAll(async () => {
  try {
    await cleanup(orgIds, userIds);
  } finally {
    await db?.end();
  }
}, 60_000);

describe("el cliente no crea membresías", () => {
  it("ni el dueño en su propio negocio puede insertar una por la API", async () => {
    const org = await newOrg("Sin insert");
    const spare = await newUser("spare");
    for (const role of ["owner", "manager", "cashier", "waiter"]) {
      const res = await org.client
        .from("memberships")
        .insert({ org_id: org.orgId, user_id: spare.userId, role, display_name: "Por la API" });
      expect(res.error?.code, role).toBe("42501");
    }
    const { rows } = await db.query("select 1 from public.memberships where user_id = $1", [
      spare.userId,
    ]);
    expect(rows).toEqual([]);
  });

  it("authenticated no tiene privilegio de insert en ninguna columna de memberships", async () => {
    const { rows } = await db.query<{ ok: boolean }>(
      `select has_table_privilege('authenticated', 'public.memberships', 'insert')
           or has_any_column_privilege('authenticated', 'public.memberships', 'insert') as ok`,
    );
    expect(rows[0].ok).toBe(false);
  });
});

describe("protección del último dueño", () => {
  it("el único dueño no puede desactivarse, degradarse ni borrarse por la API", async () => {
    const org = await newOrg("Único dueño");
    const attempts = [
      () => org.client.from("memberships").update({ active: false }).eq("id", org.membershipId),
      () => org.client.from("memberships").update({ role: "manager" }).eq("id", org.membershipId),
      () => org.client.from("memberships").update({ role: "waiter", active: false }).eq("id", org.membershipId),
      () => org.client.from("memberships").delete().eq("id", org.membershipId),
      // Tampoco arrasando con todas las membresías del negocio de una vez.
      () => org.client.from("memberships").update({ active: false }).eq("org_id", org.orgId),
      () => org.client.from("memberships").delete().eq("org_id", org.orgId),
    ];
    for (const [i, attempt] of attempts.entries()) {
      const res = await attempt();
      expect(res.error?.code, `intento ${i}: ${res.error?.message}`).toBe("42501");
      expect(res.error?.message, `intento ${i}`).toBe("last_owner");
      expect(await activeOwners(org.orgId)).toBe(1);
    }
  });

  it("tampoco el servidor (clave de servicio ni SQL directo) puede dejar al negocio sin dueño", async () => {
    const org = await newOrg("Servidor");
    const admin = adminClient();
    const viaApi = await admin.from("memberships").update({ active: false }).eq("id", org.membershipId);
    expect(viaApi.error?.message).toBe("last_owner");
    await expect(
      db.query("update public.memberships set role = 'cashier' where id = $1", [org.membershipId]),
    ).rejects.toMatchObject({ code: "42501", message: "last_owner" });
    await expect(
      db.query("delete from public.memberships where id = $1", [org.membershipId]),
    ).rejects.toMatchObject({ code: "42501" });
    expect(await activeOwners(org.orgId)).toBe(1);
  });

  it("borrar la cuenta del único dueño falla y no deja el negocio huérfano", async () => {
    const org = await newOrg("Cuenta");
    const res = await adminClient().auth.admin.deleteUser(org.userId);
    expect(res.error).not.toBeNull();
    expect(await activeOwners(org.orgId)).toBe(1);
  });

  it("con dos dueños uno puede salir; el que queda ya no", async () => {
    const org = await newOrg("Dos dueños");
    const second = await addOwner(org);
    const leave = await org.client
      .from("memberships")
      .update({ active: false }, { count: "exact" })
      .eq("id", org.membershipId);
    expect(leave.error).toBeNull();
    expect(leave.count).toBe(1);
    const last = await second.client
      .from("memberships")
      .update({ active: false })
      .eq("id", second.membershipId);
    expect(last.error?.message).toBe("last_owner");
    expect(await activeOwners(org.orgId)).toBe(1);
    // Un dueño desactivado no cuenta: reactivarlo y entonces sí puede salir el otro.
    const back = await second.client
      .from("memberships")
      .update({ active: true }, { count: "exact" })
      .eq("id", org.membershipId);
    expect(back.count).toBe(1);
    const now = await second.client
      .from("memberships")
      .delete({ count: "exact" })
      .eq("id", second.membershipId);
    expect(now.error).toBeNull();
    expect(now.count).toBe(1);
    expect(await activeOwners(org.orgId)).toBe(1);
  });

  it("dos dueños dándose de baja a la vez: nunca quedan cero", async () => {
    for (let round = 0; round < 5; round++) {
      const org = await newOrg(`Carrera ${round}`);
      const second = await addOwner(org);
      const results = await Promise.all([
        org.client.from("memberships").update({ active: false }).eq("id", org.membershipId),
        second.client.from("memberships").update({ active: false }).eq("id", second.membershipId),
      ]);
      expect(await activeOwners(org.orgId), `ronda ${round}`).toBeGreaterThanOrEqual(1);
      expect(results.filter((r) => r.error).length, `ronda ${round}`).toBeGreaterThanOrEqual(1);
    }
  }, 60_000);

  it("cambios que no quitan al dueño siguen permitidos", async () => {
    const org = await newOrg("Permitidos");
    const rename = await org.client
      .from("memberships")
      .update({ display_name: "Otro nombre" }, { count: "exact" })
      .eq("id", org.membershipId);
    expect(rename.error).toBeNull();
    expect(rename.count).toBe(1);
    // Empleados que no son dueños se desactivan y borran sin problema.
    const u = await newUser("emp");
    const { rows } = await db.query<{ id: string }>(
      `insert into public.memberships (org_id, user_id, role, display_name)
       values ($1, $2, 'cashier', 'Cajero') returning id`,
      [org.orgId, u.userId],
    );
    const off = await org.client
      .from("memberships")
      .update({ active: false }, { count: "exact" })
      .eq("id", rows[0].id);
    expect(off.count).toBe(1);
    const del = await org.client.from("memberships").delete({ count: "exact" }).eq("id", rows[0].id);
    expect(del.count).toBe(1);
  });

  it("borrar el negocio completo sigue funcionando (cascada)", async () => {
    const org = await newOrg("Cascada");
    const { error } = await adminClient().from("orgs").delete().eq("id", org.orgId);
    expect(error).toBeNull();
    const { rows } = await db.query("select 1 from public.memberships where org_id = $1", [org.orgId]);
    expect(rows).toEqual([]);
  });

  it("cierra el atajo del tope de negocios: desactivarse como dueño para registrar el 11.º", async () => {
    const u = await newUser("cap");
    const register = async (name: string) => {
      const res = await u.client.rpc("register_org", {
        p_org_name: name,
        p_branch_name: "Matriz",
        p_display_name: "Ana",
      });
      if (!res.error) orgIds.push(res.data as string);
      return res;
    };
    for (let i = 0; i < 10; i++) expect((await register(`Tope ${i}`)).error, String(i)).toBeNull();
    const off = await u.client.from("memberships").update({ active: false }).eq("user_id", u.userId);
    expect(off.error?.message).toBe("last_owner");
    const eleventh = await register("Tope 11");
    expect(eleventh.error?.message).toBe("org_limit_reached");
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.memberships where user_id = $1 and role = 'owner' and active",
      [u.userId],
    );
    expect(rows[0].n).toBe(10);
  }, 60_000);
});
