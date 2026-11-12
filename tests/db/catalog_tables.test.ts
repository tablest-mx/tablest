import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";

/**
 * Mesas del Catálogo (Bloque 3A, Tarea 8): servicio y acciones contra Supabase local con
 * sesiones reales. Crear, renombrar, ordenar y activar/desactivar; nunca borrar; solo con
 * `catalog.manage`.
 */

const sess = vi.hoisted(() => ({ session: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createServerClient: async () => sess.session }));
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import {
  createTable,
  listBranches,
  listTables,
  moveTable,
  setTableActive,
  updateTable,
  type CatalogCtx,
} from "@/lib/catalog/service-core";
import {
  createTableAction,
  moveTableAction,
  setTableActiveAction,
  updateTableAction,
} from "@/app/catalog/actions";

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: TestUser;
let branch2: string;
const orgIds: string[] = [];
const userIds: string[] = [];

const ctxOf = (o: OrgWithOwner): CatalogCtx => ({ db: o.client, orgId: o.orgId });
function data<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(`esperaba ok, llegó ${r.error}`);
  return r.data;
}

beforeAll(async () => {
  a = await createOrgWithOwner("Mesas A");
  b = await createOrgWithOwner("Mesas B");
  cashier = await createUser("cashier");
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId, cashier.userId);
  const m = await adminClient()
    .from("memberships")
    .insert({ org_id: a.orgId, user_id: cashier.userId, role: "cashier", display_name: "Caja" });
  if (m.error) throw new Error(m.error.message);
  const br = await adminClient()
    .from("branches")
    .insert({ org_id: a.orgId, name: "Segunda" })
    .select("id")
    .single<{ id: string }>();
  if (br.error) throw new Error(br.error.message);
  branch2 = br.data.id;
}, 60_000);

afterAll(async () => {
  await cleanup(orgIds, userIds);
}, 60_000);

beforeEach(() => {
  sess.session = a.client;
});

describe("servicio de mesas", () => {
  it("crea con orden consecutivo, renombra, ordena y desactiva; lista también las inactivas", async () => {
    const c = ctxOf(a);
    const t1 = data(await createTable(c, a.branchId, { name: "  Mesa 1 " }));
    const t2 = data(await createTable(c, a.branchId, { name: "Mesa 2" }));
    const t3 = data(await createTable(c, a.branchId, { name: "Mesa 3" }));
    expect(t1.name).toBe("Mesa 1");
    expect([t1.sort_order, t2.sort_order, t3.sort_order]).toEqual([0, 1, 2]);
    expect(t1.active).toBe(true);

    expect(data(await updateTable(c, a.branchId, t1.id, { name: "Barra 1" })).name).toBe("Barra 1");

    expect((await moveTable(c, a.branchId, t3.id, "up")).ok).toBe(true);
    let names = data(await listTables(c, a.branchId)).map((t) => t.name);
    expect(names).toEqual(["Barra 1", "Mesa 3", "Mesa 2"]);
    // En el extremo no pasa nada.
    expect((await moveTable(c, a.branchId, t1.id, "up")).ok).toBe(true);
    names = data(await listTables(c, a.branchId)).map((t) => t.name);
    expect(names).toEqual(["Barra 1", "Mesa 3", "Mesa 2"]);

    expect(data(await setTableActive(c, a.branchId, t2.id, false)).active).toBe(false);
    const all = data(await listTables(c, a.branchId));
    expect(all).toHaveLength(3);
    expect(all.find((t) => t.id === t2.id)?.active).toBe(false);
  });

  it("nombre repetido en la misma sucursal es conflict; en otra sucursal sí se puede", async () => {
    const c = ctxOf(a);
    data(await createTable(c, a.branchId, { name: "Terraza" }));
    expect(await createTable(c, a.branchId, { name: "Terraza" })).toEqual({ ok: false, error: "conflict" });
    expect((await createTable(c, branch2, { name: "Terraza" })).ok).toBe(true);
    const other = data(await createTable(c, a.branchId, { name: "Patio" }));
    expect(await updateTable(c, a.branchId, other.id, { name: "Terraza" })).toEqual({
      ok: false,
      error: "conflict",
    });
  });

  it("las listas de dos sucursales no se mezclan ni se renumeran entre sí", async () => {
    const c = ctxOf(a);
    const x = data(await createTable(c, branch2, { name: "Solo 2" }));
    expect(data(await listTables(c, a.branchId)).some((t) => t.id === x.id)).toBe(false);
    expect(data(await listTables(c, branch2)).map((t) => t.id)).toContain(x.id);
    expect(await moveTable(c, a.branchId, x.id, "up")).toEqual({ ok: false, error: "not_found" });
  });

  it("valida entradas", async () => {
    const c = ctxOf(a);
    const bad = { ok: false, error: "invalid" };
    expect(await createTable(c, a.branchId, { name: "   " })).toEqual(bad);
    expect(await createTable(c, a.branchId, { name: "x".repeat(121) })).toEqual(bad);
    expect(await createTable(c, "no-uuid", { name: "Z" })).toEqual(bad);
    expect(await updateTable(c, a.branchId, "no-uuid", { name: "Z" })).toEqual(bad);
    expect(await updateTable(c, a.branchId, crypto.randomUUID(), {})).toEqual(bad);
    expect(await setTableActive(c, a.branchId, crypto.randomUUID(), "si" as unknown as boolean)).toEqual(bad);
    expect(await moveTable(c, a.branchId, crypto.randomUUID(), "left" as unknown as "up")).toEqual(bad);
    expect(await updateTable(c, a.branchId, crypto.randomUUID(), { name: "Z" })).toEqual({
      ok: false,
      error: "not_found",
    });
  });

  it("una sucursal de otro negocio no se puede usar", async () => {
    const r = await createTable(ctxOf(a), b.branchId, { name: "Intrusa" });
    expect(r.ok).toBe(false);
    const { data: rows } = await adminClient().from("dining_tables").select("id").eq("name", "Intrusa");
    expect(rows ?? []).toHaveLength(0);
  });

  it("el otro negocio no ve ni toca estas mesas", async () => {
    const t = data(await createTable(ctxOf(a), a.branchId, { name: "Privada" }));
    const cb = ctxOf(b);
    expect(data(await listTables(cb, a.branchId))).toEqual([]);
    expect(await updateTable(cb, a.branchId, t.id, { name: "Robada" })).toEqual({ ok: false, error: "not_found" });
    expect(await setTableActive(cb, a.branchId, t.id, false)).toEqual({ ok: false, error: "not_found" });
    const { data: row } = await adminClient().from("dining_tables").select("name, active").eq("id", t.id).single();
    expect(row).toEqual({ name: "Privada", active: true });
  });

  it("nunca se borra: el cliente no tiene privilegio de DELETE", async () => {
    const t = data(await createTable(ctxOf(a), a.branchId, { name: "Fija" }));
    const del = await a.client.from("dining_tables").delete().eq("id", t.id).select("id");
    expect(del.error).not.toBeNull();
    const { data: row } = await adminClient().from("dining_tables").select("id").eq("id", t.id);
    expect(row).toHaveLength(1);
  });
});

