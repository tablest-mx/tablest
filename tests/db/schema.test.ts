import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";

const env = loadLocalEnv();

const CORE_TABLES = [
  "orgs",
  "branches",
  "memberships",
  "permissions",
  "role_permissions",
  "access_log",
];

const SEEDED_PERMISSIONS = [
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
];

const PIN_COLUMNS = [
  "pin_hash",
  "pin_locked_until",
  "pin_failed_attempts",
  "pin_length",
  "pin_lock_level",
  "pin_last_failure_at",
];

let db: Client;

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
});

afterAll(async () => {
  await db?.end();
});

describe("esquema base", () => {
  it("existen las tablas del núcleo multi-negocio", async () => {
    const { rows } = await db.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public'",
    );
    const names = rows.map((r) => r.tablename);
    for (const table of CORE_TABLES) expect(names).toContain(table);
  });

  it("toda tabla de public con columna org_id tiene RLS activado", async () => {
    const { rows } = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select c.relname, c.relrowsecurity
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         join pg_attribute a on a.attrelid = c.oid
        where n.nspname = 'public'
          and c.relkind in ('r', 'p')
          and a.attname = 'org_id'
          and not a.attisdropped`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(rows.filter((r) => !r.relrowsecurity).map((r) => r.relname)).toEqual([]);
  });

  it("ninguna tabla de public queda sin RLS (incluye orgs y permissions)", async () => {
    const { rows } = await db.query<{ relname: string }>(
      `select c.relname
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity`,
    );
    expect(rows.map((r) => r.relname)).toEqual([]);
  });

  it("los permisos iniciales están sembrados", async () => {
    const { rows } = await db.query<{ key: string }>(
      "select key from public.permissions order by key",
    );
    expect(rows.map((r) => r.key)).toEqual(SEEDED_PERMISSIONS);
  });

  it("el PIN de entrada (cajero y mesero) es único por negocio", async () => {
    // Desde la migración 0008 la unicidad es un índice parcial: los PIN de
    // autorización de gerentes y dueños no participan (no deben servir de oráculo).
    const { rows } = await db.query<{ def: string }>(
      `select indexdef as def from pg_indexes
        where schemaname = 'public' and tablename = 'memberships'`,
    );
    const unique = rows.map((r) => r.def).filter((d) => /UNIQUE/.test(d) && /pin_hash/.test(d));
    expect(unique).toHaveLength(1);
    expect(unique[0]).toMatch(/\(org_id, pin_hash\)/);
    expect(unique[0]).toMatch(/WHERE/);
    expect(unique[0]).toMatch(/cashier/);
    expect(unique[0]).toMatch(/waiter/);
    expect(unique[0]).not.toMatch(/manager|owner/);
  });

  it("las funciones auxiliares son SECURITY DEFINER con search_path fijo", async () => {
    const { rows } = await db.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      result: string;
    }>(
      `select p.proname, p.prosecdef, p.proconfig, pg_get_function_result(p.oid) as result
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'`,
    );
    const byName = new Map(rows.map((r) => [r.proname, r]));
    expect(byName.get("auth_org_ids")?.result).toBe("SETOF uuid");
    expect(byName.get("has_permission")?.result).toBe("boolean");
    // Toda función SECURITY DEFINER de public debe fijar search_path.
    const definers = rows.filter((r) => r.prosecdef);
    expect(definers.map((r) => r.proname)).toEqual(
      expect.arrayContaining(["auth_org_ids", "has_permission"]),
    );
    for (const fn of definers) {
      expect(
        (fn.proconfig ?? []).some((c) => c.startsWith("search_path=")),
        `${fn.proname} sin search_path fijo`,
      ).toBe(true);
    }
  });
});

