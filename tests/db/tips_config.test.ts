import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  adminClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { loadLocalEnv } from "./helpers/local-env";

/**
 * Bloque 3B, Tarea 1 (migración 0023): permiso `payment.take`, zona horaria de la
 * sucursal y configuración de propinas. Sesiones reales (PostgREST + RLS); el
 * administrador solo prepara y verifica. Los clientes solo LEEN las tablas nuevas:
 * toda escritura pasa por `set_tip_config` y `set_member_tip_area`.
 */

const env = loadLocalEnv();

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let waiter: OrgMember;
const orgIds: string[] = [];
const userIds: string[] = [];

const db = () => adminClient();

async function permsOf(orgId: string, role: string): Promise<string[]> {
  const { data, error } = await db()
    .from("role_permissions")
    .select("permission_key")
    .eq("org_id", orgId)
    .eq("role", role);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => r.permission_key as string).sort();
}

interface Area {
  id: string | null;
  name: string;
  share_bps: number;
  active: boolean;
}
interface TipConfig {
  mode: string;
  areas: { id: string; name: string; share_bps: number; sort_order: number; active: boolean }[];
}

const area = (name: string, share_bps: number, active = true, id: string | null = null): Area => ({
  id,
  name,
  share_bps,
  active,
});

function setConfig(client: SupabaseClient, org: string, mode: string, areas: unknown) {
  return client.rpc("set_tip_config", { p_org: org, p_mode: mode, p_areas: areas });
}

async function saveOk(org: OrgWithOwner, mode: string, areas: Area[]): Promise<TipConfig> {
  const res = await setConfig(org.client, org.orgId, mode, areas);
  if (res.error) throw new Error(`set_tip_config: ${res.error.message}`);
  return res.data as TipConfig;
}

/** Negocio nuevo sin configuración, con su dueño. */
async function freshOrg(label: string): Promise<OrgWithOwner> {
  const org = await createOrgWithOwner(`${label} ${randomUUID().slice(0, 8)}`);
  orgIds.push(org.orgId);
  userIds.push(org.userId);
  return org;
}

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Propinas A ${run}`);
  b = await createOrgWithOwner(`Propinas B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(manager.userId, cashier.userId, waiter.userId);
}, 60_000);

afterAll(async () => {
  await pg?.end();
  await cleanup(orgIds, userIds);
}, 60_000);

describe("permiso payment.take", () => {
  it("un negocio nuevo da payment.take a dueño, gerente y cajero, y no al mesero", async () => {
    expect(await permsOf(a.orgId, "owner")).toContain("payment.take");
    expect(await permsOf(a.orgId, "manager")).toContain("payment.take");
    expect(await permsOf(a.orgId, "cashier")).toEqual(["order.manage", "payment.take", "reward.redeem", "shift.manage"]);
    expect(await permsOf(a.orgId, "waiter")).toEqual(["order.manage"]);
    const has = async (u: { client: SupabaseClient }) =>
      (await u.client.rpc("has_permission", { p_org: a.orgId, p_key: "payment.take" })).data;
    expect(await has(a)).toBe(true);
    expect(await has(manager)).toBe(true);
    expect(await has(cashier)).toBe(true);
    expect(await has(waiter)).toBe(false);
  });

  it("el relleno es idempotente: repetir su insert con on conflict do nothing no duplica ni falla", async () => {
    const before = await permsOf(a.orgId, "cashier");
    await pg.query(
      `insert into public.role_permissions (org_id, role, permission_key)
       select o.id, g.role, 'payment.take'
         from public.orgs o
        cross join (values ('owner'::public.member_role), ('manager'::public.member_role), ('cashier'::public.member_role)) as g (role)
       where o.id = $1
       on conflict do nothing`,
      [a.orgId],
    );
    expect(await permsOf(a.orgId, "cashier")).toEqual(before);
    expect((await permsOf(a.orgId, "owner")).filter((k) => k === "payment.take")).toHaveLength(1);
  });

  it("el relleno no devuelve un permiso que un dueño quitó después (solo corre al nacer la clave)", async () => {
    const org = await freshOrg("Quitado");
    await pg.query(
      "delete from public.role_permissions where org_id = $1 and role = 'cashier' and permission_key = 'payment.take'",
      [org.orgId],
    );
    expect(await permsOf(org.orgId, "cashier")).not.toContain("payment.take");
  });
});

