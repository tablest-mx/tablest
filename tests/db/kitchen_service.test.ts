import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, cleanup, createOrgMember, createOrgWithOwner, type OrgMember, type OrgWithOwner } from "./helpers";
import { addOk, freshOrder, seedKitchenCatalog, type FreshOrder, type KitchenCatalog } from "./helpers/orders";
import { getKitchenMode, saveKitchenMode } from "@/lib/kitchen/config";
import { listKitchenBoard, setKitchenRoundStatus, type KitchenStatus } from "@/lib/kitchen/service";

/**
 * Pantalla de cocina, Tarea 4: servicio de cocina contra la base local (modalidad, tablero y
 * cambio de estado), con los errores de la base traducidos a `OrderResult` como el resto de la app.
 */

let a: OrgWithOwner;
let b: OrgWithOwner;
let cook: OrgMember;
let cookB: OrgMember;
let cashier: OrgMember;
let manager: OrgMember;
let cat: KitchenCatalog;
const userIds: string[] = [];
const WORDS = { takeout: "Para llevar", tableFallback: "Mesa" };

const ctx = (db: SupabaseClient, orgId: string, branchId: string) => ({ db, orgId, branchId });

async function sent(org: OrgWithOwner = a): Promise<FreshOrder> {
  const o = await freshOrder(org);
  await addOk(org.orgId, org.client, o, cat.quesadilla, 2, [cat.rajas, cat.crema], "sin cebolla");
  const v = await addOk(org.orgId, org.client, o, cat.bebida, 1, []);
  await addOk(org.orgId, org.client, o, cat.bebida, 1, []);
  const res = await org.client.rpc("send_to_kitchen", { p_org: org.orgId, p_order: o.orderId, p_expected_version: o.version });
  if (res.error) throw new Error(`send_to_kitchen: ${res.error.message}`);
  o.version = (res.data as { version: number }).version;
  // Anular una bebida ya enviada (el dueño tiene sale.cancel): queda tachada en la tarjeta.
  const voided = await org.client.rpc("void_item", {
    p_org: org.orgId,
    p_order: o.orderId,
    p_item: v.item_id,
    p_expected_version: o.version,
    p_reason: "Se equivocó el mesero",
    p_authorization: null,
  });
  if (voided.error) throw new Error(`void_item: ${voided.error.message}`);
  o.version = (voided.data as { version: number }).version;
  return o;
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Servicio cocina A ${run}`);
  b = await createOrgWithOwner(`Servicio cocina B ${run}`);
  cook = await createOrgMember(a.orgId, "cook");
  cookB = await createOrgMember(b.orgId, "cook");
  cashier = await createOrgMember(a.orgId, "cashier");
  manager = await createOrgMember(a.orgId, "manager");
  userIds.push(a.userId, b.userId, cook.userId, cookB.userId, cashier.userId, manager.userId);
  cat = await seedKitchenCatalog(a.orgId);
}, 60_000);

afterAll(async () => {
  await cleanup([a?.orgId, b?.orgId].filter(Boolean) as string[], userIds);
}, 60_000);

describe("modalidad (getKitchenMode / saveKitchenMode)", () => {
  it("sin fila: printer, para cualquier miembro activo", async () => {
    for (const db of [a.client, cook.client, cashier.client]) {
      expect(await getKitchenMode({ db, orgId: a.orgId })).toEqual({ ok: true, data: "printer" });
    }
  });

  it("dueño y gerente la cambian; cajero y cocina no", async () => {
    expect(await saveKitchenMode({ db: a.client, orgId: a.orgId }, "screen")).toEqual({ ok: true, data: "screen" });
    expect(await getKitchenMode({ db: cashier.client, orgId: a.orgId })).toEqual({ ok: true, data: "screen" });
    expect(await saveKitchenMode({ db: manager.client, orgId: a.orgId }, "printer")).toEqual({ ok: true, data: "printer" });
    expect(await saveKitchenMode({ db: cashier.client, orgId: a.orgId }, "screen")).toEqual({ ok: false, error: "forbidden" });
    expect(await saveKitchenMode({ db: cook.client, orgId: a.orgId }, "screen")).toEqual({ ok: false, error: "forbidden" });
    expect(await getKitchenMode({ db: a.client, orgId: a.orgId })).toEqual({ ok: true, data: "printer" });
  });

  it("modo inválido: invalid sin llegar a la base", async () => {
    const spy = vi.spyOn(a.client, "rpc");
    try {
      for (const bad of ["tablet", "", null, 3, "Screen"]) {
        expect(await saveKitchenMode({ db: a.client, orgId: a.orgId }, bad)).toEqual({ ok: false, error: "invalid" });
      }
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("otro negocio: no la lee ni la cambia", async () => {
    expect(await getKitchenMode({ db: b.client, orgId: a.orgId })).toEqual({ ok: false, error: "forbidden" });
    expect(await saveKitchenMode({ db: b.client, orgId: a.orgId }, "screen")).toEqual({ ok: false, error: "forbidden" });
    // Con fila en A, B tampoco la ve.
    await saveKitchenMode({ db: a.client, orgId: a.orgId }, "screen");
    expect(await getKitchenMode({ db: b.client, orgId: a.orgId })).toEqual({ ok: false, error: "forbidden" });
  });
});

describe("tablero y estados (modalidad screen)", () => {
  beforeAll(async () => {
    const r = await saveKitchenMode({ db: a.client, orgId: a.orgId }, "screen");
    if (!r.ok) throw new Error(r.error);
  });

  // Opciones en el orden de la comanda de la base; este catálogo no tiene secciones.
  it("la cocina ve la tarjeta con etiqueta traducida, opciones, nota y línea anulada, sin precios", async () => {
    const o = await sent();
    const res = await listKitchenBoard(ctx(cook.client, a.orgId, o.branch), WORDS);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data).toHaveLength(1);
    const c = res.data[0];
    expect(c).toMatchObject({ orderId: o.orderId, round: 1, status: "new", version: 0, readyAt: null });
    expect(c.label).toMatch(/^Para llevar \d+$/);
    expect(c.lines).toEqual([
      { name: "Quesadilla", qty: 2, note: "sin cebolla", options: ["Crema", "Rajas con crema"], voided: false },
      { name: "Agua de horchata", qty: 1, note: null, options: [], voided: true },
      { name: "Agua de horchata", qty: 1, note: null, options: [], voided: false },
    ]);
    expect(JSON.stringify(res.data)).not.toMatch(/cents|price/);
    // En inglés, la misma etiqueta con la palabra traducida.
    const en = await listKitchenBoard(ctx(cook.client, a.orgId, o.branch), { takeout: "Takeout", tableFallback: "Table" });
    expect(en.ok && en.data[0].label).toMatch(/^Takeout \d+$/);
  });

  it("dueño y gerente también ven el tablero; el cajero no (sin kitchen.manage); otro negocio no", async () => {
    const o = await sent();
    for (const db of [a.client, manager.client]) {
      const r = await listKitchenBoard(ctx(db, a.orgId, o.branch), WORDS);
      expect(r.ok && r.data.length).toBe(1);
    }
    expect(await listKitchenBoard(ctx(cashier.client, a.orgId, o.branch), WORDS)).toEqual({ ok: false, error: "forbidden" });
    expect(await listKitchenBoard(ctx(cookB.client, a.orgId, o.branch), WORDS)).toEqual({ ok: false, error: "forbidden" });
    // La cocina de B con su negocio pero la sucursal de A: forbidden.
    expect(await listKitchenBoard(ctx(cookB.client, b.orgId, o.branch), WORDS)).toEqual({ ok: false, error: "forbidden" });
  });

  it("cambia de estado con versión; deshacer; stale con versión vieja; idempotente", async () => {
    const o = await sent();
    const k = ctx(cook.client, a.orgId, o.branch);
    const go = (status: KitchenStatus, expectedVersion: number) =>
      setKitchenRoundStatus(k, { orderId: o.orderId, round: 1, status, expectedVersion });
    expect(await go("preparing", 0)).toEqual({ ok: true, data: { status: "preparing", version: 1 } });
    // La otra tablet pulsa lo mismo con la versión vieja: mismo resultado, sin error.
    expect(await go("preparing", 0)).toEqual({ ok: true, data: { status: "preparing", version: 1 } });
    // Otro estado con versión vieja: stale.
    expect(await go("ready", 0)).toEqual({ ok: false, error: "stale" });
    expect(await go("ready", 1)).toEqual({ ok: true, data: { status: "ready", version: 2 } });
    const board = await listKitchenBoard(k, WORDS);
    expect(board.ok && board.data[0].status).toBe("ready");
    expect(board.ok && typeof board.data[0].readyAt).toBe("string");
    // Saltos no permitidos: conflict.
    expect(await go("new", 2)).toEqual({ ok: false, error: "conflict" });
    expect(await go("preparing", 2)).toEqual({ ok: true, data: { status: "preparing", version: 3 } });
    expect(await go("new", 3)).toEqual({ ok: true, data: { status: "new", version: 4 } });
  });

  it("entrada mal formada: invalid sin llegar a la base", async () => {
    const o = await sent();
    const k = ctx(cook.client, a.orgId, o.branch);
    const spy = vi.spyOn(cook.client, "rpc");
    try {
      const bad: unknown[] = [
        { orderId: "no-uuid", round: 1, status: "preparing", expectedVersion: 0 },
        { orderId: o.orderId, round: 0, status: "preparing", expectedVersion: 0 },
        { orderId: o.orderId, round: 1.5, status: "preparing", expectedVersion: 0 },
        { orderId: o.orderId, round: 1, status: "lista", expectedVersion: 0 },
        { orderId: o.orderId, round: 1, status: "preparing", expectedVersion: -1 },
        { orderId: o.orderId, round: 1, status: "preparing", expectedVersion: "0" },
        null,
        "x",
      ];
      for (const input of bad) {
        expect(await setKitchenRoundStatus(k, input as never), JSON.stringify(input)).toEqual({ ok: false, error: "invalid" });
      }
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("ronda inexistente: not_found; cajero: forbidden; cocina de otro negocio: forbidden y no cambia nada", async () => {
    const o = await sent();
    const k = ctx(cook.client, a.orgId, o.branch);
    expect(
      await setKitchenRoundStatus(k, { orderId: o.orderId, round: 9, status: "preparing", expectedVersion: 0 }),
    ).toEqual({ ok: false, error: "not_found" });
    expect(
      await setKitchenRoundStatus(ctx(cashier.client, a.orgId, o.branch), {
        orderId: o.orderId,
        round: 1,
        status: "preparing",
        expectedVersion: 0,
      }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(
      await setKitchenRoundStatus(ctx(cookB.client, a.orgId, o.branch), {
        orderId: o.orderId,
        round: 1,
        status: "preparing",
        expectedVersion: 0,
      }),
    ).toEqual({ ok: false, error: "forbidden" });
    // Con su propio negocio, la ronda de A no existe para B.
    expect(
      await setKitchenRoundStatus(ctx(cookB.client, b.orgId, b.branchId), {
        orderId: o.orderId,
        round: 1,
        status: "preparing",
        expectedVersion: 0,
      }),
    ).toEqual({ ok: false, error: "not_found" });
    const { data } = await adminClient()
      .from("kitchen_rounds")
      .select("status, version")
      .eq("order_id", o.orderId)
      .single<{ status: string; version: number }>();
    expect(data).toEqual({ status: "new", version: 0 });
  });
});