describe("sucursales", () => {
  it("lista solo las del negocio, por nombre", async () => {
    const mine = data(await listBranches(ctxOf(a)));
    expect(mine.map((x) => x.id).sort()).toEqual([a.branchId, branch2].sort());
    expect(data(await listBranches(ctxOf(b))).map((x) => x.id)).toEqual([b.branchId]);
  });
});

describe("un cajero no administra mesas", () => {
  it("servicio y acciones lo niegan y no cambian nada", async () => {
    const t = data(await createTable(ctxOf(a), a.branchId, { name: "Del dueño" }));
    const c = { db: cashier.client, orgId: a.orgId };
    expect(await createTable(c, a.branchId, { name: "Del cajero" })).toEqual({ ok: false, error: "forbidden" });
    expect((await updateTable(c, a.branchId, t.id, { name: "Cambiada" })).ok).toBe(false);
    expect((await setTableActive(c, a.branchId, t.id, false)).ok).toBe(false);

    sess.session = cashier.client;
    expect(await createTableAction(a.branchId, { name: "Otra" })).toEqual({ ok: false, error: "forbidden" });
    expect(await updateTableAction(a.branchId, t.id, { name: "Otra" })).toEqual({ ok: false, error: "forbidden" });
    expect(await setTableActiveAction(a.branchId, t.id, false)).toEqual({ ok: false, error: "forbidden" });
    expect(await moveTableAction(a.branchId, t.id, "up")).toEqual({ ok: false, error: "forbidden" });

    const { data: row } = await adminClient().from("dining_tables").select("name, active").eq("id", t.id).single();
    expect(row).toEqual({ name: "Del dueño", active: true });
    const { data: none } = await adminClient().from("dining_tables").select("id").in("name", ["Del cajero", "Otra"]);
    expect(none ?? []).toHaveLength(0);
  });
});

describe("acciones de mesas", () => {
  it("el dueño crea, renombra, desactiva y ordena; valida antes de tocar la base", async () => {
    const created = await createTableAction(a.branchId, { name: "Acción 1" });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const id = (created.data as { id: string }).id;
    expect((await updateTableAction(a.branchId, id, { name: "Acción 1b" })).ok).toBe(true);
    expect((await setTableActiveAction(a.branchId, id, false)).ok).toBe(true);
    expect((await moveTableAction(a.branchId, id, "down")).ok).toBe(true);
    const bad = { ok: false, error: "invalid" };
    expect(await createTableAction("no-uuid", { name: "x" })).toEqual(bad);
    expect(await createTableAction(a.branchId, "texto")).toEqual(bad);
    expect(await createTableAction(a.branchId, { name: 5 })).toEqual(bad);
    expect(await updateTableAction(a.branchId, id, { name: "" })).toEqual(bad);
    expect(await setTableActiveAction(a.branchId, id, "true")).toEqual(bad);
    expect(await moveTableAction(a.branchId, id, "sideways")).toEqual(bad);
  });
});