describe("zona horaria de la sucursal", () => {
  it("la sucursal nace con America/Cancun", async () => {
    const { data, error } = await a.client.from("branches").select("timezone").eq("id", a.branchId).single();
    expect(error).toBeNull();
    expect(data).toEqual({ timezone: "America/Cancun" });
  });

  it("ni el dueño puede cambiar timezone directamente (42501), ni al actualizar ni al insertar", async () => {
    const upd = await a.client.from("branches").update({ timezone: "UTC" }).eq("id", a.branchId).select();
    expect(upd.error?.code).toBe("42501");
    const ins = await a.client.from("branches").insert({ org_id: a.orgId, name: "Otra", timezone: "UTC" });
    expect(ins.error?.code).toBe("42501");
    const still = await db().from("branches").select("timezone").eq("id", a.branchId).single();
    expect(still.data).toEqual({ timezone: "America/Cancun" });
  });

  it("el dueño sigue pudiendo crear una sucursal sin timezone y renombrarla", async () => {
    const ins = await a.client
      .from("branches")
      .insert({ org_id: a.orgId, name: "Sucursal propia" })
      .select("id, timezone")
      .single<{ id: string; timezone: string }>();
    expect(ins.error).toBeNull();
    expect(ins.data?.timezone).toBe("America/Cancun");
    const ren = await a.client.from("branches").update({ name: "Renombrada" }).eq("id", ins.data!.id).select();
    expect(ren.error).toBeNull();
  });
});

