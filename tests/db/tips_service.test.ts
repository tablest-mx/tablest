import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";

/**
 * Configuración de propinas (Bloque 3B, Tarea 9) contra Supabase local con sesiones reales:
 * servicio y acciones de servidor. Lo único simulado es de dónde salen la sesión y la cookie.
 */

const sess = vi.hoisted(() => ({ session: null as unknown }));
vi.mock("@/lib/supabase/server", async () => {
  const { adminClient: admin } = await import("./helpers");
  return { createServerClient: async () => sess.session, createAdminClient: () => admin() };
});
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => null }));
const revalidate = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));

import {
  getTipConfig,
  listTipMembers,
  setMemberTipArea,
  setTipConfig,
  type TipCtx,
} from "@/lib/orders/tips";
import { setMemberTipAreaAction, setTipConfigAction } from "@/app/settings/tips/actions";

let a: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
const orgIds: string[] = [];
const userIds: string[] = [];

const ownerCtx = (): TipCtx => ({ db: a.client, orgId: a.orgId });
const area = (name: string, shareBps: number, active = true, id: string | null = null) => ({
  id,
  name,
  shareBps,
  active,
});

beforeAll(async () => {
  a = await createOrgWithOwner(`Propinas servicio ${Date.now()}`);
  orgIds.push(a.orgId);
  userIds.push(a.userId);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  userIds.push(manager.userId, cashier.userId);
});

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

describe("servicio de propinas", () => {
  it("sin configuración: modo negocio y sin áreas", async () => {
    const r = await getTipConfig(ownerCtx());
    expect(r).toEqual({ ok: true, data: { mode: "business", areas: [] } });
  });

  it("el dueño guarda y relee la configuración con el orden de la lista", async () => {
    const saved = await setTipConfig(ownerCtx(), "staff", [
      area("Cocina", 6000),
      area("Salón", 3000),
      area("Barra", 1000),
    ]);
    expect(saved.ok).toBe(true);
    const read = await getTipConfig(ownerCtx());
    expect(read.ok && read.data.mode).toBe("staff");
    expect(read.ok && read.data.areas.map((x) => [x.name, x.share_bps, x.sort_order])).toEqual([
      ["Cocina", 6000, 1],
      ["Salón", 3000, 2],
      ["Barra", 1000, 3],
    ]);
  });

  it("un gerente y un cajero reciben forbidden al guardar y al asignar", async () => {
    for (const m of [manager, cashier]) {
      const r = await setTipConfig({ db: m.client, orgId: a.orgId }, "business", []);
      expect(r).toEqual({ ok: false, error: "forbidden" });
      const s = await setMemberTipArea({ db: m.client, orgId: a.orgId }, m.membershipId, null);
      expect(s).toEqual({ ok: false, error: "forbidden" });
    }
  });

  it("asigna y quita área a un empleado, y lista las membresías activas", async () => {
    const cfg = await getTipConfig(ownerCtx());
    if (!cfg.ok) throw new Error("config");
    const cocina = cfg.data.areas.find((x) => x.name === "Cocina")!;
    const set = await setMemberTipArea(ownerCtx(), cashier.membershipId, cocina.id);
    expect(set).toEqual({
      ok: true,
      data: { membership_id: cashier.membershipId, tip_area_id: cocina.id },
    });
    let members = await listTipMembers(ownerCtx());
    if (!members.ok) throw new Error("members");
    expect(members.data.find((m) => m.membership_id === cashier.membershipId)).toMatchObject({
      role: "cashier",
      tip_area_id: cocina.id,
    });
    expect(members.data.length).toBe(3);
    const cleared = await setMemberTipArea(ownerCtx(), cashier.membershipId, null);
    expect(cleared.ok).toBe(true);
    members = await listTipMembers(ownerCtx());
    if (!members.ok) throw new Error("members");
    expect(members.data.find((m) => m.membership_id === cashier.membershipId)?.tip_area_id).toBeNull();
  });

  it("desactivar un área limpia el área de sus empleados al guardar", async () => {
    const cfg = await getTipConfig(ownerCtx());
    if (!cfg.ok) throw new Error("config");
    const [cocina, salon, barra] = cfg.data.areas;
    expect((await setMemberTipArea(ownerCtx(), manager.membershipId, barra.id)).ok).toBe(true);
    expect((await setMemberTipArea(ownerCtx(), cashier.membershipId, cocina.id)).ok).toBe(true);
    const r = await setTipConfig(ownerCtx(), "staff", [
      area("Cocina", 6000, true, cocina.id),
      area("Salón", 4000, true, salon.id),
      area("Barra", 1000, false, barra.id),
    ]);
    expect(r.ok && r.data.areas.map((x) => x.active)).toEqual([true, true, false]);
    const members = await listTipMembers(ownerCtx());
    if (!members.ok) throw new Error("members");
    const by = (id: string) => members.data.find((m) => m.membership_id === id)!;
    expect(by(manager.membershipId).tip_area_id).toBeNull();
    expect(by(cashier.membershipId).tip_area_id).toBe(cocina.id);
    // El área inactiva no se puede asignar.
    expect(await setMemberTipArea(ownerCtx(), manager.membershipId, barra.id)).toEqual({
      ok: false,
      error: "invalid",
    });
  });

  it("guardar es UNA sola llamada a la base (sin lecturas ni limpieza en TS) y limpia también membresías inactivas", async () => {
    const cfg = await getTipConfig(ownerCtx());
    if (!cfg.ok) throw new Error("config");
    const [cocina, salon, barra] = cfg.data.areas;
    // Reactiva Barra y le asigna al gerente; luego el gerente se da de baja.
    const on = await setTipConfig(ownerCtx(), "staff", [
      area("Cocina", 6000, true, cocina.id),
      area("Salón", 3000, true, salon.id),
      area("Barra", 1000, true, barra.id),
    ]);
    expect(on.ok).toBe(true);
    expect((await setMemberTipArea(ownerCtx(), manager.membershipId, barra.id)).ok).toBe(true);
    const { adminClient } = await import("./helpers");
    expect((await adminClient().from("memberships").update({ active: false }).eq("id", manager.membershipId)).error).toBeNull();
    try {
      const calls: string[] = [];
      const spy = new Proxy(a.client, {
        get(target, prop, receiver) {
          const v = Reflect.get(target, prop, receiver);
          if (prop === "rpc" || prop === "from") {
            return (...args: unknown[]) => {
              calls.push(`${String(prop)}:${String(args[0])}`);
              return (v as (...x: unknown[]) => unknown).apply(target, args);
            };
          }
          return v;
        },
      });
      const r = await setTipConfig({ db: spy, orgId: a.orgId }, "staff", [
        area("Cocina", 6000, true, cocina.id),
        area("Salón", 4000, true, salon.id),
        area("Barra", 1000, false, barra.id),
      ]);
      expect(r.ok).toBe(true);
      expect(calls).toEqual(["rpc:set_tip_config"]);
      const row = await adminClient().from("memberships").select("tip_area_id").eq("id", manager.membershipId).single();
      expect(row.data).toEqual({ tip_area_id: null });
    } finally {
      await adminClient().from("memberships").update({ active: true }).eq("id", manager.membershipId);
    }
  });

  it("una lista que omite un área existente es invalid (las áreas no se borran)", async () => {
    const cfg = await getTipConfig(ownerCtx());
    if (!cfg.ok) throw new Error("config");
    const [cocina] = cfg.data.areas;
    const r = await setTipConfig(ownerCtx(), "business", [area("Cocina", 6000, true, cocina.id)]);
    expect(r).toEqual({ ok: false, error: "invalid" });
  });
});

