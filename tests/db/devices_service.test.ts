import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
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

/**
 * Capa de servidor de Dispositivos (src/lib/auth/devices.ts) y las acciones de la caja que
 * la usan (vincular, desvincular, desbloqueo con PIN), contra Supabase local con sesiones
 * reales. Lo único simulado: el almacén de cookies de la petición, `redirect` y de dónde
 * sale la sesión del servidor.
 */

const req = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  session: null as unknown,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (req.jar.has(name) ? { name, value: req.jar.get(name)! } : undefined),
    getAll: () => [...req.jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => void req.jar.set(name, value),
    delete: (name: string) => void req.jar.delete(name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
vi.mock("@/lib/supabase/server", async () => {
  const { adminClient: admin } = await import("./helpers");
  return { createServerClient: async () => req.session, createAdminClient: () => admin() };
});

import { DEVICE_COOKIE, signDevice, verifyDevice } from "@/lib/auth/device";
import {
  createDevice,
  defaultDeviceName,
  listDevices,
  removeDevice,
  renameDevice,
} from "@/lib/auth/devices";
import { readDevice, touchDevice } from "@/lib/auth/session";
import { createStaff } from "@/lib/auth/staff";
import { linkDeviceAction, unlinkDeviceAction } from "@/app/caja/link/actions";
import { unlockWithPin } from "@/app/caja/unlock/actions";

const env = loadLocalEnv();
const admin = adminClient();
let db: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let managerA: OrgMember;
let cashierA: OrgMember;
let branchA2: string;
const userIds: string[] = [];

/** Otra sesión real del dueño de A (vincular cierra la sesión que usa). */
async function freshOwnerSession(org: OrgWithOwner): Promise<SupabaseClient> {
  const client = createClient(env.url, env.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signInWithPassword({ email: org.email, password: org.password });
  if (error) throw new Error(error.message);
  return client;
}

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

async function expectRedirect(p: Promise<unknown>, to: string): Promise<void> {
  await expect(p).rejects.toThrow(`REDIRECT:${to}`);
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

async function lastEvent(orgId: string, event: string) {
  const { rows } = await db.query<{ actor_membership_id: string | null; detail: string | null }>(
    "select actor_membership_id, detail from public.access_log where org_id = $1 and event = $2 order by created_at desc limit 1",
    [orgId, event],
  );
  return rows[0] ?? null;
}

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Servicio equipos A ${run}`);
  b = await createOrgWithOwner(`Servicio equipos B ${run}`);
  userIds.push(a.userId, b.userId);
  managerA = await createOrgMember(a.orgId, "manager");
  cashierA = await createOrgMember(a.orgId, "cashier");
  userIds.push(managerA.userId, cashierA.userId);
  const { rows } = await db.query<{ id: string }>(
    "insert into public.branches (org_id, name) values ($1, 'Terraza') returning id",
    [a.orgId],
  );
  branchA2 = rows[0].id;
}, 60_000);

afterAll(async () => {
  try {
    const orgIds = [a, b].filter(Boolean).map((o) => o.orgId);
    const { rows } = await db.query<{ id: string }>(
      "select id from auth.users where raw_app_meta_data ->> 'org_id' = any($1)",
      [orgIds],
    );
    await cleanup(orgIds, [...userIds, ...rows.map((r) => r.id)]);
  } finally {
    await db?.end();
  }
}, 60_000);

beforeEach(() => {
  req.jar.clear();
  req.session = null;
});

describe("vincular", () => {
  it("crea la fila con el nombre del formulario y deja una cookie v2 que readDevice acepta", async () => {
    req.session = await freshOwnerSession(a);
    await expectRedirect(
      linkDeviceAction({}, form({ target: `${a.orgId}:${a.branchId}`, name: "  Barra principal  " })),
      "/caja/unlock",
    );
    const link = verifyDevice(req.jar.get(DEVICE_COOKIE));
    expect(link).toMatchObject({ orgId: a.orgId, branchId: a.branchId });
    const row = await deviceRow(link!.deviceId);
    expect(row).toMatchObject({ org_id: a.orgId, branch_id: a.branchId, name: "Barra principal", linked_by: a.membershipId });
    expect(await readDevice()).toEqual(link);
    expect(await lastEvent(a.orgId, "device_linked")).toEqual({
      actor_membership_id: a.membershipId,
      detail: `${link!.deviceId} Barra principal`,
    });
  });

  it("sin campo de nombre usa 'Caja N' con el menor N libre de esa sucursal", async () => {
    await createDevice(admin, { orgId: a.orgId, branchId: branchA2, membershipId: a.membershipId, name: "Caja 1" });
    await createDevice(admin, { orgId: a.orgId, branchId: branchA2, membershipId: a.membershipId, name: "caja 3" });
    req.session = await freshOwnerSession(a);
    await expectRedirect(linkDeviceAction({}, form({ target: `${a.orgId}:${branchA2}` })), "/caja/unlock");
    const link = verifyDevice(req.jar.get(DEVICE_COOKIE))!;
    expect((await deviceRow(link.deviceId))?.name).toBe("Caja 2");
  });

  it("nombre vacío, solo espacios o de 61 caracteres: error y no crea nada", async () => {
    req.session = await freshOwnerSession(a);
    const before = (await db.query("select count(*)::int as n from public.devices where org_id = $1", [a.orgId])).rows[0].n;
    for (const name of ["", "   ", "x".repeat(61)]) {
      expect(await linkDeviceAction({}, form({ target: `${a.orgId}:${a.branchId}`, name }))).toEqual({ error: "name" });
    }
    const after = (await db.query("select count(*)::int as n from public.devices where org_id = $1", [a.orgId])).rows[0].n;
    expect(after).toBe(before);
    expect(req.jar.has(DEVICE_COOKIE)).toBe(false);
  });

  it("quien no administra no vincula ni crea filas", async () => {
    req.session = cashierA.client;
    // Solo los negocios de esta prueba: otras suites corren en paralelo.
    const count = async () =>
      (await db.query("select count(*)::int as n from public.devices where org_id = any($1)", [[a.orgId, b.orgId]]))
        .rows[0].n;
    const before = await count();
    expect(await linkDeviceAction({}, form({ target: `${a.orgId}:${a.branchId}`, name: "Caja" }))).toEqual({
      error: "forbidden",
    });
    req.session = await freshOwnerSession(b);
    expect(await linkDeviceAction({}, form({ target: `${a.orgId}:${a.branchId}`, name: "Caja" }))).toEqual({
      error: "forbidden",
    });
    expect(await count()).toBe(before);
  });

  it("volver a vincular la misma computadora reemplaza su fila anterior (no deja equipos fantasma)", async () => {
    const old = await createDevice(admin, {
      orgId: a.orgId,
      branchId: a.branchId,
      membershipId: a.membershipId,
      name: "Vieja",
    });
    req.jar.set(DEVICE_COOKIE, signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId: old.id }));
    req.session = await freshOwnerSession(a);
    await expectRedirect(
      linkDeviceAction({}, form({ target: `${a.orgId}:${branchA2}`, name: "Nueva" })),
      "/caja/unlock",
    );
    expect(await deviceRow(old.id)).toBeNull();
    const link = verifyDevice(req.jar.get(DEVICE_COOKIE))!;
    expect(link.deviceId).not.toBe(old.id);
    expect((await deviceRow(link.deviceId))?.name).toBe("Nueva");
    expect((await lastEvent(a.orgId, "device_unlinked"))?.detail).toBe(`${old.id} Vieja`);
    expect((await lastEvent(a.orgId, "device_linked"))?.detail).toBe(`${link.deviceId} Nueva`);
  });

  it("doble envío simultáneo al re-vincular: una sola fila nueva, sin huérfanas", async () => {
    const old = await createDevice(admin, {
      orgId: a.orgId,
      branchId: a.branchId,
      membershipId: a.membershipId,
      name: "Antes del doble",
    });
    req.jar.set(DEVICE_COOKIE, signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId: old.id }));
    req.session = await freshOwnerSession(a);
    const results = await Promise.allSettled([
      linkDeviceAction({}, form({ target: `${a.orgId}:${branchA2}`, name: "Doble" })),
      linkDeviceAction({}, form({ target: `${a.orgId}:${branchA2}`, name: "Doble" })),
    ]);
    // Al menos una terminó vinculando (redirige a la pantalla de PIN).
    expect(results.some((r) => r.status === "rejected" && String(r.reason).includes("REDIRECT:/caja/unlock"))).toBe(
      true,
    );
    expect(await deviceRow(old.id)).toBeNull();
    const { rows } = await db.query<{ id: string }>(
      "select id from public.devices where org_id = $1 and branch_id = $2 and name = 'Doble'",
      [a.orgId, branchA2],
    );
    expect(rows).toHaveLength(1);
    expect(verifyDevice(req.jar.get(DEVICE_COOKIE))?.deviceId).toBe(rows[0].id);
  });

  it("segundo envío con la cookie vieja cuando el primero ya reemplazó el equipo: no crea otra fila (determinista)", async () => {
    const old = await createDevice(admin, {
      orgId: a.orgId,
      branchId: a.branchId,
      membershipId: a.membershipId,
      name: "Antes del reenvío",
    });
    const oldCookie = signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId: old.id });
    req.jar.set(DEVICE_COOKIE, oldCookie);
    req.session = await freshOwnerSession(a);
    await expectRedirect(
      linkDeviceAction({}, form({ target: `${a.orgId}:${branchA2}`, name: "Reenvío" })),
      "/caja/unlock",
    );
    const firstCookie = req.jar.get(DEVICE_COOKIE);
    // El segundo envío salió del mismo navegador con la cookie vieja (la fila ya no existe).
    req.jar.set(DEVICE_COOKIE, oldCookie);
    req.session = await freshOwnerSession(a);
    await expectRedirect(
      linkDeviceAction({}, form({ target: `${a.orgId}:${branchA2}`, name: "Reenvío" })),
      "/caja/unlock",
    );
    const { rows } = await db.query<{ id: string }>(
      "select id from public.devices where org_id = $1 and branch_id = $2 and name = 'Reenvío'",
      [a.orgId, branchA2],
    );
    expect(rows).toHaveLength(1);
    expect(verifyDevice(firstCookie)?.deviceId).toBe(rows[0].id);
  });

  it("re-vincular con una cookie cuya fila borró un administrador sí crea el equipo nuevo", async () => {
    const gone = await createDevice(admin, {
      orgId: a.orgId,
      branchId: a.branchId,
      membershipId: a.membershipId,
      name: "Borrada a mano",
    });
    await admin.from("devices").delete().eq("id", gone.id);
    req.jar.set(DEVICE_COOKIE, signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId: gone.id }));
    req.session = await freshOwnerSession(a);
    await expectRedirect(
      linkDeviceAction({}, form({ target: `${a.orgId}:${a.branchId}`, name: "Tras borrar" })),
      "/caja/unlock",
    );
    const { rows } = await db.query<{ id: string }>(
      "select id from public.devices where org_id = $1 and name = 'Tras borrar'",
      [a.orgId],
    );
    expect(rows).toHaveLength(1);
  });

  it("una computadora vinculada a un negocio que quien vincula no administra: esa fila se queda (no hay autoridad para borrarla)", async () => {
    const foreign = await createDevice(admin, {
      orgId: b.orgId,
      branchId: b.branchId,
      membershipId: b.membershipId,
      name: "De B",
    });
    req.jar.set(DEVICE_COOKIE, signDevice({ orgId: b.orgId, branchId: b.branchId, deviceId: foreign.id }));
    req.session = await freshOwnerSession(a);
    await expectRedirect(
      linkDeviceAction({}, form({ target: `${a.orgId}:${a.branchId}`, name: "Ahora de A" })),
      "/caja/unlock",
    );
    expect(await deviceRow(foreign.id)).not.toBeNull();
    expect(verifyDevice(req.jar.get(DEVICE_COOKIE))?.orgId).toBe(a.orgId);
  });

  it("dos equipos pueden llamarse igual", async () => {
    const one = await createDevice(admin, { orgId: a.orgId, branchId: a.branchId, membershipId: a.membershipId, name: "Gemela" });
    const two = await createDevice(admin, { orgId: a.orgId, branchId: a.branchId, membershipId: a.membershipId, name: "Gemela" });
    expect(one.id).not.toBe(two.id);
  });

  it("createDevice no guarda un nombre inválido ni una sucursal de otro negocio", async () => {
    await expect(
      createDevice(admin, { orgId: a.orgId, branchId: a.branchId, membershipId: a.membershipId, name: "  " }),
    ).rejects.toThrow();
    await expect(
      createDevice(admin, { orgId: a.orgId, branchId: b.branchId, membershipId: a.membershipId, name: "Cruzada" }),
    ).rejects.toThrow();
  });
});

describe("lista", () => {
  it("el dueño y el gerente ven sus equipos con sucursal y quién vinculó; nadie más", async () => {
    const dev = await createDevice(admin, {
      orgId: a.orgId,
      branchId: branchA2,
      membershipId: managerA.membershipId,
      name: "Para la lista",
    });
    const devB = await createDevice(admin, { orgId: b.orgId, branchId: b.branchId, membershipId: b.membershipId, name: "De B" });
    for (const client of [a.client, managerA.client]) {
      const rows = await listDevices(client, a.orgId);
      const row = rows.find((r) => r.id === dev.id);
      expect(row).toMatchObject({
        id: dev.id,
        name: "Para la lista",
        branchId: branchA2,
        branchName: "Terraza",
        linkedByName: "manager de prueba",
        lastSeenAt: null,
      });
      expect(typeof row!.linkedAt).toBe("string");
      expect(rows.map((r) => r.id)).not.toContain(devB.id);
    }
    expect(await listDevices(b.client, a.orgId)).toEqual([]);
    expect(await listDevices(cashierA.client, a.orgId)).toEqual([]);
    expect(await listDevices(anonClient(), a.orgId)).toEqual([]);
    expect(await listDevices(a.client, "no-es-uuid")).toEqual([]);
  });
});

describe("renombrar", () => {
  it("el dueño renombra (recortando) y queda en la bitácora", async () => {
    const dev = await createDevice(admin, { orgId: a.orgId, branchId: a.branchId, membershipId: a.membershipId, name: "Antes" });
    expect(await renameDevice(a.client, a.orgId, dev.id, "  Después  ")).toBe("ok");
    expect((await deviceRow(dev.id))?.name).toBe("Después");
    expect(await lastEvent(a.orgId, "device_renamed")).toEqual({
      actor_membership_id: a.membershipId,
      detail: `${dev.id} Después`,
    });
    expect(await renameDevice(managerA.client, a.orgId, dev.id, "Por gerente")).toBe("ok");
  });

  it("nombre inválido: invalid y nada cambia", async () => {
    const dev = await createDevice(admin, { orgId: a.orgId, branchId: a.branchId, membershipId: a.membershipId, name: "Fijo" });
    for (const name of ["", "   ", "x".repeat(61), null as unknown as string]) {
      expect(await renameDevice(a.client, a.orgId, dev.id, name)).toBe("invalid");
    }
    expect((await deviceRow(dev.id))?.name).toBe("Fijo");
  });

  it("dueño de B con el id de un equipo de A: nada cambia", async () => {
    const dev = await createDevice(admin, { orgId: a.orgId, branchId: a.branchId, membershipId: a.membershipId, name: "De A" });
    // En su propio negocio el id no existe.
    expect(await renameDevice(b.client, b.orgId, dev.id, "Robada")).toBe("not_found");
    // Diciendo que es del negocio A: no administra A.
    expect(await renameDevice(b.client, a.orgId, dev.id, "Robada")).toBe("forbidden");
    expect((await deviceRow(dev.id))?.name).toBe("De A");
  });

  it("empleado: forbidden; id inexistente o mal formado: not_found", async () => {
    const dev = await createDevice(admin, { orgId: a.orgId, branchId: a.branchId, membershipId: a.membershipId, name: "Quieta" });
    expect(await renameDevice(cashierA.client, a.orgId, dev.id, "Mía")).toBe("forbidden");
    expect(await renameDevice(anonClient(), a.orgId, dev.id, "Mía")).toBe("forbidden");
    expect(await renameDevice(a.client, a.orgId, randomUUID(), "Nada")).toBe("not_found");
    expect(await renameDevice(a.client, a.orgId, "x", "Nada")).toBe("not_found");
    expect((await deviceRow(dev.id))?.name).toBe("Quieta");
  });
});

describe("eliminar", () => {
  it("dueño de B con el id de un equipo de A: not_found / forbidden y el equipo sigue", async () => {
    const dev = await createDevice(admin, { orgId: a.orgId, branchId: a.branchId, membershipId: a.membershipId, name: "No me borres" });
    expect(await removeDevice(b.client, admin, b.orgId, dev.id)).toBe("not_found");
    expect(await removeDevice(b.client, admin, a.orgId, dev.id)).toBe("forbidden");
    expect(await deviceRow(dev.id)).not.toBeNull();
  });

  it("empleado: forbidden; id inexistente: not_found", async () => {
    const dev = await createDevice(admin, { orgId: a.orgId, branchId: a.branchId, membershipId: a.membershipId, name: "Del cajero" });
    expect(await removeDevice(cashierA.client, admin, a.orgId, dev.id)).toBe("forbidden");
    expect(await removeDevice(anonClient(), admin, a.orgId, dev.id)).toBe("forbidden");
    expect(await removeDevice(a.client, admin, a.orgId, randomUUID())).toBe("not_found");
    expect(await removeDevice(a.client, admin, a.orgId, "x")).toBe("not_found");
    expect(await deviceRow(dev.id)).not.toBeNull();
  });

  it("tras eliminar, la cookie del equipo deja de valer: no hay vínculo ni PIN", async () => {
    const created = await createStaff(a.client, admin, {
      orgId: a.orgId,
      role: "cashier",
      displayName: "Cajera PIN",
      pin: "74110",
    });
    if (!created.ok) throw new Error(created.error);
    const dev = await createDevice(admin, { orgId: a.orgId, branchId: a.branchId, membershipId: a.membershipId, name: "Perdida" });
    req.jar.set(DEVICE_COOKIE, signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId: dev.id }));
    expect(await readDevice()).not.toBeNull();

    expect(await removeDevice(managerA.client, admin, a.orgId, dev.id)).toBe("ok");
    expect(await deviceRow(dev.id)).toBeNull();
    expect(await lastEvent(a.orgId, "device_removed")).toMatchObject({
      actor_membership_id: managerA.membershipId,
      detail: `${dev.id} Perdida`,
    });

    expect(await readDevice()).toBeNull();
    req.session = anonClient();
    expect(await unlockWithPin(created.membershipId, "74110")).toEqual({ ok: false, reason: "invalid" });
    // Ni se abrió una sesión.
    const { data } = await (req.session as SupabaseClient).auth.getUser();
    expect(data.user).toBeNull();
    // Eliminarlo otra vez: ya no existe.
    expect(await removeDevice(a.client, admin, a.orgId, dev.id)).toBe("not_found");
  });
});

describe("desvincular desde la propia computadora", () => {
  it("borra su fila y su cookie y queda en la bitácora", async () => {
    const dev = await createDevice(admin, { orgId: a.orgId, branchId: a.branchId, membershipId: a.membershipId, name: "Me voy" });
    req.jar.set(DEVICE_COOKIE, signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId: dev.id }));
    req.session = a.client;
    await expectRedirect(unlinkDeviceAction(), "/caja/link");
    expect(await deviceRow(dev.id)).toBeNull();
    expect(req.jar.has(DEVICE_COOKIE)).toBe(false);
    expect(await lastEvent(a.orgId, "device_unlinked")).toEqual({
      actor_membership_id: a.membershipId,
      detail: `${dev.id} Me voy`,
    });
  });

  it("un empleado no desvincula: fila y cookie se quedan", async () => {
    const dev = await createDevice(admin, { orgId: a.orgId, branchId: a.branchId, membershipId: a.membershipId, name: "Me quedo" });
    const cookie = signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId: dev.id });
    req.jar.set(DEVICE_COOKIE, cookie);
    req.session = cashierA.client;
    await expectRedirect(unlinkDeviceAction(), "/caja/link");
    expect(await deviceRow(dev.id)).not.toBeNull();
    expect(req.jar.get(DEVICE_COOKIE)).toBe(cookie);
  });
});

describe("última vez en uso", () => {
  it("el desbloqueo con PIN la anota, como máximo cada 10 minutos", async () => {
    const created = await createStaff(a.client, admin, {
      orgId: a.orgId,
      role: "cashier",
      displayName: "Cajero en uso",
      pin: "74220",
    });
    if (!created.ok) throw new Error(created.error);
    const dev = await createDevice(admin, { orgId: a.orgId, branchId: a.branchId, membershipId: a.membershipId, name: "En uso" });
    req.jar.set(DEVICE_COOKIE, signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId: dev.id }));

    // PIN incorrecto: no cuenta como uso.
    req.session = anonClient();
    expect((await unlockWithPin(created.membershipId, "0000")).ok).toBe(false);
    expect((await deviceRow(dev.id))?.last_seen_at).toBeNull();

    req.session = anonClient();
    expect(await unlockWithPin(created.membershipId, "74220")).toEqual({ ok: true, home: "/caja" });
    const first = (await deviceRow(dev.id))!.last_seen_at!;
    expect(first).toBeInstanceOf(Date);

    // Dentro de 10 minutos no se mueve.
    await db.query("update public.devices set last_seen_at = now() - interval '5 minutes' where id = $1", [dev.id]);
    const five = (await deviceRow(dev.id))!.last_seen_at!;
    await touchDevice(dev.id);
    expect((await deviceRow(dev.id))!.last_seen_at).toEqual(five);

    // Pasados 10 minutos, sí.
    await db.query("update public.devices set last_seen_at = now() - interval '11 minutes' where id = $1", [dev.id]);
    const eleven = (await deviceRow(dev.id))!.last_seen_at!;
    await touchDevice(dev.id);
    expect((await deviceRow(dev.id))!.last_seen_at!.getTime()).toBeGreaterThan(eleven.getTime());
  });
});

describe("defaultDeviceName con los equipos de la base", () => {
  it("no repite un nombre existente de la sucursal", async () => {
    const { rows } = await db.query<{ name: string }>("select name from public.devices where branch_id = $1", [branchA2]);
    const name = defaultDeviceName(rows.map((r) => r.name));
    expect(rows.map((r) => r.name.toLowerCase())).not.toContain(name.toLowerCase());
  });
});