describe("set_tip_config", () => {
  it("sin fila en tip_settings el modo es business", async () => {
    const org = await freshOrg("Sin config");
    const { data, error } = await org.client.from("tip_settings").select("mode").eq("org_id", org.orgId);
    expect(error).toBeNull();
    expect(data).toEqual([]); // equivale a 'business'
    const areas = await org.client.from("tip_areas").select("id").eq("org_id", org.orgId);
    expect(areas.data).toEqual([]);
  });

  it("el dueño guarda modo staff con Servicio 6000, Cocina 3000, Caja 1000", async () => {
    const org = await freshOrg("Staff ok");
    const cfg = await saveOk(org, "staff", [area("Servicio", 6000), area("Cocina", 3000), area("Caja", 1000)]);
    expect(cfg.mode).toBe("staff");
    expect(cfg.areas.map((x) => [x.name, x.share_bps, x.sort_order, x.active])).toEqual([
      ["Servicio", 6000, 1, true],
      ["Cocina", 3000, 2, true],
      ["Caja", 1000, 3, true],
    ]);
    const stored = await org.client.from("tip_settings").select("mode").eq("org_id", org.orgId).single();
    expect(stored.data).toEqual({ mode: "staff" });
    const rows = await org.client.from("tip_areas").select("name, share_bps").eq("org_id", org.orgId).order("sort_order");
    expect(rows.data).toEqual([
      { name: "Servicio", share_bps: 6000 },
      { name: "Cocina", share_bps: 3000 },
      { name: "Caja", share_bps: 1000 },
    ]);
  });

  it("staff con suma distinta de 10000 o sin áreas activas es invalid", async () => {
    const org = await freshOrg("Staff mal");
    for (const areas of [
      [area("Servicio", 6000), area("Cocina", 3000)],
      [area("Servicio", 6000), area("Cocina", 5000)],
      [],
      [area("Servicio", 10000, false)],
    ]) {
      const res = await setConfig(org.client, org.orgId, "staff", areas);
      expect(res.error?.message, JSON.stringify(areas)).toBe("invalid");
    }
    // Las inactivas no cuentan para la suma.
    const ok = await setConfig(org.client, org.orgId, "staff", [area("Servicio", 10000), area("Vieja", 5000, false)]);
    expect(ok.error).toBeNull();
    // Nada de lo rechazado dejó filas.
    const rows = await db().from("tip_areas").select("name").eq("org_id", org.orgId);
    expect(rows.data?.map((r) => r.name).sort()).toEqual(["Servicio", "Vieja"]);
  });

  it("business no exige que las áreas sumen nada", async () => {
    const org = await freshOrg("Business");
    const cfg = await saveOk(org, "business", [area("Servicio", 100), area("Cocina", 200)]);
    expect(cfg.mode).toBe("business");
    expect(cfg.areas).toHaveLength(2);
  });

  it("entradas mal formadas son invalid (modo, lista, nombre, porcentaje, ids)", async () => {
    const org = await freshOrg("Forma");
    const bad: [string, unknown][] = [
      ["otro", []],
      ["business", null],
      ["business", {}],
      ["business", [area("", 100)]],
      ["business", [area("   ", 100)]],
      ["business", [area("x".repeat(61), 100)]],
      ["business", [area("A", -1)]],
      ["business", [area("A", 10001)]],
      ["business", [area("A", 10.5)]],
      ["business", [{ id: null, name: "A", share_bps: "100", active: true }]],
      ["business", [{ id: null, name: "A", share_bps: 100 }]],
      ["business", [{ id: "no-es-uuid", name: "A", share_bps: 100, active: true }]],
      ["business", [area("A", 100), area("A", 100)]],
      ["business", Array.from({ length: 21 }, (_, i) => area(`Área ${i}`, 0))],
    ];
    for (const [mode, areas] of bad) {
      const res = await setConfig(org.client, org.orgId, mode, areas);
      expect(res.error?.message, JSON.stringify([mode, areas]).slice(0, 80)).toBe("invalid");
    }
    const none = await db().from("tip_areas").select("id").eq("org_id", org.orgId);
    expect(none.data).toEqual([]);
    // 20 áreas sí caben.
    const twenty = await setConfig(org.client, org.orgId, "business", Array.from({ length: 20 }, (_, i) => area(`Área ${i}`, 0)));
    expect(twenty.error).toBeNull();
  });

  it("omitir un área existente es invalid; desactivarla se guarda", async () => {
    const org = await freshOrg("Omitir");
    const first = await saveOk(org, "staff", [area("Servicio", 7000), area("Cocina", 3000)]);
    const [servicio, cocina] = first.areas;

    const omit = await setConfig(org.client, org.orgId, "staff", [area("Servicio", 10000, true, servicio.id)]);
    expect(omit.error?.message).toBe("invalid");
    // Seguía todo igual tras el rechazo.
    const rows = await db().from("tip_areas").select("id").eq("org_id", org.orgId);
    expect(rows.data).toHaveLength(2);

    const deactivated = await saveOk(org, "staff", [
      area("Servicio", 10000, true, servicio.id),
      area("Cocina", 3000, false, cocina.id),
    ]);
    expect(deactivated.areas.map((x) => [x.id, x.active, x.share_bps])).toEqual([
      [servicio.id, true, 10000],
      [cocina.id, false, 3000],
    ]);
  });

  it("un id de otro negocio o inexistente, o repetido, es invalid", async () => {
    const org = await freshOrg("Ids");
    const other = await freshOrg("Ids otro");
    const theirs = await saveOk(other, "business", [area("Ajena", 0)]);
    const mine = await saveOk(org, "business", [area("Mía", 0)]);
    const res1 = await setConfig(org.client, org.orgId, "business", [
      area("Mía", 0, true, mine.areas[0].id),
      area("Ajena", 0, true, theirs.areas[0].id),
    ]);
    expect(res1.error?.message).toBe("invalid");
    const res2 = await setConfig(org.client, org.orgId, "business", [
      area("Mía", 0, true, mine.areas[0].id),
      area("Fantasma", 0, true, randomUUID()),
    ]);
    expect(res2.error?.message).toBe("invalid");
    const res3 = await setConfig(org.client, org.orgId, "business", [
      area("Mía", 0, true, mine.areas[0].id),
      area("Mía 2", 0, true, mine.areas[0].id),
    ]);
    expect(res3.error?.message).toBe("invalid");
    // El área ajena sigue intacta.
    const still = await db().from("tip_areas").select("name").eq("id", theirs.areas[0].id).single();
    expect(still.data).toEqual({ name: "Ajena" });
  });

  it("renombrar, reordenar e intercambiar nombres entre áreas se guarda", async () => {
    const org = await freshOrg("Reordenar");
    const first = await saveOk(org, "business", [area("Uno", 5000), area("Dos", 5000)]);
    const [uno, dos] = first.areas;
    const swapped = await saveOk(org, "business", [
      area("Uno", 5000, true, dos.id),
      area("Dos", 5000, true, uno.id),
    ]);
    expect(swapped.areas.map((x) => [x.id, x.name, x.sort_order])).toEqual([
      [dos.id, "Uno", 1],
      [uno.id, "Dos", 2],
    ]);
  });

  it("dos áreas con el mismo nombre se rechazan (en la lista y contra la base)", async () => {
    const org = await freshOrg("Duplicado");
    const dup = await setConfig(org.client, org.orgId, "business", [area("Igual", 0), area("Igual", 0)]);
    expect(dup.error?.message).toBe("invalid");
    // Contra la base, con administrador: la unicidad por negocio vale aunque se evada la función.
    await saveOk(org, "business", [area("Única", 0)]);
    await expect(
      pg.query("insert into public.tip_areas (org_id, name, share_bps) values ($1, 'Única', 0)", [org.orgId]),
    ).rejects.toMatchObject({ code: "23505" });
    // El mismo nombre en otro negocio sí es válido.
    const other = await freshOrg("Duplicado otro");
    const ok = await setConfig(other.client, other.orgId, "business", [area("Única", 0)]);
    expect(ok.error).toBeNull();
  });

  it("un área no se borra ni cambia de negocio, ni siquiera con el administrador", async () => {
    const org = await freshOrg("Guardia");
    const cfg = await saveOk(org, "business", [area("Fija", 0)]);
    const id = cfg.areas[0].id;
    await expect(pg.query("delete from public.tip_areas where id = $1", [id])).rejects.toMatchObject({
      message: "conflict",
    });
    await expect(
      pg.query("update public.tip_areas set org_id = $1 where id = $2", [b.orgId, id]),
    ).rejects.toBeDefined();
    await expect(pg.query("delete from public.tip_settings where org_id = $1", [org.orgId])).rejects.toMatchObject({
      message: "conflict",
    });
    // Borrar el negocio sí las arrastra (cascada).
    const gone = await freshOrg("Guardia cascada");
    await saveOk(gone, "business", [area("Efímera", 0)]);
    const del = await db().from("orgs").delete().eq("id", gone.orgId);
    expect(del.error).toBeNull();
    const left = await pg.query("select 1 from public.tip_areas where org_id = $1", [gone.orgId]);
    expect(left.rowCount).toBe(0);
  });

  it("un gerente, un cajero y un mesero (sin settings.manage) reciben forbidden", async () => {
    for (const who of [manager, cashier, waiter]) {
      const res = await setConfig(who.client, a.orgId, "business", []);
      expect(res.error?.code).toBe("42501");
      expect(res.error?.message).toBe("forbidden");
    }
  });

  it("p_org de otro negocio es forbidden y no toca nada", async () => {
    const res = await setConfig(a.client, b.orgId, "business", [area("Intrusa", 0)]);
    expect(res.error?.code).toBe("42501");
    const rows = await db().from("tip_areas").select("id").eq("org_id", b.orgId);
    expect(rows.data).toEqual([]);
  });
});

