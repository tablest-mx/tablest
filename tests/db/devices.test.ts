import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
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
import { openStaffSession } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";

/**
 * Dispositivos (migración 0037): cada computadora vinculada como caja es una fila de
 * `devices`. La leen y renombran solo el dueño o gerente activo (con correo) de ese
 * negocio; crearla y borrarla es cosa del servidor. `device_exists` y `touch_device`
 * son solo del servidor.
 */

const env = loadLocalEnv();
const admin = adminClient();
let db: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let managerA: OrgMember;
let cashierA: OrgMember;
let waiterA: OrgMember;
/** Segunda sucursal de A. */
let branchA2: string;
const userIds: string[] = [];

async function insertDevice(
  org: { orgId: string; branchId: string; membershipId?: string },
  name: string,
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "insert into public.devices (org_id, branch_id, name, linked_by) values ($1, $2, $3, $4) returning id",
    [org.orgId, org.branchId, name, org.membershipId ?? null],
  );
  return rows[0].id;
}

async function deviceRow(id: string) {
  const { rows } = await db.query<{
    id: string;
    org_id: string;
    branch_id: string;
    name: string;
    linked_by: string | null;
    last_seen_at: Date | null;
  }>("select id, org_id, branch_id, name, linked_by, last_seen_at from public.devices where id = $1", [id]);
  return rows[0] ?? null;
}

