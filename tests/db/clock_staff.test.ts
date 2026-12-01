import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { hashClockPin } from "@/lib/auth/pin";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { punch, seedStaff } from "./helpers/clock";

/**
 * Bloque 4, Tarea 1: permisos del reloj, personas que checan (`staff_members`) y sus
 * funciones (`staff_upsert`, `staff_set_active`, `staff_set_pin`), y privilegios de las
 * tablas nuevas (`staff_members`, `time_entries`, `attendance_settings`, `clock_pin_failures`).
 */

const env = loadLocalEnv();
const CLOCK_PERMISSIONS = ["clock.correct", "clock.export", "clock.view", "schedule.manage"];
const MIGRATION = path.resolve(__dirname, "../../supabase/migrations/0034_staff_time_entries_punch.sql");

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let managerA: OrgMember;
let cashierA: OrgMember;
let waiterA: OrgMember;
const users: string[] = [];

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Reloj A ${run}`);
  b = await createOrgWithOwner(`Reloj B ${run}`);
  managerA = await createOrgMember(a.orgId, "manager");
  cashierA = await createOrgMember(a.orgId, "cashier");
  waiterA = await createOrgMember(a.orgId, "waiter");
  users.push(a.userId, b.userId, managerA.userId, cashierA.userId, waiterA.userId);
}, 60_000);

afterAll(async () => {
  try {
    await cleanup([a, b].filter(Boolean).map((o) => o.orgId), users);
  } finally {
    await pg?.end();
  }
}, 60_000);

const permsOf = async (orgId: string, role: string) =>
  (
    await pg.query<{ k: string }>(
      "select permission_key as k from public.role_permissions where org_id = $1 and role = $2 order by 1",
      [orgId, role],
    )
  ).rows.map((r) => r.k);

const upsert = (
  client: OrgWithOwner["client"],
  org: OrgWithOwner,
  args: Partial<{
    p_staff: string | null;
    p_name: string | null;
    p_role_title: string | null;
    p_membership: string | null;
    p_pin_hash: string | null;
    p_branch: string;
    p_unlink: boolean;
  }>,
) =>
  client.rpc("staff_upsert", {
    p_org: org.orgId,
    p_branch: args.p_branch ?? org.branchId,
    p_staff: args.p_staff ?? null,
    p_name: args.p_name ?? null,
    p_role_title: args.p_role_title ?? null,
    p_membership: args.p_membership ?? null,
    p_pin_hash: args.p_pin_hash ?? null,
    ...(args.p_unlink === undefined ? {} : { p_unlink: args.p_unlink }),
  });

describe("permisos del reloj", () => {
  it("un negocio nuevo da los cuatro permisos a dueño y gerente y ninguno a cajero ni mesero", async () => {
    const owner = await permsOf(a.orgId, "owner");
    const manager = await permsOf(a.orgId, "manager");
    for (const key of CLOCK_PERMISSIONS) {
      expect(owner, key).toContain(key);
      expect(manager, key).toContain(key);
    }
    expect(owner).toHaveLength(21);
    expect(manager).toHaveLength(20);
    expect(manager).not.toContain("settings.manage");
    expect(await permsOf(a.orgId, "cashier")).toEqual(["order.manage", "payment.take", "reward.redeem", "shift.manage"]);
    expect(await permsOf(a.orgId, "waiter")).toEqual(["order.manage"]);
  });

  it("el relleno no duplica", async () => {
    // El bloque del relleno de la migración, tal cual, ejecutado dos veces más sobre negocios
    // que ya tienen los permisos (y uno al que se le quitaron): no falla, no duplica, solo
    // repone lo que falta a dueño y gerente y no se lo da a cajero ni mesero.
    const sql = readFileSync(MIGRATION, "utf8");
    const match = sql.match(/-- relleno:inicio\r?\n([\s\S]*?)-- relleno:fin/);
    expect(match, "marcadores del relleno en la migración").not.toBeNull();
    const backfill = match![1];
    // Solo los negocios de esta prueba: otros archivos crean negocios y editan permisos en paralelo.
    const rows = async () =>
      (
        await pg.query<{ org: string; role: string; key: string }>(
          `select org_id as org, role::text as role, permission_key as key from public.role_permissions
            where org_id = any ($1) and permission_key = any ($2) order by 1, 2, 3`,
          [[a.orgId, b.orgId], CLOCK_PERMISSIONS],
        )
      ).rows;
    const expected = [a.orgId, b.orgId]
      .sort()
      .flatMap((org) => ["manager", "owner"].flatMap((role) => CLOCK_PERMISSIONS.map((key) => ({ org, role, key }))));
    const sortRows = (r: { org: string; role: string; key: string }[]) =>
      [...r].sort((x, y) => `${x.org}${x.role}${x.key}`.localeCompare(`${y.org}${y.role}${y.key}`));
    await pg.query("begin");
    try {
      // El relleno recorre TODOS los negocios: mientras dura esta transacción (que se revierte)
      // nadie más crea ni borra negocios, y los que estaban a medias terminan antes. Sin esto,
      // un negocio que otro archivo borra en paralelo haría fallar el relleno por su FK.
      await pg.query("lock table public.orgs in share mode");
      await pg.query(
        "delete from public.role_permissions where org_id = $1 and role = 'manager' and permission_key = 'clock.view'",
        [b.orgId],
      );
      expect(await rows()).toHaveLength(expected.length - 1);
      await pg.query(backfill);
      await pg.query(backfill);
      // Un renglón por negocio, rol (dueño y gerente) y permiso; ni uno más.
      expect(sortRows(await rows())).toEqual(sortRows(expected));
      expect(await permsOf(b.orgId, "manager")).toContain("clock.view");
      expect((await permsOf(b.orgId, "cashier")).filter((k) => CLOCK_PERMISSIONS.includes(k))).toEqual([]);
      expect((await permsOf(b.orgId, "waiter")).filter((k) => CLOCK_PERMISSIONS.includes(k))).toEqual([]);
    } finally {
      await pg.query("rollback");
    }
  });
});

describe("personas que checan", () => {
  it("el dueño da de alta a Ana sin cuenta, la renombra y la desactiva", async () => {
    const hash = await hashClockPin(a.orgId, "4821");
    const created = await upsert(a.client, a, { p_name: "  Ana  ", p_role_title: "Mesera", p_pin_hash: hash });
    expect(created.error, created.error?.message).toBeNull();
    const ana = created.data as { id: string; name: string; role_title: string | null; membership_id: string | null; active: boolean };
    expect(ana).toEqual({ id: ana.id, name: "Ana", role_title: "Mesera", membership_id: null, active: true });
    const row = await pg.query(
      "select clock_pin_hash, branch_id, created_by from public.staff_members where id = $1",
      [ana.id],
    );
    expect(row.rows[0]).toEqual({ clock_pin_hash: hash, branch_id: a.branchId, created_by: a.membershipId });

    const renamed = await upsert(a.client, a, { p_staff: ana.id, p_name: "Ana López", p_role_title: "Cajera" });
    expect(renamed.error, renamed.error?.message).toBeNull();
    expect(renamed.data).toEqual({ id: ana.id, name: "Ana López", role_title: "Cajera", membership_id: null, active: true });

    // Editar no cambia el PIN: con id el hash debe venir nulo.
    const withPin = await upsert(a.client, a, { p_staff: ana.id, p_name: "Ana", p_pin_hash: hash });
    expect(withPin.error?.message).toBe("invalid");

    const off = await a.client.rpc("staff_set_active", {
      p_org: a.orgId, p_branch: a.branchId, p_staff: ana.id, p_active: false,
    });
    expect(off.error, off.error?.message).toBeNull();
    expect(off.data).toEqual({ id: ana.id, name: "Ana López", role_title: "Cajera", membership_id: null, active: false });

    const pin = await a.client.rpc("staff_set_pin", {
      p_org: a.orgId, p_branch: a.branchId, p_staff: ana.id, p_pin_hash: await hashClockPin(a.orgId, "5932"),
    });
    expect(pin.error, pin.error?.message).toBeNull();
    expect((pin.data as { id: string }).id).toBe(ana.id);
  });

  it("alta sin PIN, nombre vacío o de 81 caracteres, o con salto de línea: invalid", async () => {
    const hash = await hashClockPin(a.orgId, "771122");
    for (const args of [
      { p_name: "Sin PIN" },
      { p_name: "PIN corto", p_pin_hash: "corto" },
      { p_name: "   ", p_pin_hash: hash },
      { p_name: "x".repeat(81), p_pin_hash: hash },
      { p_name: "Ana\nLópez", p_pin_hash: hash },
      { p_name: "Ana", p_role_title: "y".repeat(61), p_pin_hash: hash },
    ]) {
      const res = await upsert(a.client, a, args);
      expect(res.error?.message, JSON.stringify(args)).toBe("invalid");
    }
  });

  it("PIN repetido en el mismo negocio es conflict y en otro negocio se acepta", async () => {
    await seedStaff(a, { name: "Beto", pin: "3141" });
    const again = await upsert(a.client, a, { p_name: "Carla", p_pin_hash: await hashClockPin(a.orgId, "3141") });
    expect(again.error?.message).toBe("conflict");
    expect(again.error?.code).toBe("P0001");
    const other = await upsert(b.client, b, { p_name: "Carla", p_pin_hash: await hashClockPin(b.orgId, "3141") });
    expect(other.error, other.error?.message).toBeNull();

    // Cambiar el PIN de otra persona al de Beto también choca.
    const dora = await seedStaff(a, { name: "Dora", pin: "2718" });
    const setPin = await a.client.rpc("staff_set_pin", {
      p_org: a.orgId, p_branch: a.branchId, p_staff: dora, p_pin_hash: await hashClockPin(a.orgId, "3141"),
    });
    expect(setPin.error?.message).toBe("conflict");
  });

  it("enlazar a una membresía ya enlazada es conflict; de otro negocio, invalid", async () => {
    const linked = await upsert(a.client, a, {
      p_name: "Gerente que checa",
      p_membership: managerA.membershipId,
      p_pin_hash: await hashClockPin(a.orgId, "8080"),
    });
    expect(linked.error, linked.error?.message).toBeNull();
    expect((linked.data as { membership_id: string }).membership_id).toBe(managerA.membershipId);

    const twice = await upsert(a.client, a, {
      p_name: "Otro", p_membership: managerA.membershipId, p_pin_hash: await hashClockPin(a.orgId, "8081"),
    });
    expect(twice.error?.message).toBe("conflict");

    const foreign = await upsert(a.client, a, {
      p_name: "Ajeno", p_membership: b.membershipId, p_pin_hash: await hashClockPin(a.orgId, "8082"),
    });
    expect(foreign.error?.message).toBe("invalid");

    // Membresía inactiva: invalid.
    const gone = await createOrgMember(a.orgId, "waiter");
    users.push(gone.userId);
    await pg.query("update public.memberships set active = false where id = $1", [gone.membershipId]);
    const inactive = await upsert(a.client, a, {
      p_name: "Inactivo", p_membership: gone.membershipId, p_pin_hash: await hashClockPin(a.orgId, "8083"),
    });
    expect(inactive.error?.message).toBe("invalid");
  });

  it("editar sin p_membership conserva el enlace; solo p_unlink lo quita", async () => {
    const linkedMember = await createOrgMember(a.orgId, "waiter");
    users.push(linkedMember.userId);
    const created = await upsert(a.client, a, {
      p_name: "Enlazada", p_membership: linkedMember.membershipId, p_pin_hash: await hashClockPin(a.orgId, "8090"),
    });
    expect(created.error, created.error?.message).toBeNull();
    const id = (created.data as { id: string }).id;

    // Editar nombre y puesto sin mandar el enlace no lo quita.
    const renamed = await upsert(a.client, a, { p_staff: id, p_name: "Enlazada Ruiz", p_role_title: "Mesera" });
    expect(renamed.error, renamed.error?.message).toBeNull();
    expect(renamed.data).toEqual({
      id, name: "Enlazada Ruiz", role_title: "Mesera", membership_id: linkedMember.membershipId, active: true,
    });
    // Mandar el mismo enlace tampoco cambia nada.
    const same = await upsert(a.client, a, { p_staff: id, p_name: "Enlazada Ruiz", p_membership: linkedMember.membershipId });
    expect(same.error, same.error?.message).toBeNull();
    expect((same.data as { membership_id: string }).membership_id).toBe(linkedMember.membershipId);
    // Enlace y p_unlink a la vez: invalid.
    const both = await upsert(a.client, a, {
      p_staff: id, p_name: "Enlazada Ruiz", p_membership: linkedMember.membershipId, p_unlink: true,
    });
    expect(both.error?.message).toBe("invalid");
    // Desenlazar explícitamente.
    const unlinked = await upsert(a.client, a, { p_staff: id, p_name: "Enlazada Ruiz", p_unlink: true });
    expect(unlinked.error, unlinked.error?.message).toBeNull();
    expect((unlinked.data as { membership_id: string | null }).membership_id).toBeNull();
    const row = await pg.query("select membership_id from public.staff_members where id = $1", [id]);
    expect(row.rows[0].membership_id).toBeNull();
  });

  it("cajero sin staff.manage: forbidden", async () => {
    const res = await upsert(cashierA.client, a, { p_name: "Eva", p_pin_hash: await hashClockPin(a.orgId, "6060") });
    expect(res.error?.code).toBe("42501");
    expect(res.error?.message).toBe("forbidden");
    const eva = await seedStaff(a, { name: "Eva", pin: "6061" });
    for (const [fn, args] of [
      ["staff_set_active", { p_staff: eva, p_active: false }],
      ["staff_set_pin", { p_staff: eva, p_pin_hash: await hashClockPin(a.orgId, "6062") }],
    ] as const) {
      const r = await cashierA.client.rpc(fn, { p_org: a.orgId, p_branch: a.branchId, ...args });
      expect(r.error?.message, fn).toBe("forbidden");
    }
    const row = await pg.query("select active from public.staff_members where id = $1", [eva]);
    expect(row.rows[0].active).toBe(true);
  });

  it("otro negocio: forbidden; persona de otra sucursal: not_found", async () => {
    const res = await upsert(a.client, b, { p_name: "Intrusa", p_pin_hash: await hashClockPin(b.orgId, "1357") });
    expect(res.error?.message).toBe("forbidden");
    const otherBranch = (
      await pg.query<{ id: string }>(
        "insert into public.branches (org_id, name) values ($1, 'Sucursal 2') returning id",
        [a.orgId],
      )
    ).rows[0].id;
    const fer = await seedStaff(a, { name: "Fer", pin: "2468", branchId: otherBranch });
    const r = await a.client.rpc("staff_set_active", {
      p_org: a.orgId, p_branch: a.branchId, p_staff: fer, p_active: false,
    });
    expect(r.error?.message).toBe("not_found");
    // Sucursal de otro negocio con el negocio propio: forbidden.
    const cross = await a.client.rpc("staff_set_active", {
      p_org: a.orgId, p_branch: b.branchId, p_staff: fer, p_active: false,
    });
    expect(cross.error?.message).toBe("forbidden");
  });
});

describe("privilegios de las tablas del reloj", () => {
  it("authenticated no lee clock_pin_hash (42501) ni escribe en staff_members, time_entries, attendance_settings ni clock_pin_failures", async () => {
    await seedStaff(a, { name: "Gil", pin: "9753" });
    for (const select of ["clock_pin_hash", "id,clock_pin_hash", "*"]) {
      const res = await a.client.from("staff_members").select(select).eq("org_id", a.orgId);
      expect(res.data, select).toBeNull();
      expect(res.error?.code, select).toBe("42501");
    }
    const byHash = await a.client.from("staff_members").select("id").eq("clock_pin_hash", "x");
    expect(byHash.error?.code).toBe("42501");
    // Las columnas permitidas sí se leen (el dueño tiene clock.view y staff.manage).
    const ok = await a.client.from("staff_members").select("id,name,active").eq("org_id", a.orgId);
    expect(ok.error, ok.error?.message).toBeNull();
    expect(ok.data!.length).toBeGreaterThan(0);

    const before = await pg.query(
      `select (select count(*) from public.staff_members where org_id = $1) as s,
              (select count(*) from public.time_entries where org_id = $1) as t,
              (select count(*) from public.attendance_settings where org_id = $1) as c,
              (select count(*) from public.clock_pin_failures where org_id = $1) as f`,
      [a.orgId],
    );
    const writes = [
      a.client.from("staff_members").insert({
        org_id: a.orgId, branch_id: a.branchId, name: "Hackeo", clock_pin_hash: "h".repeat(60),
      }),
      a.client.from("staff_members").update({ name: "Hackeo" }).eq("org_id", a.orgId),
      a.client.from("staff_members").delete().eq("org_id", a.orgId),
      a.client.from("time_entries").insert({
        org_id: a.orgId, branch_id: a.branchId, staff_id: randomUUID(), kind: "in",
        occurred_at: new Date().toISOString(), photo_status: "none", source: "pin", request_id: randomUUID(),
      }),
      a.client.from("time_entries").delete().eq("org_id", a.orgId),
      a.client.from("attendance_settings").insert({ org_id: a.orgId, branch_id: a.branchId }),
      a.client.from("attendance_settings").update({ late_tolerance_min: 99 }).eq("org_id", a.orgId),
      a.client.from("clock_pin_failures").insert({ org_id: a.orgId, branch_id: a.branchId }),
      a.client.from("clock_pin_failures").delete().eq("org_id", a.orgId),
    ];
    for (const [i, w] of writes.entries()) {
      const res = await w;
      expect(res.error?.code, `escritura ${i}: ${res.error?.message}`).toBe("42501");
    }
    const after = await pg.query(
      `select (select count(*) from public.staff_members where org_id = $1) as s,
              (select count(*) from public.time_entries where org_id = $1) as t,
              (select count(*) from public.attendance_settings where org_id = $1) as c,
              (select count(*) from public.clock_pin_failures where org_id = $1) as f`,
      [a.orgId],
    );
    expect(after.rows).toEqual(before.rows);
  });

  it("un mesero no ve time_entries ni staff_members (0 filas)", async () => {
    await seedStaff(a, { name: "Hugo", pin: "1928" });
    const r = await punch(a, "1928");
    expect((r.data as { status: string }).status).toBe("ok");
    for (const table of ["time_entries", "staff_members", "clock_pin_failures"]) {
      const res = await waiterA.client.from(table).select("id").eq("org_id", a.orgId);
      expect(res.error, `${table}: ${res.error?.message}`).toBeNull();
      expect(res.data, table).toEqual([]);
    }
    // El gerente (clock.view) sí ve las checadas; el cajero tampoco.
    const seen = await managerA.client.from("time_entries").select("id").eq("org_id", a.orgId);
    expect(seen.data!.length).toBeGreaterThan(0);
    const cashier = await cashierA.client.from("time_entries").select("id").eq("org_id", a.orgId);
    expect(cashier.data).toEqual([]);
  });

  it("la clave anónima no lee ninguna tabla del reloj", async () => {
    for (const table of ["staff_members", "time_entries", "attendance_settings", "clock_pin_failures"]) {
      const res = await anonClient().from(table).select("org_id").limit(1);
      expect(res.error?.code, table).toBe("42501");
    }
  });

  it("delete de staff_members falla también con service_role", async () => {
    const id = await seedStaff(a, { name: "Iris", pin: "5050" });
    const del = await adminClient().from("staff_members").delete().eq("id", id);
    expect(del.error).not.toBeNull();
    // Tampoco se muda de negocio, de sucursal ni cambia su fecha de alta.
    for (const change of [{ org_id: b.orgId }, { branch_id: b.branchId }, { created_at: "2001-01-01T00:00:00Z" }, { id: randomUUID() }]) {
      const up = await adminClient().from("staff_members").update(change).eq("id", id);
      expect(up.error, JSON.stringify(change)).not.toBeNull();
    }
    const row = await pg.query("select org_id, branch_id from public.staff_members where id = $1", [id]);
    expect(row.rows).toEqual([{ org_id: a.orgId, branch_id: a.branchId }]);
  });

  it("attendance_settings y clock_pin_failures no se borran ni se mudan, también con service_role", async () => {
    const db = adminClient();
    const ins = await db.from("attendance_settings").insert({ org_id: b.orgId, branch_id: b.branchId });
    expect(ins.error, ins.error?.message).toBeNull();
    expect((await db.from("attendance_settings").delete().eq("org_id", b.orgId)).error).not.toBeNull();
    expect(
      (await db.from("attendance_settings").update({ branch_id: a.branchId }).eq("org_id", b.orgId)).error,
    ).not.toBeNull();
    const f = await db.from("clock_pin_failures").insert({ org_id: b.orgId, branch_id: b.branchId });
    expect(f.error, f.error?.message).toBeNull();
    expect((await db.from("clock_pin_failures").delete().eq("org_id", b.orgId)).error).not.toBeNull();
    expect(
      (await db.from("clock_pin_failures").update({ created_at: "2001-01-01T00:00:00Z" }).eq("org_id", b.orgId)).error,
    ).not.toBeNull();
  });

  it("las funciones de servicio no son ejecutables por anon ni authenticated", async () => {
    const { rows } = await pg.query<{ fn: string; anon: boolean; auth: boolean; service: boolean }>(
      `select p.proname as fn,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as auth,
              has_function_privilege('service_role', p.oid, 'execute') as service
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace
          and p.proname in ('clock_punch', '_attendance_settings')
        order by 1`,
    );
    expect(rows).toEqual([
      { fn: "_attendance_settings", anon: false, auth: false, service: true },
      { fn: "clock_punch", anon: false, auth: false, service: true },
    ]);
  });

  it("_attendance_settings da los valores por omisión sin fila y la fila si existe", async () => {
    const db = adminClient();
    const branch = (
      await pg.query<{ id: string }>("insert into public.branches (org_id, name) values ($1, 'Reglas') returning id", [
        a.orgId,
      ])
    ).rows[0].id;
    const res = await db.rpc("_attendance_settings", { p_org: a.orgId, p_branch: branch });
    expect(res.error, res.error?.message).toBeNull();
    expect(res.data).toMatchObject({
      org_id: a.orgId,
      branch_id: branch,
      late_tolerance_min: 10,
      daily_hours_limit: 8,
      weekly_hours_limit: 48,
      early_clock_in_min: 30,
      stale_open_hours: 16,
      week_starts_on: 1,
      overtime_outside_shift: false,
    });
    await pg.query(
      "insert into public.attendance_settings (org_id, branch_id, stale_open_hours) values ($1, $2, 12)",
      [a.orgId, branch],
    );
    const own = await db.rpc("_attendance_settings", { p_org: a.orgId, p_branch: branch });
    expect((own.data as { stale_open_hours: number }).stale_open_hours).toBe(12);
  });

  it("el bucket clock-photos es privado, de 2 MB y solo WebP", async () => {
    const { rows } = await pg.query(
      "select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'clock-photos'",
    );
    expect(rows).toEqual([{ public: false, file_size_limit: "2097152", allowed_mime_types: ["image/webp"] }]);
    // Sin políticas: el dueño no sube ni lista nada por la API.
    const up = await a.client.storage
      .from("clock-photos")
      .upload(`${a.orgId}/${a.branchId}/${randomUUID()}.webp`, new Blob(["x"], { type: "image/webp" }));
    expect(up.error).not.toBeNull();
  });

});
