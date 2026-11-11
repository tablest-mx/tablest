import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { addOk as addOkRaw, freshOrder as freshOrderRaw, one, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";

/**
 * Bloque 3A, Tarea 5 (migración 0018): `send_to_kitchen`. Marca las líneas activas
 * sin enviar con la siguiente ronda de la cuenta y una hora de envío común, sube la
 * versión y devuelve las líneas enviadas en esa llamada.
 */

let a: OrgWithOwner;
let b: OrgWithOwner;
let waiter: OrgMember;
let cat: KitchenCatalog;
const orgIds: string[] = [];
const userIds: string[] = [];

const db = () => adminClient();

interface Sent {
  round: number;
  version: number;
  sent_at: string;
  items: {
    item_id: string;
    name: string;
    qty: number;
    note: string | null;
    modifiers: { name: string; section_name: string | null }[];
  }[];
}

type Ord = { orderId: string; version: number };

const fresh = () => freshOrderRaw(a);
const addOk = (
  o: Ord,
  product: string,
  qty: number,
  modifiers: string[],
  note: string | null = null,
  client: SupabaseClient = a.client,
) => addOkRaw(a.orgId, client, o, product, qty, modifiers, note);

const send = (o: Ord, client: SupabaseClient = a.client, org = a.orgId, version: number | null = o.version) =>
  client.rpc("send_to_kitchen", { p_org: org, p_order: o.orderId, p_expected_version: version });

async function sendOk(o: Ord, client: SupabaseClient = a.client): Promise<Sent> {
  const res = await send(o, client);
  if (res.error) throw new Error(`send_to_kitchen: ${res.error.message}`);
  const out = res.data as Sent;
  o.version = out.version;
  return out;
}

const itemRow = (id: string) =>
  one(db().from("order_items").select("*").eq("id", id).single<Record<string, unknown>>(), "línea");
const orderRow = (id: string) =>
  one(db().from("orders").select("*").eq("id", id).single<Record<string, unknown>>(), "cuenta");

const voidLine = (id: string) =>
  db()
    .from("order_items")
    .update({ status: "void", voided_by: a.membershipId, void_reason: "Prueba", voided_at: new Date().toISOString() })
    .eq("id", id);

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Cocina A ${run}`);
  b = await createOrgWithOwner(`Cocina B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(waiter.userId);
  cat = await seedKitchenCatalog(a.orgId);
}, 90_000);

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