describe("set_member_tip_area", () => {
  let org: OrgWithOwner;
  let waiterM: OrgMember;
  let areaId: string;
  let inactiveId: string;

  beforeAll(async () => {
    org = await freshOrg("Áreas de empleados");
    waiterM = await createOrgMember(org.orgId, "waiter");
    userIds.push(waiterM.userId);
    const cfg = await saveOk(org, "staff", [area("Servicio", 10000), area("Vieja", 0, false)]);
    areaId = cfg.areas.find((x) => x.name === "Servicio")!.id;
    inactiveId = cfg.areas.find((x) => x.name === "Vieja")!.id;
  }, 60_000);

  const assign = (client: SupabaseClient, orgId: string, membership: string, areaArg: string | null) =>
    client.rpc("set_member_tip_area", { p_org: orgId, p_membership: membership, p_area: areaArg });

  it("asigna un área a un empleado, la quita con null y se ve con su propia lectura", async () => {
    const set = await assign(org.client, org.orgId, waiterM.membershipId, areaId);
    expect(set.error).toBeNull();
    expect(set.data).toEqual({ membership_id: waiterM.membershipId, tip_area_id: areaId });
    const read = await org.client.from("memberships").select("tip_area_id").eq("id", waiterM.membershipId).single();
    expect(read.data).toEqual({ tip_area_id: areaId });

    const unset = await assign(org.client, org.orgId, waiterM.membershipId, null);
    expect(unset.error).toBeNull();
    expect(unset.data).toEqual({ membership_id: waiterM.membershipId, tip_area_id: null });
    const after = await org.client.from("memberships").select("tip_area_id").eq("id", waiterM.membershipId).single();
    expect(after.data).toEqual({ tip_area_id: null });
  });

  it("un área inactiva, de otro negocio o inexistente es invalid", async () => {
    const other = await freshOrg("Áreas ajenas");
    const theirs = await saveOk(other, "business", [area("Ajena", 0)]);
    for (const bad of [inactiveId, theirs.areas[0].id, randomUUID()]) {
      const res = await assign(org.client, org.orgId, waiterM.membershipId, bad);
      expect(res.error?.message, bad).toBe("invalid");
    }
    const read = await db().from("memberships").select("tip_area_id").eq("id", waiterM.membershipId).single();
    expect(read.data).toEqual({ tip_area_id: null });
  });

  it("una membresía de otro negocio o inexistente es not_found", async () => {
    const res1 = await assign(org.client, org.orgId, b.membershipId, areaId);
    expect(res1.error?.message).toBe("not_found");
    const res2 = await assign(org.client, org.orgId, randomUUID(), areaId);
    expect(res2.error?.message).toBe("not_found");
  });

  it("sin settings.manage es forbidden; con p_org ajeno también", async () => {
    const mgr = await createOrgMember(org.orgId, "manager");
    userIds.push(mgr.userId);
    const res = await assign(mgr.client, org.orgId, waiterM.membershipId, areaId);
    expect(res.error?.code).toBe("42501");
    const cross = await assign(org.client, a.orgId, a.membershipId, null);
    expect(cross.error?.code).toBe("42501");
  });

  it("la clave compuesta impide ligar un empleado al área de otro negocio, también con el administrador", async () => {
    const other = await freshOrg("Clave compuesta");
    const theirs = await saveOk(other, "business", [area("Ajena", 0)]);
    await expect(
      pg.query("update public.memberships set tip_area_id = $1 where id = $2", [theirs.areas[0].id, waiterM.membershipId]),
    ).rejects.toMatchObject({ code: "23503" });
  });
});