/** Sesión real de una cuenta interna (PIN) ascendida a gerente después. */
async function pinManagerSession(org: OrgWithOwner): Promise<SupabaseClient> {
  const created = await createStaff(org.client, admin, {
    orgId: org.orgId,
    role: "cashier",
    displayName: "PIN gerente",
    pin: "73010",
  });
  if (!created.ok) throw new Error(created.error);
  await db.query("update public.memberships set role = 'manager' where id = $1", [created.membershipId]);
  const { rows } = await db.query<{ user_id: string }>("select user_id from public.memberships where id = $1", [
    created.membershipId,
  ]);
  userIds.push(rows[0].user_id);
  const session = anonClient();
  await openStaffSession(admin, session, rows[0].user_id);
  return session;
}

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Equipos A ${run}`);
  b = await createOrgWithOwner(`Equipos B ${run}`);
  userIds.push(a.userId, b.userId);
  managerA = await createOrgMember(a.orgId, "manager");
  cashierA = await createOrgMember(a.orgId, "cashier");
  waiterA = await createOrgMember(a.orgId, "waiter");
  userIds.push(managerA.userId, cashierA.userId, waiterA.userId);
  const { rows } = await db.query<{ id: string }>(
    "insert into public.branches (org_id, name) values ($1, 'Sucursal 2') returning id",
    [a.orgId],
  );
  branchA2 = rows[0].id;
}, 60_000);

afterAll(async () => {
  try {
    await cleanup(
      [a, b].filter(Boolean).map((o) => o.orgId),
      userIds,
    );
  } finally {
    await db?.end();
  }
}, 60_000);

describe("devices: lectura", () => {
  it("el dueño y el gerente con correo ven solo los equipos de su negocio", async () => {
    const devA = await insertDevice(a, "Caja 1");
    const devA2 = await insertDevice({ orgId: a.orgId, branchId: branchA2 }, "Caja 1");
    const devB = await insertDevice(b, "Caja 1");

    for (const client of [a.client, managerA.client]) {
      const { data, error } = await client.from("devices").select("id, org_id");
      expect(error).toBeNull();
      const ids = (data ?? []).map((r) => r.id);
      expect(ids).toEqual(expect.arrayContaining([devA, devA2]));
      expect(ids).not.toContain(devB);
      expect(new Set((data ?? []).map((r) => r.org_id))).toEqual(new Set([a.orgId]));
    }
    const { data: fromB } = await b.client.from("devices").select("id");
    expect((fromB ?? []).map((r) => r.id)).toEqual([devB]);
    // Pedirlos por id tampoco los muestra.
    const { data: direct } = await b.client.from("devices").select("id").eq("id", devA);
    expect(direct).toEqual([]);
  });

  it("cajero, mesero, cuenta interna (aunque sea gerente), sin sesión: no leen", async () => {
    await insertDevice(a, "Caja visible");
    const pinManager = await pinManagerSession(a);
    for (const client of [cashierA.client, waiterA.client, pinManager]) {
      const { data, error } = await client.from("devices").select("id").eq("org_id", a.orgId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    }
    const anon = await anonClient().from("devices").select("id");
    expect(anon.data).toBeNull();
    expect(anon.error?.code).toBe("42501");
  });

  it("un gerente desactivado ya no lee", async () => {
    const ex = await createOrgMember(a.orgId, "manager");
    userIds.push(ex.userId);
    await insertDevice(a, "Caja ex");
    const before = await ex.client.from("devices").select("id");
    expect((before.data ?? []).length).toBeGreaterThan(0);
    await db.query("update public.memberships set active = false where id = $1", [ex.membershipId]);
    const after = await ex.client.from("devices").select("id");
    expect(after.data).toEqual([]);
  });
});

describe("devices: escritura desde el cliente", () => {
  it("authenticated no puede insertar, ni siquiera el dueño en su negocio", async () => {
    const res = await a.client
      .from("devices")
      .insert({ org_id: a.orgId, branch_id: a.branchId, name: "Intrusa" });
    expect(res.error?.code).toBe("42501");
    const { rows } = await db.query("select 1 from public.devices where org_id = $1 and name = 'Intrusa'", [
      a.orgId,
    ]);
    expect(rows).toEqual([]);
  });

  it("authenticated no puede borrar, ni siquiera el dueño en su negocio", async () => {
    const id = await insertDevice(a, "Caja no borrable");
    const res = await a.client.from("devices").delete({ count: "exact" }).eq("id", id);
    expect(res.error?.code).toBe("42501");
    expect(await deviceRow(id)).not.toBeNull();
  });

  it("el dueño y el gerente renombran equipos de su negocio", async () => {
    const id = await insertDevice(a, "Caja a renombrar");
    const byOwner = await a.client.from("devices").update({ name: "Barra" }, { count: "exact" }).eq("id", id);
    expect(byOwner.error).toBeNull();
    expect(byOwner.count).toBe(1);
    expect((await deviceRow(id))?.name).toBe("Barra");
    const byManager = await managerA.client
      .from("devices")
      .update({ name: "Terraza" }, { count: "exact" })
      .eq("id", id);
    expect(byManager.count).toBe(1);
    expect((await deviceRow(id))?.name).toBe("Terraza");
  });

  it("el dueño de B no renombra un equipo de A (por id ajeno): nada cambia", async () => {
    const id = await insertDevice(a, "Caja de A");
    const res = await b.client.from("devices").update({ name: "Robada" }, { count: "exact" }).eq("id", id);
    expect(res.error).toBeNull();
    expect(res.count).toBe(0);
    expect((await deviceRow(id))?.name).toBe("Caja de A");
  });

  it("un cajero de A no renombra equipos de su negocio", async () => {
    const id = await insertDevice(a, "Caja del cajero");
    const res = await cashierA.client.from("devices").update({ name: "Mía" }, { count: "exact" }).eq("id", id);
    expect(res.count ?? 0).toBe(0);
    expect((await deviceRow(id))?.name).toBe("Caja del cajero");
  });

  it("solo el nombre es editable: ni negocio, ni sucursal, ni fechas, ni quién vinculó", async () => {
    const id = await insertDevice(a, "Caja fija");
    const before = await deviceRow(id);
    for (const patch of [
      { org_id: b.orgId },
      { branch_id: branchA2 },
      { last_seen_at: new Date().toISOString() },
      { linked_at: "2001-01-01T00:00:00Z" },
      { linked_by: managerA.membershipId },
    ]) {
      const res = await a.client.from("devices").update(patch).eq("id", id);
      expect(res.error?.code, JSON.stringify(patch)).toBe("42501");
    }
    expect(await deviceRow(id)).toEqual(before);
  });

  it("nombre: vacío, solo espacios o más de 60 caracteres no; 60 sí", async () => {
    const id = await insertDevice(a, "Caja nombre");
    for (const name of ["", "   ", "x".repeat(61)]) {
      const res = await a.client.from("devices").update({ name }).eq("id", id);
      expect(res.error?.code, JSON.stringify(name)).toBe("23514");
    }
    expect((await deviceRow(id))?.name).toBe("Caja nombre");
    const ok = await a.client.from("devices").update({ name: "x".repeat(60) }).eq("id", id);
    expect(ok.error).toBeNull();
    // Tampoco el servidor guarda un nombre inválido.
    await expect(insertDevice(a, "  ")).rejects.toMatchObject({ code: "23514" });
  });

  it("nombre: sin caracteres de control, de ancho cero ni de dirección de texto (0038)", async () => {
    const id = await insertDevice(a, "Caja limpia");
    for (const ch of ["\u0001", "\t", "\n", "\u001F", "\u007F", "​", "‏", "‪", "‮", "⁦", "⁩"]) {
      const res = await a.client.from("devices").update({ name: `Caja${ch}1` }).eq("id", id);
      expect(res.error?.code, ch.codePointAt(0)!.toString(16)).toBe("23514");
    }
    expect((await deviceRow(id))?.name).toBe("Caja limpia");
    await expect(insertDevice(a, "Caja ‮1")).rejects.toMatchObject({ code: "23514" });
    // Los vecinos de esos rangos sí valen.
    for (const name of ["Caja 1", "Caja‐1", "Barra – Norte", "Caja ☕"]) {
      const res = await a.client.from("devices").update({ name }).eq("id", id);
      expect(res.error, name).toBeNull();
    }
  });

  it("dos equipos pueden llamarse igual", async () => {
    await insertDevice(a, "Caja repetida");
    await expect(insertDevice(a, "Caja repetida")).resolves.toBeTypeOf("string");
  });
});

describe("devices: integridad (también para el servidor)", () => {
  it("la sucursal debe ser del mismo negocio", async () => {
    await expect(insertDevice({ orgId: a.orgId, branchId: b.branchId }, "Cruzada")).rejects.toMatchObject({
      code: "23503",
    });
  });

  it("quien vinculó debe ser una membresía del mismo negocio", async () => {
    await expect(
      insertDevice({ orgId: a.orgId, branchId: a.branchId, membershipId: b.membershipId }, "Cruzada"),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("un equipo no se muda de negocio ni de sucursal", async () => {
    const id = await insertDevice(a, "Caja quieta");
    await expect(
      db.query("update public.devices set branch_id = $1 where id = $2", [branchA2, id]),
    ).rejects.toMatchObject({ code: "P0001" });
    await expect(
      db.query("update public.devices set org_id = $1, branch_id = $2 where id = $3", [b.orgId, b.branchId, id]),
    ).rejects.toMatchObject({ code: "P0001" });
    expect((await deviceRow(id))?.branch_id).toBe(a.branchId);
  });

  it("si se borra la membresía de quien vinculó, el equipo queda y pierde el dato", async () => {
    const m = await createOrgMember(a.orgId, "manager");
    userIds.push(m.userId);
    const id = await insertDevice({ orgId: a.orgId, branchId: a.branchId, membershipId: m.membershipId }, "Caja huérfana");
    await db.query("delete from public.memberships where id = $1", [m.membershipId]);
    const row = await deviceRow(id);
    expect(row).not.toBeNull();
    expect(row?.linked_by).toBeNull();
  });
});

describe("device_exists", () => {
  it("verdadero solo con su negocio y su sucursal; falso tras borrar", async () => {
    const id = await insertDevice(a, "Caja existente");
    const exists = async (device: string, org: string, branch: string) => {
      const { data, error } = await admin.rpc("device_exists", { p_device: device, p_org: org, p_branch: branch });
      expect(error).toBeNull();
      return data;
    };
    expect(await exists(id, a.orgId, a.branchId)).toBe(true);
    expect(await exists(id, b.orgId, a.branchId)).toBe(false);
    expect(await exists(id, a.orgId, branchA2)).toBe(false);
    expect(await exists(id, b.orgId, b.branchId)).toBe(false);
    expect(await exists(randomUUID(), a.orgId, a.branchId)).toBe(false);
    await db.query("delete from public.devices where id = $1", [id]);
    expect(await exists(id, a.orgId, a.branchId)).toBe(false);
  });

  it("solo el servidor la ejecuta", async () => {
    const id = await insertDevice(a, "Caja privada");
    for (const client of [a.client, anonClient()]) {
      const res = await client.rpc("device_exists", { p_device: id, p_org: a.orgId, p_branch: a.branchId });
      expect(res.data).toBeNull();
      expect(res.error).not.toBeNull();
    }
  });
});

describe("touch_device", () => {
  it("anota la última vez en uso como máximo cada 10 minutos", async () => {
    const id = await insertDevice(a, "Caja en uso");
    expect((await deviceRow(id))?.last_seen_at).toBeNull();

    const touch = async () => {
      const { error } = await admin.rpc("touch_device", { p_device: id });
      expect(error).toBeNull();
    };
    await touch();
    const first = (await deviceRow(id))?.last_seen_at;
    expect(first).toBeInstanceOf(Date);

    // Dentro de 10 minutos no se mueve.
    await db.query("update public.devices set last_seen_at = now() - interval '9 minutes' where id = $1", [id]);
    const nine = (await deviceRow(id))?.last_seen_at;
    await touch();
    expect((await deviceRow(id))?.last_seen_at).toEqual(nine);

    // Pasados 10 minutos, sí.
    await db.query("update public.devices set last_seen_at = now() - interval '11 minutes' where id = $1", [id]);
    const eleven = (await deviceRow(id))!.last_seen_at!;
    await touch();
    const moved = (await deviceRow(id))!.last_seen_at!;
    expect(moved.getTime()).toBeGreaterThan(eleven.getTime());
  });

  it("con un id que no existe no hace nada ni falla", async () => {
    const { error } = await admin.rpc("touch_device", { p_device: randomUUID() });
    expect(error).toBeNull();
  });

  it("solo el servidor la ejecuta", async () => {
    const id = await insertDevice(a, "Caja sin tocar");
    for (const client of [a.client, anonClient()]) {
      const res = await client.rpc("touch_device", { p_device: id });
      expect(res.error).not.toBeNull();
    }
    expect((await deviceRow(id))?.last_seen_at).toBeNull();
  });
});

describe("access_log acepta los eventos de dispositivos", () => {
  it("device_removed y device_renamed", async () => {
    for (const event of ["device_linked", "device_unlinked", "device_removed", "device_renamed"]) {
      await db.query("insert into public.access_log (org_id, membership_id, event) values ($1, $2, $3)", [
        a.orgId,
        a.membershipId,
        event,
      ]);
    }
  });
});