describe("enviar a cocina", () => {
  it("enviar marca las líneas pendientes con ronda 1 y hora, y sube la versión en 1", async () => {
    const o = await fresh();
    const l1 = await addOk(o, cat.quesadilla, 2, [cat.rajas]);
    const l2 = await addOk(o, cat.bebida, 1, []);
    const before = o.version;
    const out = await sendOk(o);
    expect(out.round).toBe(1);
    expect(out.version).toBe(before + 1);
    expect(o.version).toBe(before + 1);
    expect(Number.isNaN(Date.parse(out.sent_at))).toBe(false);
    for (const id of [l1.item_id, l2.item_id]) {
      const row = await itemRow(id);
      expect(row.round).toBe(1);
      expect(Date.parse(row.sent_at as string)).toBe(Date.parse(out.sent_at));
      expect(row.status).toBe("active");
    }
    expect((await orderRow(o.orderId)).version).toBe(before + 1);
  });

  it("la respuesta trae nombre, cantidad, nota y opciones de cada línea enviada, en orden de creación", async () => {
    const o = await fresh();
    const l1 = await addOk(o, cat.quesadilla, 3, [cat.quesillo, cat.crema, cat.aguacate], "sin cebolla");
    const l2 = await addOk(o, cat.bebida, 1, []);
    const out = await sendOk(o);
    expect(out.items.map((i) => i.item_id)).toEqual([l1.item_id, l2.item_id]);
    expect(out.items[0].name).toBe("Quesadilla");
    expect(out.items[0].qty).toBe(3);
    expect(out.items[0].note).toBe("sin cebolla");
    expect(out.items[0].modifiers.map((m) => m.name).sort()).toEqual(["Aguacate", "Crema", "Quesillo"]);
    expect(out.items[0].modifiers.every((m) => m.section_name === null)).toBe(true);
    expect(out.items[1]).toEqual({ item_id: l2.item_id, name: "Agua de horchata", qty: 1, note: null, modifiers: [] });
  });

  it("agregar más y enviar de nuevo da ronda 2 y no toca las líneas de la ronda 1", async () => {
    const o = await fresh();
    const l1 = await addOk(o, cat.bebida, 1, []);
    const first = await sendOk(o);
    const before = await itemRow(l1.item_id);
    const l2 = await addOk(o, cat.quesadilla, 1, [cat.rajas]);
    const second = await sendOk(o);
    expect(second.round).toBe(2);
    expect(second.version).toBe(first.version + 2); // un alta y un envío
    // La respuesta trae solo lo recién enviado.
    expect(second.items.map((i) => i.item_id)).toEqual([l2.item_id]);
    const after = await itemRow(l1.item_id);
    expect(after.round).toBe(1);
    expect(after.sent_at).toBe(before.sent_at);
    const row2 = await itemRow(l2.item_id);
    expect(row2.round).toBe(2);
    expect(Date.parse(row2.sent_at as string)).toBe(Date.parse(second.sent_at));
    expect(Date.parse(second.sent_at)).toBeGreaterThan(Date.parse(first.sent_at));
    // Tercera ronda.
    await addOk(o, cat.bebida, 2, []);
    expect((await sendOk(o)).round).toBe(3);
  });

  it("enviar sin nada pendiente falla con conflict y no sube la versión", async () => {
    const o = await fresh();
    const empty = await send(o);
    expect(empty.error?.message).toBe("conflict");
    expect(empty.error?.code).toBe("P0001");
    await addOk(o, cat.bebida, 1, []);
    await sendOk(o);
    const again = await send(o);
    expect(again.error?.message).toBe("conflict");
    expect((await orderRow(o.orderId)).version).toBe(o.version);
  });

  it("una versión vieja o nula falla con stale / invalid y no marca nada", async () => {
    const o = await fresh();
    const l1 = await addOk(o, cat.bebida, 1, []);
    const stale = await send(o, a.client, a.orgId, o.version - 1);
    expect(stale.error?.message).toBe("stale");
    expect(stale.error?.code).toBe("P0001");
    const nul = await send(o, a.client, a.orgId, null);
    expect(nul.error?.message).toBe("invalid");
    const row = await itemRow(l1.item_id);
    expect(row.sent_at).toBeNull();
    expect(row.round).toBeNull();
    expect((await orderRow(o.orderId)).version).toBe(o.version);
  });

  it("las líneas anuladas nunca se envían ni salen en la respuesta", async () => {
    const o = await fresh();
    const keep = await addOk(o, cat.bebida, 1, []);
    const voided = await addOk(o, cat.quesadilla, 1, [cat.rajas]);
    expect((await voidLine(voided.item_id)).error).toBeNull();
    const out = await sendOk(o);
    expect(out.items.map((i) => i.item_id)).toEqual([keep.item_id]);
    const row = await itemRow(voided.item_id);
    expect(row.status).toBe("void");
    expect(row.sent_at).toBeNull();
    expect(row.round).toBeNull();
    // Solo quedaba una anulada: ya no hay nada que enviar.
    expect((await send(o)).error?.message).toBe("conflict");
    const lone = await fresh();
    const only = await addOk(lone, cat.bebida, 1, []);
    expect((await voidLine(only.item_id)).error).toBeNull();
    expect((await send(lone)).error?.message).toBe("conflict");
  });

  it("una línea enviada ya no se puede editar ni quitar, ni por UPDATE directo", async () => {
    const o = await fresh();
    const l1 = await addOk(o, cat.quesadilla, 1, [cat.rajas]);
    await sendOk(o);
    const upd = await a.client.rpc("update_item", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_item: l1.item_id,
      p_expected_version: o.version,
      p_qty: 5,
      p_note: null,
      p_modifier_ids: [cat.rajas],
    });
    expect(upd.error?.message).toBe("conflict");
    const rem = await a.client.rpc("remove_item", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_item: l1.item_id,
      p_expected_version: o.version,
    });
    expect(rem.error?.message).toBe("conflict");
    // Disparador: ni la cantidad, ni volver a "sin enviar", ni otra ronda.
    for (const patch of [{ qty: 5 }, { note: "x" }, { sent_at: null, round: null }, { round: 2 }]) {
      const direct = await db().from("order_items").update(patch).eq("id", l1.item_id);
      expect(direct.error, JSON.stringify(patch)).not.toBeNull();
    }
    const del = await db().from("order_items").delete().eq("id", l1.item_id);
    expect(del.error).not.toBeNull();
    const row = await itemRow(l1.item_id);
    expect(row.qty).toBe(1);
    expect(row.round).toBe(1);
  });

  it("no se puede enviar en una cuenta cancelada", async () => {
    const o = await fresh();
    await addOk(o, cat.bebida, 1, []);
    const cancelled = await a.client.rpc("cancel_order", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_expected_version: o.version,
      p_reason: "Prueba",
    });
    expect(cancelled.error).toBeNull();
    const v = (cancelled.data as { version: number }).version;
    const res = await send(o, a.client, a.orgId, v);
    expect(res.error?.message).toBe("conflict");
    expect((await orderRow(o.orderId)).status).toBe("cancelled");
  });

  it("una cuenta inexistente o de otro negocio da not_found", async () => {
    const o = await fresh();
    await addOk(o, cat.bebida, 1, []);
    const ghost = await send({ orderId: randomUUID(), version: 1 });
    expect(ghost.error?.message).toBe("not_found");
    // El dueño de B con p_org = B no ve la cuenta de A.
    const own = await send(o, b.client, b.orgId);
    expect(own.error?.message).toBe("not_found");
  });
});