describe("escritura directa a las tablas de propinas", () => {
  it("falla con 42501 para el dueño (insert, update, delete)", async () => {
    const org = await freshOrg("Directo");
    const cfg = await saveOk(org, "business", [area("Directa", 0)]);
    const id = cfg.areas[0].id;
    const attempts = [
      await org.client.from("tip_settings").insert({ org_id: org.orgId, mode: "staff" }),
      await org.client.from("tip_settings").update({ mode: "staff" }).eq("org_id", org.orgId).select(),
      await org.client.from("tip_settings").delete().eq("org_id", org.orgId).select(),
      await org.client.from("tip_areas").insert({ org_id: org.orgId, name: "Directa 2", share_bps: 0 }),
      await org.client.from("tip_areas").update({ share_bps: 1 }).eq("id", id).select(),
      await org.client.from("tip_areas").delete().eq("id", id).select(),
      await org.client.from("memberships").update({ tip_area_id: id }).eq("id", org.membershipId).select(),
    ];
    for (const [i, r] of attempts.entries()) expect(r.error?.code, `intento ${i}`).toBe("42501");
    const still = await db().from("tip_areas").select("share_bps").eq("id", id).single();
    expect(still.data).toEqual({ share_bps: 0 });
  });

  it("un miembro raso lee la configuración de su negocio pero no la de otro", async () => {
    const cfg = await saveOk(a, "business", [area("Visible", 0)]);
    const own = await waiter.client.from("tip_areas").select("id").eq("org_id", a.orgId);
    expect(own.data?.map((r) => r.id)).toContain(cfg.areas[0].id);
    const foreign = await waiter.client.from("tip_areas").select("id").eq("org_id", b.orgId);
    expect(foreign.data).toEqual([]);
  });
});

