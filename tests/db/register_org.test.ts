import { afterAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import { adminClient, anonClient, cleanup, createUser } from "./helpers";

/**
 * register_org: único camino para crear un negocio desde un usuario real.
 * Verifica por fuera (cliente de servicio / conexión de administrador) lo que quedó.
 */

const env = loadLocalEnv();
const orgIds: string[] = [];
const userIds: string[] = [];

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

async function newUser(label: string) {
  const u = await createUser(label);
  userIds.push(u.userId);
  return u;
}

async function register(
  u: Awaited<ReturnType<typeof newUser>>,
  org = "Café Central",
  branch = "Matriz",
  display = "Ana",
) {
  const res = await u.client.rpc("register_org", {
    p_org_name: org,
    p_branch_name: branch,
    p_display_name: display,
  });
  if (!res.error) orgIds.push(res.data as string);
  return res;
}

/**
 * Conteos acotados a lo que crea ESTA prueba. Un conteo global de `orgs` era
 * inestable: otros archivos de prueba crean y borran negocios en paralelo.
 */
async function countOrgsNamed(name: string): Promise<number> {
  const { count, error } = await adminClient()
    .from("orgs")
    .select("id", { count: "exact", head: true })
    .eq("name", name);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** Membresías (de cualquier rol y estado) del usuario: una por negocio que registró. */
async function countOrgsOf(userId: string): Promise<number> {
  const { count, error } = await adminClient()
    .from("memberships")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

describe("register_org", () => {
  it("crea negocio, una sucursal y membresía de dueño; el dueño tiene los permisos", async () => {
    const u = await newUser("reg");
    const res = await register(u, "  Café Central  ", " Matriz ", " Ana ");
    expect(res.error).toBeNull();
    const orgId = res.data as string;

    const db = adminClient();
    const org = await db.from("orgs").select("name").eq("id", orgId).single();
    expect(org.data?.name).toBe("Café Central");
    const branches = await db.from("branches").select("name").eq("org_id", orgId);
    expect(branches.data).toEqual([{ name: "Matriz" }]);
    const ms = await db.from("memberships").select("user_id, role, display_name, active").eq("org_id", orgId);
    expect(ms.data).toEqual([{ user_id: u.userId, role: "owner", display_name: "Ana", active: true }]);

    for (const key of ["sale.cancel", "sale.refund", "discount.apply", "promotion.remove", "staff.manage", "settings.manage", "catalog.manage", "order.manage", "shift.manage", "payment.take", "clock.view", "clock.correct", "clock.export", "schedule.manage", "kitchen.manage", "reports.view", "inventory.view", "inventory.manage", "customer.manage", "reward.redeem", "loyalty.adjust"]) {
      const r = await u.client.rpc("has_permission", { p_org: orgId, p_key: key });
      expect(r.data, key).toBe(true);
    }
    // El dueño ve su negocio por la API con su sesión.
    const seen = await u.client.from("orgs").select("id").eq("id", orgId);
    expect(seen.data).toEqual([{ id: orgId }]);
  });

  it("los permisos por defecto vienen del disparador: gerente todo menos settings.manage; cajero order+shift+payment y mesero order", async () => {
    const u = await newUser("perm");
    const orgId = (await register(u)).data as string;
    const { data } = await adminClient().from("role_permissions").select("role, permission_key").eq("org_id", orgId);
    const by = (role: string) => (data ?? []).filter((r) => r.role === role).map((r) => r.permission_key).sort();
    expect(by("owner")).toHaveLength(21);
    expect(by("manager")).toEqual(
      ["catalog.manage", "clock.correct", "clock.export", "clock.view", "customer.manage", "discount.apply", "inventory.manage", "inventory.view", "kitchen.manage", "loyalty.adjust", "order.manage", "payment.take", "promotion.remove", "reports.view", "reward.redeem", "sale.cancel", "sale.refund", "schedule.manage", "shift.manage", "staff.manage"],
    );
    expect(by("cashier")).toEqual(["order.manage", "payment.take", "reward.redeem", "shift.manage"]);
    expect(by("waiter")).toEqual(["order.manage"]);
    expect(by("cook")).toEqual(["kitchen.manage"]);
  });

  it("otro usuario no ve el negocio recién registrado ni sus datos", async () => {
    const a = await newUser("a");
    const b = await newUser("b");
    const orgId = (await register(a)).data as string;
    for (const table of ["orgs", "branches", "memberships", "role_permissions"]) {
      const col = table === "orgs" ? "id" : "org_id";
      const r = await b.client.from(table).select(col).eq(col, orgId);
      expect(r.error, table).toBeNull();
      expect(r.data, table).toEqual([]);
    }
    const perm = await b.client.rpc("has_permission", { p_org: orgId, p_key: "sale.cancel" });
    expect(perm.data).toBe(false);
  });

  it("sin sesión (anon) falla y no crea nada", async () => {
    const name = `Intruso ${randomUUID()}`;
    const res = await anonClient().rpc("register_org", {
      p_org_name: name,
      p_branch_name: "X",
      p_display_name: "X",
    });
    expect(res.error).not.toBeNull();
    expect(await countOrgsNamed(name)).toBe(0);
  });

  it("con un rol authenticated pero auth.uid() nulo rechaza el registro", async () => {
    const db = new Client({ connectionString: env.dbUrl });
    await db.connect();
    const name = `Sin uid ${randomUUID()}`;
    try {
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claims', '{}', true)");
      await expect(db.query("select public.register_org($1, 'M', 'X')", [name])).rejects.toThrow();
    } finally {
      await db.query("rollback");
      await db.end();
    }
    expect(await countOrgsNamed(name)).toBe(0);
  });

  it("rechaza nombres vacíos o demasiado largos, y no deja nada a medias", async () => {
    const u = await newUser("val");
    // Nombre largo único de esta corrida, para poder buscar el negocio por nombre.
    const long = `${randomUUID()}-`.padEnd(201, "x");
    const cases: [string, string, string][] = [
      ["   ", "Matriz", "Ana"],
      ["Negocio", "", "Ana"],
      ["Negocio", "Matriz", "  "],
      [long, "Matriz", "Ana"],
      ["Negocio", long, "Ana"],
      ["Negocio", "Matriz", long],
    ];
    for (const [o, b, d] of cases) {
      const res = await register(u, o, b, d);
      expect(res.error, JSON.stringify([o.length, b.length, d.length])).not.toBeNull();
    }
    // Ningún negocio quedó a nombre del usuario (el alta es atómica: sin membresía
    // de dueño no hay negocio) ni existe uno con el nombre largo de esta corrida.
    expect(await countOrgsOf(u.userId)).toBe(0);
    expect(await countOrgsNamed(long)).toBe(0);
    expect(await countOrgsNamed(long.trim())).toBe(0);
    const ms = await adminClient().from("memberships").select("id").eq("user_id", u.userId);
    expect(ms.data).toEqual([]);
  });

  it("un dueño puede registrar un segundo negocio y ambos siguen aislados de otros usuarios", async () => {
    const owner = await newUser("multi");
    const other = await newUser("other");
    const o1 = (await register(owner, "Uno")).data as string;
    const o2 = (await register(owner, "Dos")).data as string;
    expect(o1).not.toBe(o2);

    const mine = await owner.client.from("orgs").select("id").in("id", [o1, o2]);
    expect((mine.data ?? []).map((r) => r.id).sort()).toEqual([o1, o2].sort());
    for (const id of [o1, o2]) {
      const p = await owner.client.rpc("has_permission", { p_org: id, p_key: "settings.manage" });
      expect(p.data).toBe(true);
    }
    const theirs = await other.client.from("orgs").select("id").in("id", [o1, o2]);
    expect(theirs.data).toEqual([]);
    const theirMs = await other.client.from("memberships").select("id").in("org_id", [o1, o2]);
    expect(theirMs.data).toEqual([]);
  });
});

describe("register_org: tope y códigos exactos", () => {
  it("códigos: 42501 sin sesión, 22023 nombre inválido; límite 120/121", async () => {
    const anon = await anonClient().rpc("register_org", { p_org_name: "A", p_branch_name: "B", p_display_name: "C" });
    expect(anon.error?.code).toBe("42501");
    const u = await newUser("codes");
    const bad = await register(u, "   ", "M", "A");
    expect(bad.error?.code).toBe("22023");
    expect((await register(u, "x".repeat(121), "M", "A")).error?.code).toBe("22023");
    expect((await register(u, "x".repeat(120), "M", "A")).error).toBeNull();
  });

  it("un usuario puede ser dueño de 10 negocios; el 11 falla con org_limit_reached y no crea nada", async () => {
    const u = await newUser("cap");
    for (let i = 0; i < 10; i++) {
      const r = await register(u, `Negocio ${i}`);
      expect(r.error, String(i)).toBeNull();
    }
    const name = `Negocio 11 ${randomUUID()}`;
    expect(await countOrgsOf(u.userId)).toBe(10);
    const eleventh = await register(u, name);
    expect(eleventh.error?.code).toBe("P0001");
    expect(eleventh.error?.message).toBe("org_limit_reached");
    expect(await countOrgsOf(u.userId)).toBe(10);
    expect(await countOrgsNamed(name)).toBe(0);
    // Otro usuario no se ve afectado.
    const other = await newUser("cap2");
    expect((await register(other)).error).toBeNull();
  });

  it("registros concurrentes del mismo usuario no superan el tope", async () => {
    const u = await newUser("race");
    const results = await Promise.all(Array.from({ length: 14 }, (_, i) => register(u, `R${i}`)));
    expect(results.filter((r) => !r.error)).toHaveLength(10);
    const ms = await adminClient().from("memberships").select("id").eq("user_id", u.userId).eq("role", "owner");
    expect(ms.data).toHaveLength(10);
  });
});

describe("GoTrue: longitud mínima de contraseña", () => {
  it("rechaza en el servidor un registro con contraseña de 7 caracteres", async () => {
    const res = await anonClient().auth.signUp({ email: `short-${Date.now()}@test.local`, password: "1234567" });
    expect(res.error?.code).toBe("weak_password");
  });
});