describe("permisos", () => {
  it("un miembro de otro negocio y quien no tiene sesión no pueden enviar", async () => {
    const o = await fresh();
    const l1 = await addOk(o, cat.bebida, 1, []);
    const res = await send(o, b.client);
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
    expect((await send(o, anonClient())).error).not.toBeNull();
    expect((await itemRow(l1.item_id)).sent_at).toBeNull();
  });

  it("un cajero sin order.manage recibe forbidden; un mesero (con el permiso) puede enviar", async () => {
    const org = await createOrgWithOwner(`Cocina permisos ${randomUUID().slice(0, 6)}`);
    orgIds.push(org.orgId);
    userIds.push(org.userId);
    const member = await createOrgMember(org.orgId, "cashier");
    userIds.push(member.userId);
    const catalog = await seedKitchenCatalog(org.orgId);
    const o = await freshOrderRaw(org, member.client);
    await addOkRaw(org.orgId, member.client, o, catalog.bebida, 1, []);
    await db()
      .from("role_permissions")
      .delete()
      .eq("org_id", org.orgId)
      .eq("role", "cashier")
      .eq("permission_key", "order.manage");
    const denied = await send(o, member.client, org.orgId);
    expect(denied.error?.message).toBe("forbidden");
    expect(denied.error?.code).toBe("42501");
    expect((await orderRow(o.orderId)).version).toBe(o.version);

    const w = await fresh();
    await addOk(w, cat.bebida, 1, [], null, waiter.client);
    expect((await sendOk(w, waiter.client)).round).toBe(1);
  });
});

describe("concurrencia", () => {
  it("send_to_kitchen y update_item con la misma versión en paralelo: gana uno y el otro recibe stale", async () => {
    for (let round = 0; round < 4; round++) {
      const o = await fresh();
      const line = await addOk(o, cat.quesadilla, 1, [cat.rajas]);
      const results = await Promise.all([
        send(o),
        a.client.rpc("update_item", {
          p_org: a.orgId,
          p_order: o.orderId,
          p_item: line.item_id,
          p_expected_version: o.version,
          p_qty: 7,
          p_note: null,
          p_modifier_ids: [cat.rajas],
        }),
      ]);
      const ok = results.filter((r) => !r.error);
      const failed = results.filter((r) => r.error);
      expect(ok, `ronda ${round}`).toHaveLength(1);
      expect(failed).toHaveLength(1);
      expect(failed[0].error?.message).toBe("stale");
      expect((await orderRow(o.orderId)).version).toBe(o.version + 1);
      const row = await itemRow(line.item_id);
      if (results[0].error) {
        // Ganó la edición: la línea cambió y sigue sin enviar.
        expect(row.qty).toBe(7);
        expect(row.sent_at).toBeNull();
      } else {
        // Ganó el envío: la línea quedó enviada con la cantidad original.
        expect(row.qty).toBe(1);
        expect(row.round).toBe(1);
      }
    }
  });

  it("dos envíos con la misma versión en paralelo: gana uno y el otro recibe stale; una sola ronda", async () => {
    const o = await fresh();
    await addOk(o, cat.bebida, 1, []);
    const results = await Promise.all([send(o), send(o, waiter.client)]);
    expect(results.filter((r) => !r.error)).toHaveLength(1);
    expect(results.find((r) => r.error)?.error?.message).toBe("stale");
    const { data } = await db().from("order_items").select("round").eq("order_id", o.orderId);
    expect(data).toEqual([{ round: 1 }]);
  });
});
