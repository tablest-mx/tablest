import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { cleanup, createOrgMember, createOrgWithOwner, type OrgMember, type OrgWithOwner } from "./helpers";
import { addOk, freshOrder, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";
import { saveKitchenMode } from "@/lib/kitchen/config";
import { getAccountKitchen } from "@/lib/kitchen/account";
import { setKitchenRoundStatus } from "@/lib/kitchen/service";

/**
 * Pantalla de cocina, Tarea 6: lo que la cuenta lee de cocina (modalidad y estado por ronda).
 * Sin función nueva en la base: la modalidad la lee cualquier miembro activo y las rondas las
 * lee quien tiene `order.manage` o `kitchen.manage` (RLS de `kitchen_rounds`).
 */

let a: OrgWithOwner;
let b: OrgWithOwner;
let cook: OrgMember;
let cashier: OrgMember;
let waiter: OrgMember;
let cat: KitchenCatalog;
const userIds: string[] = [];

async function sendRound(org: OrgWithOwner) {
  const o = await freshOrder(org);
  await addOk(org.orgId, org.client, o, cat.bebida, 1, []);
  const res = await org.client.rpc("send_to_kitchen", { p_org: org.orgId, p_order: o.orderId, p_expected_version: o.version });
  if (res.error) throw new Error(`send_to_kitchen: ${res.error.message}`);
  o.version = (res.data as { version: number }).version;
  return { o, round: (res.data as { round: number }).round };
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Cuenta cocina A ${run}`);
  b = await createOrgWithOwner(`Cuenta cocina B ${run}`);
  cook = await createOrgMember(a.orgId, "cook");
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(a.userId, b.userId, cook.userId, cashier.userId, waiter.userId);
  cat = await seedKitchenCatalog(a.orgId);
}, 60_000);

afterAll(async () => {
  await cleanup([a?.orgId, b?.orgId].filter(Boolean) as string[], userIds);
}, 60_000);

describe("getAccountKitchen", () => {
  it("impresora (sin fila): modalidad printer y ninguna ronda", async () => {
    const { o } = await sendRound(a);
    for (const db of [cashier.client, waiter.client]) {
      expect(await getAccountKitchen({ db, orgId: a.orgId }, o.orderId)).toEqual({
        ok: true,
        data: { mode: "printer", rounds: [] },
      });
    }
  });

  it("tablet: cajero y mesero ven el estado de cada ronda y sus cambios", async () => {
    await saveKitchenMode({ db: a.client, orgId: a.orgId }, "screen");
    const { o, round } = await sendRound(a);
    for (const db of [cashier.client, waiter.client]) {
      expect(await getAccountKitchen({ db, orgId: a.orgId }, o.orderId)).toEqual({
        ok: true,
        data: { mode: "screen", rounds: [{ round, status: "new" }] },
      });
    }
    const started = await setKitchenRoundStatus(
      { db: cook.client, orgId: a.orgId, branchId: o.branch },
      { orderId: o.orderId, round, status: "preparing", expectedVersion: 0 },
    );
    expect(started.ok).toBe(true);
    expect(await getAccountKitchen({ db: waiter.client, orgId: a.orgId }, o.orderId)).toEqual({
      ok: true,
      data: { mode: "screen", rounds: [{ round, status: "preparing" }] },
    });
  });

  it("otro negocio no lee ni la modalidad ni las rondas de A", async () => {
    const { o } = await sendRound(a);
    expect(await getAccountKitchen({ db: b.client, orgId: a.orgId }, o.orderId)).toEqual({ ok: false, error: "forbidden" });
  });

  it("id de cuenta mal formado: invalid sin llegar a la base", async () => {
    expect(await getAccountKitchen({ db: a.client, orgId: a.orgId }, "no-es-uuid")).toEqual({ ok: false, error: "invalid" });
  });

  it("una cuenta de otro negocio, pedida desde A, no trae rondas", async () => {
    await saveKitchenMode({ db: b.client, orgId: b.orgId }, "screen");
    const catB = await seedKitchenCatalog(b.orgId);
    const o = await freshOrder(b);
    await addOk(b.orgId, b.client, o, catB.bebida, 1, []);
    await b.client.rpc("send_to_kitchen", { p_org: b.orgId, p_order: o.orderId, p_expected_version: o.version });
    const res = await getAccountKitchen({ db: a.client, orgId: a.orgId }, o.orderId);
    expect(res).toEqual({ ok: true, data: { mode: "screen", rounds: [] } });
  });
});