describe("privilegios mínimos", () => {
  it("anon no tiene ningún privilegio sobre las tablas del núcleo", async () => {
    for (const table of CORE_TABLES) {
      const { rows } = await db.query<{ any: boolean }>(
        `select has_table_privilege('anon', $1, 'select')
             or has_table_privilege('anon', $1, 'insert')
             or has_table_privilege('anon', $1, 'update')
             or has_table_privilege('anon', $1, 'delete')
             or has_any_column_privilege('anon', $1, 'select, insert, update') as any`,
        [`public.${table}`],
      );
      expect(rows[0].any, `anon tiene privilegios en ${table}`).toBe(false);
    }
  });

  it("authenticated no puede leer ni escribir las columnas del PIN", async () => {
    for (const column of PIN_COLUMNS) {
      const { rows } = await db.query<{ s: boolean; i: boolean; u: boolean }>(
        `select has_column_privilege('authenticated', 'public.memberships', $1, 'select') as s,
                has_column_privilege('authenticated', 'public.memberships', $1, 'insert') as i,
                has_column_privilege('authenticated', 'public.memberships', $1, 'update') as u`,
        [column],
      );
      expect(rows[0], column).toEqual({ s: false, i: false, u: false });
    }
  });

  it("authenticated no puede escribir en access_log ni en permissions", async () => {
    for (const table of ["access_log", "permissions"]) {
      const { rows } = await db.query<{ any: boolean }>(
        `select has_table_privilege('authenticated', $1, 'insert')
             or has_table_privilege('authenticated', $1, 'update')
             or has_table_privilege('authenticated', $1, 'delete')
             or has_table_privilege('authenticated', $1, 'truncate')
             or has_any_column_privilege('authenticated', $1, 'insert, update') as any`,
        [`public.${table}`],
      );
      expect(rows[0].any, table).toBe(false);
    }
  });

  it("solo authenticated y service_role pueden ejecutar las funciones auxiliares", async () => {
    const { rows } = await db.query<{ fn: string; anon: boolean; auth: boolean }>(
      `select p.proname as fn,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as auth
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace
          and p.proname in ('auth_org_ids', 'has_permission')
        order by 1`,
    );
    expect(rows).toEqual([
      { fn: "auth_org_ids", anon: false, auth: true },
      { fn: "has_permission", anon: false, auth: true },
    ]);
  });
});