describe("acciones de propinas", () => {
  it("el dueño guarda por la acción; el negocio sale de la sesión y no hay revalidatePath", async () => {
    sess.session = a.client;
    const cfg = await getTipConfig(ownerCtx());
    if (!cfg.ok) throw new Error("config");
    const [cocina, salon, barra] = cfg.data.areas;
    const r = await setTipConfigAction({
      mode: "staff",
      areas: [
        area("Cocina", 5000, true, cocina.id),
        area("Salón", 5000, true, salon.id),
        area("Barra", 0, false, barra.id),
      ],
    });
    expect(r.ok && r.data.areas.map((x) => x.share_bps)).toEqual([5000, 5000, 0]);
    const m = await setMemberTipAreaAction({ membershipId: cashier.membershipId, areaId: salon.id });
    expect(m).toEqual({
      ok: true,
      data: { membership_id: cashier.membershipId, tip_area_id: salon.id },
    });
    expect(revalidate).not.toHaveBeenCalled();
  });

  it("un gerente recibe forbidden en las dos acciones", async () => {
    sess.session = manager.client;
    expect(await setTipConfigAction({ mode: "business", areas: [] })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(
      await setMemberTipAreaAction({ membershipId: cashier.membershipId, areaId: null }),
    ).toEqual({ ok: false, error: "forbidden" });
  });

  it("entrada mal formada es invalid sin llegar a la base", async () => {
    sess.session = a.client;
    const bad: unknown[] = [
      null,
      "x",
      { mode: "otro", areas: [] },
      { mode: "business" },
      { mode: "business", areas: Array.from({ length: 21 }, (_, i) => area(`A${i}`, 0)) },
      { mode: "business", areas: [{ id: "no-uuid", name: "A", shareBps: 0, active: true }] },
      { mode: "business", areas: [{ id: null, name: "A", shareBps: 1.5, active: true }] },
      { mode: "business", areas: [{ id: null, name: "A", shareBps: 10001, active: true }] },
      { mode: "business", areas: [{ id: null, name: "A", shareBps: 0, active: "si" }] },
      { mode: "staff", areas: [area("A", 9000)] },
      { mode: "business", areas: [area("A", 0), area("a", 0)] },
    ];
    for (const input of bad) {
      expect(await setTipConfigAction(input)).toEqual({ ok: false, error: "invalid" });
    }
    for (const input of [
      null,
      {},
      { membershipId: "x", areaId: null },
      { membershipId: cashier.membershipId },
      { membershipId: cashier.membershipId, areaId: "x" },
    ]) {
      expect(await setMemberTipAreaAction(input)).toEqual({ ok: false, error: "invalid" });
    }
  });

  it("sin sesión: unauthenticated", async () => {
    sess.session = anonClient();
    expect(
      await setMemberTipAreaAction({ membershipId: cashier.membershipId, areaId: null }),
    ).toEqual({ ok: false, error: "unauthenticated" });
  });
});