describe("set_tip_config: limpieza atómica de áreas que quedan inactivas (0033)", () => {
  const areaOf = async (membership: string) =>
    (
      await db().from("memberships").select("tip_area_id").eq("id", membership).single<{ tip_area_id: string | null }>()
    ).data?.tip_area_id;
  const assignOk = async (org: OrgWithOwner, membership: string, areaId: string | null) => {
    const r = await org.client.rpc("set_member_tip_area", { p_org: org.orgId, p_membership: membership, p_area: areaId });
    if (r.error) throw new Error(`set_member_tip_area: ${r.error.message}`);
  };

  it("desactivar un área deja sin área a sus membresías activas E inactivas en la misma llamada; las de áreas activas no cambian", async () => {
    const org = await freshOrg("Limpieza");
    const live = await createOrgMember(org.orgId, "waiter");
    const gone = await createOrgMember(org.orgId, "cashier");
    const keep = await createOrgMember(org.orgId, "waiter");
    userIds.push(live.userId, gone.userId, keep.userId);
    const cfg = await saveOk(org, "staff", [area("Servicio", 6000), area("Cocina", 4000)]);
    const [servicio, cocina] = cfg.areas;
    await assignOk(org, live.membershipId, cocina.id);
    await assignOk(org, gone.membershipId, cocina.id);
    await assignOk(org, keep.membershipId, servicio.id);
    const off = await db().from("memberships").update({ active: false }).eq("id", gone.membershipId);
    expect(off.error).toBeNull();

    await saveOk(org, "staff", [area("Servicio", 10000, true, servicio.id), area("Cocina", 4000, false, cocina.id)]);
    expect(await areaOf(live.membershipId)).toBeNull();
    expect(await areaOf(gone.membershipId)).toBeNull();
    expect(await areaOf(keep.membershipId)).toBe(servicio.id);

    // Reactivar el área no revive asignaciones viejas, ni reactivar la membresía.
    await saveOk(org, "staff", [area("Servicio", 6000, true, servicio.id), area("Cocina", 4000, true, cocina.id)]);
    const on = await db().from("memberships").update({ active: true }).eq("id", gone.membershipId);
    expect(on.error).toBeNull();
    expect(await areaOf(live.membershipId)).toBeNull();
    expect(await areaOf(gone.membershipId)).toBeNull();
  });

  it("también limpia punteros a un área que ya estaba inactiva (sembrados con el administrador) y no toca otros negocios", async () => {
    const org = await freshOrg("Limpieza previa");
    const other = await freshOrg("Limpieza ajena");
    const m = await createOrgMember(org.orgId, "waiter");
    const theirs = await createOrgMember(other.orgId, "waiter");
    userIds.push(m.userId, theirs.userId);
    const cfg = await saveOk(org, "business", [area("Vieja", 0, false), area("Nueva", 0)]);
    const [vieja, nueva] = cfg.areas;
    const seeded = await db().from("memberships").update({ tip_area_id: vieja.id }).eq("id", m.membershipId);
    expect(seeded.error).toBeNull();
    const otherCfg = await saveOk(other, "business", [area("Suya", 0)]);
    await assignOk(other, theirs.membershipId, otherCfg.areas[0].id);

    await saveOk(org, "business", [area("Vieja", 0, false, vieja.id), area("Nueva", 0, true, nueva.id)]);
    expect(await areaOf(m.membershipId)).toBeNull();
    expect(await areaOf(theirs.membershipId)).toBe(otherCfg.areas[0].id);
  });

  it("un guardado rechazado no limpia nada", async () => {
    const org = await freshOrg("Limpieza rechazada");
    const m = await createOrgMember(org.orgId, "waiter");
    userIds.push(m.userId);
    const cfg = await saveOk(org, "staff", [area("Servicio", 6000), area("Cocina", 4000)]);
    const [servicio, cocina] = cfg.areas;
    await assignOk(org, m.membershipId, cocina.id);
    // Desactiva Cocina pero las activas no suman 10000: invalid.
    const bad = await setConfig(org.client, org.orgId, "staff", [
      area("Servicio", 6000, true, servicio.id),
      area("Cocina", 4000, false, cocina.id),
    ]);
    expect(bad.error?.message).toBe("invalid");
    expect(await areaOf(m.membershipId)).toBe(cocina.id);
    const still = await db().from("tip_areas").select("active").eq("id", cocina.id).single();
    expect(still.data).toEqual({ active: true });
  });

  it("es atómico: mientras espera el candado de una membresía nada se ve guardado, y si se cancela a la mitad no queda nada", async () => {
    const org = await freshOrg("Limpieza atómica");
    const m = await createOrgMember(org.orgId, "waiter");
    userIds.push(m.userId);
    const cfg = await saveOk(org, "staff", [area("Servicio", 6000), area("Cocina", 4000)]);
    const [servicio, cocina] = cfg.areas;
    await assignOk(org, m.membershipId, cocina.id);
    const deactivate = [area("Servicio", 10000, true, servicio.id), area("Cocina", 4000, false, cocina.id)];

    const holder = new Client({ connectionString: env.dbUrl });
    await holder.connect();
    try {
      const blockedPid = async (): Promise<number> => {
        for (let i = 0; i < 100; i++) {
          const r = await pg.query<{ pid: number }>(
            `select pid from pg_stat_activity
              where wait_event_type = 'Lock' and query ilike '%set_tip_config%' and pid <> pg_backend_pid()`,
          );
          if (r.rows.length > 0) return r.rows[0].pid;
          await new Promise((res) => setTimeout(res, 50));
        }
        throw new Error("set_tip_config no llegó a esperar el candado");
      };
      const stored = async () => ({
        area: (await db().from("tip_areas").select("active, share_bps").eq("id", cocina.id).single()).data,
        servicio: (await db().from("tip_areas").select("share_bps").eq("id", servicio.id).single()).data,
        member: await areaOf(m.membershipId),
      });
      const before = { area: { active: true, share_bps: 4000 }, servicio: { share_bps: 6000 }, member: cocina.id };

      // 1) Se cancela mientras espera: rollback completo.
      await holder.query("begin");
      await holder.query("select 1 from public.memberships where id = $1 for update", [m.membershipId]);
      // El constructor de supabase-js no envía nada hasta `then`: Promise.resolve lo dispara ya.
      const cancelled = Promise.resolve(setConfig(org.client, org.orgId, "staff", deactivate));
      const pid = await blockedPid();
      expect(await stored()).toEqual(before);
      await pg.query("select pg_cancel_backend($1)", [pid]);
      const res1 = await cancelled;
      expect(res1.error).not.toBeNull();
      await holder.query("rollback");
      expect(await stored()).toEqual(before);

      // 2) Espera y luego termina: área inactiva y membresía limpia a la vez.
      await holder.query("begin");
      await holder.query("select 1 from public.memberships where id = $1 for update", [m.membershipId]);
      const waiting = Promise.resolve(setConfig(org.client, org.orgId, "staff", deactivate));
      await blockedPid();
      expect(await stored()).toEqual(before);
      await holder.query("commit");
      const res2 = await waiting;
      expect(res2.error).toBeNull();
      expect(await stored()).toEqual({
        area: { active: false, share_bps: 4000 },
        servicio: { share_bps: 10000 },
        member: null,
      });
    } finally {
      await holder.query("rollback").catch(() => undefined);
      await holder.end();
    }
  }, 30_000);
});