describe("API con claves locales", () => {
  it("la clave de servicio ve las tablas y los permisos sembrados", async () => {
    const service = createClient(env.url, env.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    for (const table of CORE_TABLES) {
      const { error } = await service.from(table).select("*").limit(1);
      expect(error, `${table}: ${error?.message}`).toBeNull();
    }
    const { data, error } = await service.from("permissions").select("key").order("key");
    expect(error).toBeNull();
    expect(data?.map((r) => r.key)).toEqual(SEEDED_PERMISSIONS);
  });

  it("la clave anónima no puede leer ninguna tabla", async () => {
    const anon = createClient(env.url, env.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    for (const table of CORE_TABLES) {
      const { data, error } = await anon.from(table).select("*").limit(1);
      expect(data, table).toBeNull();
      expect(error, table).not.toBeNull();
    }
  });
});

/**
 * Humo de las políticas dentro de una transacción que siempre se revierte.
 * La batería genérica de aislamiento por tabla es la Tarea 3; aquí solo se
 * comprueba que el diseño de esta migración hace lo que dice.
 */
describe("políticas (humo, transacción revertida)", () => {
  const ids = {
    orgA: randomUUID(),
    orgB: randomUUID(),
    ownerA: randomUUID(),
    managerA: randomUUID(),
    cashierA: randomUUID(),
    ownerB: randomUUID(),
    newUser: randomUUID(),
  };

  /** Ejecuta `fn` como el usuario indicado (rol authenticated) y vuelve a postgres. */
  async function as<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    await db.query("savepoint as_user");
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    await db.query("set local role authenticated");
    try {
      return await fn();
    } finally {
      // Si la consulta falló, la transacción está abortada: se regresa al savepoint.
      await db.query("rollback to savepoint as_user");
      await db.query("reset role");
    }
  }

  async function denied(userId: string, sql: string, params: unknown[] = []) {
    let code: string | undefined;
    let count: number | null = null;
    await as(userId, async () => {
      try {
        count = (await db.query(sql, params)).rowCount;
      } catch (e) {
        code = (e as { code?: string }).code;
      }
    });
    // 42501 = privilegio insuficiente o violación de política; 0 filas = RLS las ocultó.
    return code === "42501" || count === 0;
  }

  beforeAll(async () => {
    await db.query("begin");
    for (const id of [ids.ownerA, ids.managerA, ids.cashierA, ids.ownerB, ids.newUser]) {
      await db.query("insert into auth.users (id) values ($1)", [id]);
    }
    await db.query("insert into public.orgs (id, name) values ($1, 'A'), ($2, 'B')", [
      ids.orgA,
      ids.orgB,
    ]);
    await db.query(
      `insert into public.memberships (org_id, user_id, role, display_name, pin_hash, pin_length) values
         ($1, $3, 'owner',   'Dueña A',  'hash-owner-a', 6),
         ($1, $4, 'manager', 'Gerente A','hash-manager-a', 6),
         ($1, $5, 'cashier', 'Cajero A', 'hash-cashier-a', 5),
         ($2, $6, 'owner',   'Dueño B',  'hash-owner-b', 6)`,
      [ids.orgA, ids.orgB, ids.ownerA, ids.managerA, ids.cashierA, ids.ownerB],
    );
    await db.query("insert into public.branches (org_id, name) values ($1, 'Centro'), ($2, 'Norte')", [
      ids.orgA,
      ids.orgB,
    ]);
  });

  afterAll(async () => {
    await db.query("rollback");
  });

  it("al crear un negocio se siembran los permisos por rol, editables por negocio", async () => {
    const { rows } = await db.query<{ role: string; n: number }>(
      `select role::text, count(*)::int as n from public.role_permissions
        where org_id = $1 group by 1 order by 1`,
      [ids.orgA],
    );
    expect(rows).toEqual([
      { role: "cashier", n: 4 },
      { role: "cook", n: 1 },
      { role: "manager", n: 20 },
      { role: "owner", n: 21 },
      { role: "waiter", n: 1 },
    ]);
  });

  it("un usuario solo ve su negocio, sus sucursales y sus empleados", async () => {
    const seen = await as(ids.cashierA, async () => ({
      orgs: (await db.query("select id from public.orgs")).rows.map((r) => r.id),
      branches: (await db.query("select org_id from public.branches")).rows.map((r) => r.org_id),
      members: (await db.query("select org_id from public.memberships")).rows.map((r) => r.org_id),
      perms: (await db.query("select org_id from public.role_permissions")).rows.map((r) => r.org_id),
    }));
    expect(seen.orgs).toEqual([ids.orgA]);
    expect(new Set(seen.branches)).toEqual(new Set([ids.orgA]));
    expect(seen.members).toHaveLength(3);
    expect(new Set(seen.members)).toEqual(new Set([ids.orgA]));
    expect(new Set(seen.perms)).toEqual(new Set([ids.orgA]));
  });

  it("una membresía inactiva deja de dar acceso", async () => {
    await db.query("savepoint inactive");
    await db.query("update public.memberships set active = false where user_id = $1", [ids.cashierA]);
    const orgs = await as(ids.cashierA, async () => (await db.query("select id from public.orgs")).rowCount);
    await db.query("rollback to savepoint inactive");
    expect(orgs).toBe(0);
  });

  it("nadie con sesión de cliente lee el hash del PIN, ni el dueño", async () => {
    for (const user of [ids.cashierA, ids.ownerA]) {
      expect(await denied(user, "select pin_hash from public.memberships")).toBe(true);
      expect(await denied(user, "select * from public.memberships")).toBe(true);
      expect(
        await denied(user, "update public.memberships set pin_failed_attempts = 0 where org_id = $1", [
          ids.orgA,
        ]),
      ).toBe(true);
    }
  });

  it("has_permission responde por rol y por negocio", async () => {
    const check = (user: string, org: string, key: string) =>
      as(user, async () => (await db.query("select public.has_permission($1, $2) as ok", [org, key])).rows[0].ok);
    expect(await check(ids.ownerA, ids.orgA, "settings.manage")).toBe(true);
    expect(await check(ids.managerA, ids.orgA, "staff.manage")).toBe(true);
    expect(await check(ids.managerA, ids.orgA, "settings.manage")).toBe(false);
    expect(await check(ids.cashierA, ids.orgA, "sale.cancel")).toBe(false);
    expect(await check(ids.ownerA, ids.orgB, "settings.manage")).toBe(false);
  });

  it("el cajero no puede escribir en ninguna tabla", async () => {
    const c = ids.cashierA;
    expect(await denied(c, "update public.orgs set name = 'x' where id = $1", [ids.orgA])).toBe(true);
    expect(await denied(c, "insert into public.branches (org_id, name) values ($1, 'x')", [ids.orgA])).toBe(true);
    expect(await denied(c, "update public.branches set name = 'x' where org_id = $1", [ids.orgA])).toBe(true);
    expect(await denied(c, "delete from public.branches where org_id = $1", [ids.orgA])).toBe(true);
    expect(
      await denied(c, "insert into public.memberships (org_id, user_id, role, display_name) values ($1, $2, 'waiter', 'x')", [
        ids.orgA,
        ids.newUser,
      ]),
    ).toBe(true);
    expect(await denied(c, "update public.memberships set role = 'manager' where user_id = $1", [c])).toBe(true);
    expect(await denied(c, "delete from public.memberships where org_id = $1", [ids.orgA])).toBe(true);
    expect(
      await denied(c, "insert into public.role_permissions (org_id, role, permission_key) values ($1, 'cashier', 'sale.cancel')", [
        ids.orgA,
      ]),
    ).toBe(true);
    expect(await denied(c, "insert into public.orgs (name) values ('x')")).toBe(true);
    expect(await denied(c, "delete from public.orgs where id = $1", [ids.orgA])).toBe(true);
  });

  it("el gerente administra empleados pero no puede volverse dueño ni tocar al dueño", async () => {
    const m = ids.managerA;
    // Desde 0005 el alta de personal pasa por el servidor: el cliente ya no inserta
    // membresías, ni siquiera quien tiene staff.manage (tests/db/pin_access.test.ts
    // cubre el alta por el servidor). Lo que sí conserva es editar y dar de baja.
    expect(
      await denied(m, "insert into public.memberships (org_id, user_id, role, display_name) values ($1, $2, 'waiter', 'Mesero')", [
        ids.orgA,
        ids.newUser,
      ]),
    ).toBe(true);
    const managed = await as(m, async () => ({
      renamed: (
        await db.query("update public.memberships set display_name = 'Cajero renombrado' where user_id = $1", [
          ids.cashierA,
        ])
      ).rowCount,
      deactivated: (
        await db.query("update public.memberships set active = false where user_id = $1", [ids.cashierA])
      ).rowCount,
      removed: (await db.query("delete from public.memberships where user_id = $1", [ids.cashierA])).rowCount,
    }));
    expect(managed).toEqual({ renamed: 1, deactivated: 1, removed: 1 });
    expect(await denied(m, "update public.memberships set role = 'owner' where user_id = $1", [m])).toBe(true);
    expect(await denied(m, "update public.memberships set active = false where user_id = $1", [ids.ownerA])).toBe(true);
    expect(await denied(m, "delete from public.memberships where user_id = $1", [ids.ownerA])).toBe(true);
    expect(
      await denied(m, "insert into public.memberships (org_id, user_id, role, display_name) values ($1, $2, 'owner', 'x')", [
        ids.orgA,
        ids.newUser,
      ]),
    ).toBe(true);
    // Sin settings.manage no puede ampliar los permisos de su propio rol.
    expect(
      await denied(m, "insert into public.role_permissions (org_id, role, permission_key) values ($1, 'manager', 'settings.manage')", [
        ids.orgA,
      ]),
    ).toBe(true);
  });

  it("el dueño edita los permisos de los roles, salvo los del rol dueño", async () => {
    const o = ids.ownerA;
    const granted = await as(o, async () =>
      (
        await db.query(
          "insert into public.role_permissions (org_id, role, permission_key) values ($1, 'cashier', 'discount.apply')",
          [ids.orgA],
        )
      ).rowCount,
    );
    expect(granted).toBe(1);
    expect(
      await denied(o, "delete from public.role_permissions where org_id = $1 and role = 'owner'", [ids.orgA]),
    ).toBe(true);
  });

  it("el dueño de un negocio no lee ni escribe en el otro", async () => {
    const o = ids.ownerA;
    const b = ids.orgB;
    for (const table of ["branches", "memberships", "role_permissions", "access_log"]) {
      const cols = table === "memberships" ? "id" : "*";
      const n = await as(o, async () =>
        (await db.query(`select ${cols} from public.${table} where org_id = $1`, [b])).rowCount,
      );
      expect(n, table).toBe(0);
    }
    expect(await denied(o, "update public.orgs set name = 'x' where id = $1", [b])).toBe(true);
    expect(await denied(o, "insert into public.branches (org_id, name) values ($1, 'x')", [b])).toBe(true);
    expect(await denied(o, "update public.branches set name = 'x' where org_id = $1", [b])).toBe(true);
    expect(await denied(o, "delete from public.branches where org_id = $1", [b])).toBe(true);
    expect(
      await denied(o, "insert into public.memberships (org_id, user_id, role, display_name) values ($1, $2, 'manager', 'x')", [
        b,
        o,
      ]),
    ).toBe(true);
    expect(await denied(o, "delete from public.memberships where org_id = $1", [b])).toBe(true);
    expect(
      await denied(o, "insert into public.role_permissions (org_id, role, permission_key) values ($1, 'cashier', 'sale.cancel')", [
        b,
      ]),
    ).toBe(true);
    // No puede mudar una fila propia al otro negocio.
    expect(await denied(o, "update public.branches set org_id = $1 where org_id = $2", [b, ids.orgA])).toBe(true);
  });

  it("access_log: el cliente no inserta; solo lo lee quien administra personal", async () => {
    await db.query(
      `insert into public.access_log (org_id, membership_id, event)
       select org_id, id, 'login' from public.memberships where user_id in ($1, $2)`,
      [ids.ownerA, ids.ownerB],
    );
    expect(
      await denied(ids.ownerA, "insert into public.access_log (org_id, event) values ($1, 'login')", [ids.orgA]),
    ).toBe(true);
    const count = (user: string) =>
      as(user, async () => (await db.query("select id from public.access_log")).rowCount);
    expect(await count(ids.ownerA)).toBe(1);
    expect(await count(ids.cashierA)).toBe(0);
  });
});
