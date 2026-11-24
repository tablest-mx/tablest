import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";
import { NAV_PERMISSION_KEYS } from "@/lib/nav/shell";

/**
 * `nav_context` (0052): en UNA consulta, un renglón por cada membresía ACTIVA de quien llama con su
 * puesto, sus permisos del menú en ESE negocio (solo las llaves pedidas), la modalidad de cocina y
 * la marca. Sustituye las 9 llamadas a `has_permission` y las lecturas de cocina y perfil del shell.
 * Nunca devuelve negocios ajenos ni membresías inactivas.
 */

type Row = {
  org_id: string;
  org_name: string;
  role: string;
  display_name: string;
  permissions: string[];
  kitchen_mode: string | null;
  brand_name: string | null;
  logo_path: string | null;
  logo_mono_path: string | null;
};

const KEYS = [...NAV_PERMISSION_KEYS];
let a: OrgWithOwner;
let b: OrgWithOwner;
let c: OrgWithOwner;
let outsider: TestUser;
let cashierInB: string;
const orgIds: string[] = [];
const userIds: string[] = [];

beforeAll(async () => {
  a = await createOrgWithOwner("Nav A");
  b = await createOrgWithOwner("Nav B");
  c = await createOrgWithOwner("Nav C");
  outsider = await createUser("nav-outsider");
  orgIds.push(a.orgId, b.orgId, c.orgId);
  userIds.push(a.userId, b.userId, c.userId, outsider.userId);
  const db = adminClient();
  // El dueño de A también es cajero en B.
  const m = await db
    .from("memberships")
    .insert({ org_id: b.orgId, user_id: a.userId, role: "cashier", display_name: "Luis en B" })
    .select("id")
    .single<{ id: string }>();
  if (m.error) throw new Error(m.error.message);
  cashierInB = m.data.id;
  await db.from("kitchen_settings").insert({ org_id: a.orgId, mode: "screen" });
  await db.from("business_profile").upsert({ org_id: a.orgId, display_name: "Marca A" });
});

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

async function rows(client = a.client, keys: string[] = KEYS): Promise<Row[]> {
  const { data, error } = await client.rpc("nav_context", { p_keys: keys });
  if (error) throw new Error(error.message);
  return data as Row[];
}

describe("nav_context", () => {
  it("dueño en A y cajero en B: un renglón por negocio, cada uno con SUS permisos", async () => {
    const r = await rows();
    expect(r.map((x) => [x.org_id, x.role])).toEqual([
      [a.orgId, "owner"],
      [b.orgId, "cashier"],
    ]);
    const [ra, rb] = r;
    expect(ra.permissions).toContain("reports.view");
    expect(ra.permissions).toContain("settings.manage");
    expect(rb.permissions).not.toContain("reports.view");
    expect(rb.permissions).toContain("order.manage");
    expect(rb.display_name).toBe("Luis en B");
    expect(ra.org_name).toBe("Nav A");
  });

  it("los permisos coinciden uno a uno con has_permission", async () => {
    for (const r of await rows()) {
      for (const key of KEYS) {
        const { data } = await a.client.rpc("has_permission", { p_org: r.org_id, p_key: key });
        expect(r.permissions.includes(key), `${r.org_id} ${key}`).toBe(data === true);
      }
    }
  });

  it("solo devuelve las llaves pedidas", async () => {
    const [ra] = await rows(a.client, ["reports.view", "no.existe"]);
    expect(ra.permissions).toEqual(["reports.view"]);
    const [empty] = await rows(a.client, []);
    expect(empty.permissions).toEqual([]);
  });

  it("trae modalidad de cocina y marca del negocio (null si no hay fila)", async () => {
    const [ra, rb] = await rows();
    expect(ra.kitchen_mode).toBe("screen");
    expect(ra.brand_name).toBe("Marca A");
    expect(rb.kitchen_mode).toBeNull();
    expect(rb.brand_name).toBeNull();
    expect(rb.logo_path).toBeNull();
  });

  it("una membresía inactiva desaparece; quien no es miembro no ve nada; anon no la ejecuta", async () => {
    const db = adminClient();
    await db.from("memberships").update({ active: false }).eq("id", cashierInB);
    try {
      expect((await rows()).map((x) => x.org_id)).toEqual([a.orgId]);
    } finally {
      await db.from("memberships").update({ active: true }).eq("id", cashierInB);
    }
    expect(await rows(outsider.client)).toEqual([]);
    expect((await rows(c.client)).map((x) => x.org_id)).toEqual([c.orgId]);
    const anon = await anonClient().rpc("nav_context", { p_keys: KEYS });
    expect(anon.error).not.toBeNull();
  });
});
