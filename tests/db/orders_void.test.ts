import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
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
import { addOk as addOkRaw, freshOrder as freshOrderRaw, one, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";

/**
 * Bloque 3A, Tarea 6 (migraciones 0019 y 0022): comprobante atado al objetivo (y, para
 * cancelar una cuenta, a la versión de la cuenta que vio el gerente), `void_item` y
 * `cancel_order` con líneas enviadas. Los comprobantes se crean como en la aplicación:
 * del lado del servidor, con el rol de servicio, por `attemptAuthorization` (PIN real
 * de un gerente con PIN de autorización de 6 dígitos).
 *
 * Desde la 0024 (Bloque 3B, Tarea 2) el comprobante lleva además el MOTIVO que el gerente
 * vio, y la base lo compara con el de la operación: los comprobantes de estas pruebas se
 * emiten con el motivo con el que después se anula o se cancela, de modo que cada prueba
 * sigue fallando (o pasando) por lo mismo que antes. Lo propio del motivo y del importe
 * está en `orders_receipt.test.ts`.
 */

vi.mock("@/lib/supabase/server", async () => {
  const { adminClient: admin } = await import("./helpers");
  return { createServerClient: async () => null, createAdminClient: () => admin() };
});
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => null }));

import { attemptAuthorization } from "@/lib/auth/authorize";
import { hashPin } from "@/lib/auth/pin";

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember; // order.manage, sin sale.cancel
let cashier2: OrgMember;
let waiter: OrgMember; // order.manage; recibe sale.cancel en una prueba
let manager: Mgr;
let managerB: Mgr;
let cat: KitchenCatalog;
const orgIds: string[] = [];
const userIds: string[] = [];

interface Mgr extends OrgMember {
  pin: string;
}

const db = () => adminClient();

let pinSeq = 410000;
async function managerWithPin(org: OrgWithOwner): Promise<Mgr> {
  const m = await createOrgMember(org.orgId, "manager");
  userIds.push(m.userId);
  const pin = String(pinSeq++);
  const set = await db().rpc("set_member_pin", {
    p_org: org.orgId,
    p_membership: m.membershipId,
    p_pin_hash: await hashPin(org.orgId, pin),
    p_pin_length: 6,
    p_actor: m.membershipId,
    p_event: "pin_set",
  });
  if (set.error) throw new Error(`set_member_pin: ${set.error.message}`);
  return { ...m, pin };
}

/** Motivos por omisión de `voidItem` y `cancel` (y de sus comprobantes). */
const VOID_REASON = "Se cayó";
const CANCEL_REASON = "Se fueron";

/**
 * Comprobante hecho por `mgr` para `requester`, como lo hace el servidor. `version` es la
 * versión de la cuenta que el gerente vio (obligatoria para cancelar una cuenta, 0022).
 * `reason` es el motivo que el gerente vio (0024): por omisión el de `voidItem`; un
 * comprobante sin sujeto no puede llevar motivo.
 */
async function receipt(
  org: OrgWithOwner,
  requester: OrgMember,
  mgr: Mgr,
  subject: string | null,
  permission = "sale.cancel",
  version: number | null = null,
  reason: string | null = subject === null ? null : VOID_REASON,
): Promise<string> {
  const res = await attemptAuthorization(db(), {
    orgId: org.orgId,
    requesterId: requester.membershipId,
    membershipId: mgr.membershipId,
    pin: mgr.pin,
    permissionKey: permission,
    subjectId: subject,
    subjectVersion: version,
    subjectReason: reason,
  });
  if (res.status !== "ok") throw new Error(`comprobante: ${res.status}`);
  return res.authorizationId;
}

/** Comprobante para cancelar la cuenta `o` tal como está ahora (su versión actual), con el motivo de `cancel`. */
const orderReceipt = (o: Ord, requester: OrgMember = cashier, mgr: Mgr = manager, permission = "sale.cancel") =>
  receipt(a, requester, mgr, o.orderId, permission, o.version, CANCEL_REASON);

const usedAt = async (id: string) =>
  (await one(db().from("pin_authorizations").select("used_at").eq("id", id).single<{ used_at: string | null }>(), "comprobante")).used_at;

type Ord = { orderId: string; version: number };

const fresh = () => freshOrderRaw(a);
const add = (o: Ord, product: string, qty = 1, mods: string[] = []) => addOkRaw(a.orgId, a.client, o, product, qty, mods);

async function send(o: Ord): Promise<void> {
  const res = await a.client.rpc("send_to_kitchen", { p_org: a.orgId, p_order: o.orderId, p_expected_version: o.version });
  if (res.error) throw new Error(`send_to_kitchen: ${res.error.message}`);
  o.version = (res.data as { version: number }).version;
}

/** Cuenta con dos líneas enviadas (quesadilla x2 con rajas = 9000, bebida = 3500). */
async function sentOrder(): Promise<{ o: Ord; l1: string; l2: string }> {
  const o = await fresh();
  const l1 = await add(o, cat.quesadilla, 2, [cat.rajas]);
  const l2 = await add(o, cat.bebida, 1);
  await send(o);
  return { o, l1: l1.item_id, l2: l2.item_id };
}

function voidItem(
  client: SupabaseClient,
  o: Ord,
  item: string,
  reason: string | null = VOID_REASON,
  authorization: string | null = null,
  version: number | null = o.version,
  org = a.orgId,
) {
  return client.rpc("void_item", {
    p_org: org,
    p_order: o.orderId,
    p_item: item,
    p_expected_version: version,
    p_reason: reason,
    p_authorization: authorization,
  });
}

function cancel(
  client: SupabaseClient,
  o: Ord,
  authorization: string | null = null,
  reason: string | null = CANCEL_REASON,
  version: number | null = o.version,
  org = a.orgId,
) {
  return client.rpc("cancel_order", {
    p_org: org,
    p_order: o.orderId,
    p_expected_version: version,
    p_reason: reason,
    p_authorization: authorization,
  });
}

const itemRow = (id: string) =>
  one(db().from("order_items").select("*").eq("id", id).single<Record<string, unknown>>(), "línea");
const orderRow = (id: string) =>
  one(db().from("orders").select("*").eq("id", id).single<Record<string, unknown>>(), "cuenta");

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Anular A ${run}`);
  b = await createOrgWithOwner(`Anular B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  cashier2 = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(cashier.userId, cashier2.userId, waiter.userId);
  manager = await managerWithPin(a);
  managerB = await managerWithPin(b);
  cat = await seedKitchenCatalog(a.orgId);
}, 120_000);

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

describe("void_item: autorización", () => {
  it("un cajero sin sale.cancel y sin comprobante no puede anular una línea enviada (forbidden)", async () => {
    const { o, l1 } = await sentOrder();
    const res = await voidItem(cashier.client, o, l1);
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
    expect(await itemRow(l1)).toMatchObject({ status: "active", voided_by: null, authorized_by: null });
    expect((await orderRow(o.orderId)).version).toBe(o.version);
  });

  it("con comprobante de un gerente para esa línea se anula: tachada con motivo, quién anuló y quién autorizó; los totales bajan", async () => {
    const { o, l1, l2 } = await sentOrder();
    const before = await orderRow(o.orderId);
    expect(before.total_cents).toBe(12500);
    const r = await receipt(a, cashier, manager, l1, "sale.cancel", null, "Cliente se arrepintió");
    const res = await voidItem(cashier.client, o, l1, "  Cliente se arrepintió  ", r);
    expect(res.error).toBeNull();
    // 12500 - 9000 (la línea anulada) = 3500; IVA 16 % incluido.
    expect(res.data).toMatchObject({ item_id: l1, version: o.version + 1, total_cents: 3500 });
    const data = res.data as { subtotal_cents: number; tax_cents: number; total_cents: number };
    expect(data.subtotal_cents + data.tax_cents).toBe(3500);
    const row = await itemRow(l1);
    expect(row).toMatchObject({
      status: "void",
      void_reason: "Cliente se arrepintió",
      voided_by: cashier.membershipId,
      authorized_by: manager.membershipId,
      qty: 2,
      line_total_cents: 9000,
    });
    expect(row.voided_at).toBeTruthy();
    expect(row.sent_at).toBeTruthy();
    expect((await itemRow(l2)).status).toBe("active");
    expect(await orderRow(o.orderId)).toMatchObject({ version: o.version + 1, total_cents: 3500, status: "open" });
    expect(await usedAt(r)).not.toBeNull();
  });

  it("un comprobante hecho para otra línea, para la cuenta, sin sujeto o de otro permiso se rechaza y la línea sigue activa", async () => {
    const { o, l1, l2 } = await sentOrder();
    const other = await sentOrder();
    const attempts = [
      ["otra línea de la misma cuenta", await receipt(a, cashier, manager, l2)],
      ["una línea de otra cuenta", await receipt(a, cashier, manager, other.l1)],
      ["el id de la cuenta", await receipt(a, cashier, manager, o.orderId)],
      ["sin sujeto", await receipt(a, cashier, manager, null)],
      ["otro permiso con el sujeto correcto", await receipt(a, cashier, manager, l1, "discount.apply")],
    ] as const;
    for (const [what, r] of attempts) {
      const res = await voidItem(cashier.client, o, l1, "Se cayó", r);
      expect(res.error?.message, what).toBe("forbidden");
      expect(res.error?.code, what).toBe("42501");
      expect(await usedAt(r), `${what}: no se gasta`).toBeNull();
    }
    expect((await itemRow(l1)).status).toBe("active");
    expect((await orderRow(o.orderId)).version).toBe(o.version);
    // El comprobante correcto sigue valiendo después de los rechazos.
    expect((await voidItem(cashier.client, o, l1, "Se cayó", await receipt(a, cashier, manager, l1))).error).toBeNull();
  });

  it("el mismo comprobante usado dos veces falla la segunda", async () => {
    const { o, l1 } = await sentOrder();
    const r = await receipt(a, cashier, manager, l1);
    const first = await voidItem(cashier.client, o, l1, "Se cayó", r);
    expect(first.error).toBeNull();
    o.version = (first.data as { version: number }).version;
    // La línea ya no es activa (conflict) y el comprobante ya no se puede canjear.
    expect((await voidItem(cashier.client, o, l1, "Otra vez", r)).error?.message).toBe("conflict");
    const consume = await db().rpc("consume_pin_authorization", {
      p_org: a.orgId,
      p_requester: cashier.membershipId,
      p_authorization: r,
      p_permission: "sale.cancel",
      p_subject: l1,
    });
    expect(consume.error).toBeNull();
    expect(consume.data).toBeNull();

  });

  it("un comprobante gastado se rechaza por sí mismo: la línea sigue activa y enviada, pero el comprobante ya no sirve", async () => {
    const { o, l1 } = await sentOrder();
    const r = await receipt(a, cashier, manager, l1, "sale.cancel", null, null);
    // Se gasta por fuera de la anulación (rol de servicio): la línea no cambia de estado.
    const spent = await db().rpc("consume_pin_authorization", {
      p_org: a.orgId,
      p_requester: cashier.membershipId,
      p_authorization: r,
      p_permission: "sale.cancel",
      p_subject: l1,
    });
    expect(spent.data).toBe(manager.membershipId);
    expect((await itemRow(l1)).status).toBe("active");
    const res = await voidItem(cashier.client, o, l1, "Se cayó", r);
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
    expect((await itemRow(l1)).status).toBe("active");
    expect((await orderRow(o.orderId)).version).toBe(o.version);
  });

  it("un comprobante gastado en la línea A no sirve para la línea B, y el de B no se gasta con el intento ajeno", async () => {
    const x = await sentOrder();
    const rA = await receipt(a, cashier, manager, x.l1, "sale.cancel", null, "Uno");
    const first = await voidItem(cashier.client, x.o, x.l1, "Uno", rA);
    expect(first.error).toBeNull();
    x.o.version = (first.data as { version: number }).version;
    const rB = await receipt(a, cashier, manager, x.l2, "sale.cancel", null, "Dos");
    expect((await voidItem(cashier.client, x.o, x.l2, "Dos", rA)).error?.message).toBe("forbidden");
    expect((await itemRow(x.l2)).status).toBe("active");
    expect(await usedAt(rB)).toBeNull();
    expect((await voidItem(cashier.client, x.o, x.l2, "Dos", rB)).error).toBeNull();
  });

  it("dos anulaciones simultáneas con el MISMO comprobante sobre la MISMA línea: exactamente una gana", async () => {
    for (let round = 0; round < 3; round++) {
      const { o, l1 } = await sentOrder();
      const r = await receipt(a, cashier, manager, l1);
      // Las dos llevan el motivo del comprobante: lo único que decide es quién lo canjea primero.
      const results = await Promise.all([
        voidItem(cashier.client, o, l1, VOID_REASON, r),
        voidItem(cashier.client, o, l1, VOID_REASON, r),
      ]);
      expect(results.filter((x) => x.error === null), "ronda " + round).toHaveLength(1);
      expect(results.find((x) => x.error !== null)?.error?.message).toMatch(/^(stale|conflict|forbidden)$/);
      expect((await itemRow(l1)).status).toBe("void");
      expect((await orderRow(o.orderId)).version).toBe(o.version + 1);
      expect(await usedAt(r)).not.toBeNull();
    }
    // Lo mismo al cancelar la cuenta.
    const { o } = await sentOrder();
    const r = await orderReceipt(o);
    const both = await Promise.all([cancel(cashier.client, o, r), cancel(cashier.client, o, r)]);
    expect(both.filter((x) => x.error === null)).toHaveLength(1);
    expect((await orderRow(o.orderId)).status).toBe("cancelled");
  });

  it("un comprobante vencido, de otro negocio o pedido por otra persona se rechaza", async () => {
    const { o, l1 } = await sentOrder();

    const expired = await receipt(a, cashier, manager, l1);
    await db().from("pin_authorizations").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("id", expired);
    expect((await voidItem(cashier.client, o, l1, "Se cayó", expired)).error?.message).toBe("forbidden");

    // Hecho en el negocio B (por un cajero y un gerente de B).
    const cashierB = await createOrgMember(b.orgId, "cashier");
    userIds.push(cashierB.userId);
    const foreign = await receipt(b, cashierB, managerB, l1);
    expect((await voidItem(cashier.client, o, l1, "Se cayó", foreign)).error?.message).toBe("forbidden");

    // Pedido por otra persona del mismo negocio.
    const theirs = await receipt(a, cashier2, manager, l1);
    expect((await voidItem(cashier.client, o, l1, "Se cayó", theirs)).error?.message).toBe("forbidden");

    // Un uuid cualquiera.
    expect((await voidItem(cashier.client, o, l1, "Se cayó", randomUUID())).error?.message).toBe("forbidden");
    expect((await itemRow(l1)).status).toBe("active");
  });

  it("el gerente que autorizó se desactivó antes de canjear: se rechaza", async () => {
    const { o, l1 } = await sentOrder();
    const m = await managerWithPin(a);
    const r = await receipt(a, cashier, m, l1);
    await db().from("memberships").update({ active: false }).eq("id", m.membershipId);
    expect((await voidItem(cashier.client, o, l1, "Se cayó", r)).error?.message).toBe("forbidden");
    expect((await itemRow(l1)).status).toBe("active");
  });

  it("si el gerente pierde sale.cancel después de emitir el comprobante, este se rechaza y queda sin gastar", async () => {
    const { o, l1 } = await sentOrder();
    const r = await receipt(a, cashier, manager, l1);
    const rc = await orderReceipt(o);
    const del = await db().from("role_permissions").delete().eq("org_id", a.orgId).eq("role", "manager").eq("permission_key", "sale.cancel");
    expect(del.error).toBeNull();
    try {
      expect((await voidItem(cashier.client, o, l1, "Se cayó", r)).error?.message).toBe("forbidden");
      expect((await cancel(cashier.client, o, rc)).error?.message).toBe("forbidden");
      expect(await usedAt(r)).toBeNull();
      expect(await usedAt(rc)).toBeNull();
      expect((await itemRow(l1)).status).toBe("active");
      expect((await orderRow(o.orderId)).status).toBe("open");
    } finally {
      const back = await db().from("role_permissions").insert({ org_id: a.orgId, role: "manager", permission_key: "sale.cancel" });
      expect(back.error).toBeNull();
    }
    // Devuelto el permiso, el mismo comprobante vuelve a servir.
    expect((await voidItem(cashier.client, o, l1, "Se cayó", r)).error).toBeNull();
  });

  it("quien tiene sale.cancel (el dueño, o un rol al que se le dio) anula sin comprobante y authorized_by queda nulo", async () => {
    const x = await sentOrder();
    const byOwner = await voidItem(a.client, x.o, x.l1);
    expect(byOwner.error).toBeNull();
    expect(await itemRow(x.l1)).toMatchObject({ status: "void", voided_by: a.membershipId, authorized_by: null });

    const y = await sentOrder();
    expect((await voidItem(waiter.client, y.o, y.l1)).error?.message).toBe("forbidden");
    const grant = await db().from("role_permissions").insert({ org_id: a.orgId, role: "waiter", permission_key: "sale.cancel" });
    expect(grant.error).toBeNull();
    try {
      const byWaiter = await voidItem(waiter.client, y.o, y.l1);
      expect(byWaiter.error).toBeNull();
      expect(await itemRow(y.l1)).toMatchObject({ status: "void", voided_by: waiter.membershipId, authorized_by: null });
      // Con permiso propio no gasta un comprobante que traiga de más.
      const z = await sentOrder();
      const spare = await receipt(a, waiter, manager, z.l1);
      expect((await voidItem(waiter.client, z.o, z.l1, "Se cayó", spare)).error).toBeNull();
      expect(await usedAt(spare)).toBeNull();
    } finally {
      await db().from("role_permissions").delete().eq("org_id", a.orgId).eq("role", "waiter").eq("permission_key", "sale.cancel");
    }
  });
});

describe("void_item: estado de la cuenta y de la línea", () => {
  it("una línea sin enviar se rechaza con conflict (se quita con remove_item), con o sin comprobante", async () => {
    const o = await fresh();
    const line = await add(o, cat.bebida);
    expect((await voidItem(a.client, o, line.item_id)).error?.message).toBe("conflict");
    const r = await receipt(a, cashier, manager, line.item_id);
    const res = await voidItem(cashier.client, o, line.item_id, "Se cayó", r);
    expect(res.error?.message).toBe("conflict");
    expect(await usedAt(r)).toBeNull();
    expect((await itemRow(line.item_id)).status).toBe("active");
  });

  it("versión vieja: stale; nula: invalid; línea inexistente o de otra cuenta: not_found", async () => {
    const { o, l1 } = await sentOrder();
    expect((await voidItem(a.client, o, l1, "Se cayó", null, o.version - 1)).error?.message).toBe("stale");
    expect((await voidItem(a.client, o, l1, "Se cayó", null, null)).error?.message).toBe("invalid");
    expect((await voidItem(a.client, o, randomUUID())).error?.message).toBe("not_found");
    const other = await sentOrder();
    expect((await voidItem(a.client, o, other.l1)).error?.message).toBe("not_found");
    expect((await voidItem(a.client, { orderId: randomUUID(), version: 1 }, l1)).error?.message).toBe("not_found");
    expect((await itemRow(l1)).status).toBe("active");
  });

  it("si la anulación falla por otro motivo el comprobante NO se consume y sirve al reintentar", async () => {
    const { o, l1 } = await sentOrder();
    const r = await receipt(a, cashier, manager, l1, "sale.cancel", null, "Ahora sí");
    for (const reason of [null, "", "   ", "x".repeat(201)]) {
      expect((await voidItem(cashier.client, o, l1, reason, r)).error?.message, String(reason)).toBe("invalid");
    }
    expect((await voidItem(cashier.client, o, l1, "Ahora sí", r, o.version - 1)).error?.message).toBe("stale");
    expect(await usedAt(r)).toBeNull();
    expect((await itemRow(l1)).status).toBe("active");
    const ok = await voidItem(cashier.client, o, l1, "Ahora sí", r);
    expect(ok.error).toBeNull();
    expect(await usedAt(r)).not.toBeNull();
  });

  it("si algo falla DESPUÉS de canjear, todo se deshace: la línea sigue activa y el comprobante sin gastar", async () => {
    const { o, l1 } = await sentOrder();
    const r = await receipt(a, cashier, manager, l1);
    const pg = new Client({ connectionString: loadLocalEnv().dbUrl });
    await pg.connect();
    try {
      // Un disparador de prueba hace fallar justo la escritura de esa línea, que ocurre
      // después de canjear el comprobante dentro de la misma transacción.
      await pg.query(`create function public.zz_fail_void() returns trigger language plpgsql as $f$
        begin
          if new.id = '${l1}' then raise exception 'zz_boom' using errcode = 'P0001'; end if;
          return new;
        end; $f$`);
      await pg.query("create trigger zz_fail_void before update on public.order_items for each row execute function public.zz_fail_void()");
      const res = await voidItem(cashier.client, o, l1, "Se cayó", r);
      expect(res.error?.message).toBe("zz_boom");
    } finally {
      await pg.query("drop trigger if exists zz_fail_void on public.order_items");
      await pg.query("drop function if exists public.zz_fail_void()");
      await pg.end();
    }
    expect(await usedAt(r)).toBeNull();
    expect((await itemRow(l1)).status).toBe("active");
    expect((await voidItem(cashier.client, o, l1, "Se cayó", r)).error).toBeNull();
  });

  it("anular dos veces la misma línea: conflict; en una cuenta cancelada: conflict", async () => {
    const x = await sentOrder();
    const first = await voidItem(a.client, x.o, x.l1);
    expect(first.error).toBeNull();
    x.o.version = (first.data as { version: number }).version;
    expect((await voidItem(a.client, x.o, x.l1)).error?.message).toBe("conflict");

    const y = await sentOrder();
    expect((await cancel(a.client, y.o)).error).toBeNull();
    expect((await voidItem(a.client, y.o, y.l2, "Se cayó", null, y.o.version + 1)).error?.message).toBe("conflict");
  });

  it("anular todas las líneas deja la cuenta en cero; las líneas sin enviar siguen sumando", async () => {
    const { o, l1, l2 } = await sentOrder();
    const unsent = await add(o, cat.bebida, 2);
    expect((await orderRow(o.orderId)).total_cents).toBe(12500 + 7000);
    let res = await voidItem(a.client, o, l1);
    o.version = (res.data as { version: number }).version;
    res = await voidItem(a.client, o, l2);
    expect(res.error).toBeNull();
    expect(res.data).toMatchObject({ total_cents: 7000 });
    expect((await itemRow(unsent.item_id)).status).toBe("active");
  });

  it("un miembro de otro negocio o sin sesión no puede anular", async () => {
    const { o, l1 } = await sentOrder();
    const viaA = await voidItem(b.client, o, l1);
    expect(viaA.error?.message).toBe("forbidden");
    const viaB = await voidItem(b.client, o, l1, "Se cayó", null, o.version, b.orgId);
    expect(["forbidden", "not_found"]).toContain(viaB.error?.message);
    const anon = await voidItem(anonClient(), o, l1);
    expect(anon.error).not.toBeNull();
    expect((await itemRow(l1)).status).toBe("active");
  });
});

describe("cancel_order con líneas enviadas", () => {
  it("exige autorización con sujeto = la cuenta y anula todas las líneas enviadas", async () => {
    const { o, l1, l2 } = await sentOrder();
    const unsent = await add(o, cat.bebida, 1);

    const noAuth = await cancel(cashier.client, o);
    expect(noAuth.error?.message).toBe("forbidden");
    expect(noAuth.error?.code).toBe("42501");
    // Con la versión vigente y el motivo de la cancelación en los que llevan sujeto: lo único
    // que falla es el sujeto.
    for (const [what, subject] of [
      ["una línea", l1],
      ["otra cuenta", (await sentOrder()).o.orderId],
      ["sin sujeto", null],
    ] as const) {
      const r = await receipt(
        a,
        cashier,
        manager,
        subject,
        "sale.cancel",
        subject === null ? null : o.version,
        subject === null ? null : CANCEL_REASON,
      );
      expect((await cancel(cashier.client, o, r)).error?.message, what).toBe("forbidden");
      expect(await usedAt(r), what).toBeNull();
    }
    expect(await orderRow(o.orderId)).toMatchObject({ status: "open", version: o.version });
    expect((await itemRow(l1)).status).toBe("active");

    const r = await orderReceipt(o);
    const res = await cancel(cashier.client, o, r, "  Se fueron  ");
    expect(res.error).toBeNull();
    expect(res.data).toMatchObject({ order_id: o.orderId, version: o.version + 1, status: "cancelled", voided_items: 3 });
    for (const id of [l1, l2]) {
      expect(await itemRow(id)).toMatchObject({
        status: "void",
        void_reason: "Se fueron",
        voided_by: cashier.membershipId,
        authorized_by: manager.membershipId,
      });
    }
    // La línea sin enviar también se anula (sigue sin enviar).
    expect(await itemRow(unsent.item_id)).toMatchObject({
      status: "void",
      void_reason: "Se fueron",
      voided_by: cashier.membershipId,
      authorized_by: manager.membershipId,
      sent_at: null,
    });
    expect(await orderRow(o.orderId)).toMatchObject({
      status: "cancelled",
      cancel_reason: "Se fueron",
      cancelled_by: cashier.membershipId,
      authorized_by: manager.membershipId,
      version: o.version + 1,
      // Todas las líneas están anuladas: una cuenta cancelada siempre suma 0.
      total_cents: 0,
      tax_cents: 0,
      subtotal_cents: 0,
    });
    const { data: lines } = await db().from("order_items").select("status").eq("order_id", o.orderId);
    expect(lines).toHaveLength(3);
    expect(lines!.every((x) => x.status === "void")).toBe(true);
    expect(await usedAt(r)).not.toBeNull();
  });

  it("comprobantes vencido, pedido por otra persona o de otro permiso se rechazan al cancelar y no se gastan", async () => {
    const { o, l1 } = await sentOrder();
    const expired = await orderReceipt(o);
    await db().from("pin_authorizations").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("id", expired);
    const attempts = [
      ["vencido", expired],
      ["de otra persona", await orderReceipt(o, cashier2)],
      ["de otro permiso", await orderReceipt(o, cashier, manager, "discount.apply")],
    ] as const;
    for (const [what, r] of attempts) {
      const res = await cancel(cashier.client, o, r);
      expect(res.error?.message, what).toBe("forbidden");
      expect(res.error?.code, what).toBe("42501");
      expect(await usedAt(r), what).toBeNull();
    }
    expect(await orderRow(o.orderId)).toMatchObject({ status: "open", version: o.version });
    expect((await itemRow(l1)).status).toBe("active");
  });

  it("con sale.cancel se cancela sin comprobante; authorized_by queda nulo", async () => {
    const { o, l1, l2 } = await sentOrder();
    const res = await cancel(a.client, o);
    expect(res.error).toBeNull();
    expect(await orderRow(o.orderId)).toMatchObject({ status: "cancelled", authorized_by: null, total_cents: 0 });
    for (const id of [l1, l2]) {
      expect(await itemRow(id)).toMatchObject({ status: "void", voided_by: a.membershipId, authorized_by: null });
    }
  });

  // Contrato desde la 0022: el comprobante de cancelación lleva la versión de la cuenta que vio
  // el gerente. Un intento fallido que NO cambia la cuenta (versión esperada vieja, motivo
  // vacío) sigue sin gastarlo y, como la cuenta sigue en la versión autorizada, sirve después.
  it("un comprobante usado en una cancelación fallida (versión vieja, motivo vacío) no se gasta y sirve mientras la cuenta no cambie", async () => {
    const { o } = await sentOrder();
    const r = await orderReceipt(o);
    expect((await cancel(cashier.client, o, r, "Se fueron", o.version - 1)).error?.message).toBe("stale");
    expect((await cancel(cashier.client, o, r, "  ")).error?.message).toBe("invalid");
    expect(await usedAt(r)).toBeNull();
    expect((await cancel(cashier.client, o, r)).error).toBeNull();
    expect(await usedAt(r)).not.toBeNull();
  });

  it("el comprobante guarda la versión de la cuenta que vio el gerente", async () => {
    const { o } = await sentOrder();
    const r = await orderReceipt(o);
    const row = await one(
      db().from("pin_authorizations").select("subject_id, subject_version").eq("id", r).single<{ subject_id: string; subject_version: number | null }>(),
      "comprobante",
    );
    expect(row).toEqual({ subject_id: o.orderId, subject_version: o.version });
  });

  it("comprobante para la versión N; se agregan y envían líneas; cancelar con la versión nueva y ese comprobante: forbidden", async () => {
    const { o, l1, l2 } = await sentOrder();
    const seen = o.version;
    // El gerente autoriza viendo la cuenta en la versión N (12500).
    const r = await orderReceipt(o);
    // El cajero no cancela: agrega algo caro y lo envía (llamadas directas, sin la pantalla).
    const extra = await addOkRaw(a.orgId, cashier.client, o, cat.quesadilla, 50, [cat.quesillo, cat.aguacate]);
    const sent = await cashier.client.rpc("send_to_kitchen", { p_org: a.orgId, p_order: o.orderId, p_expected_version: o.version });
    expect(sent.error).toBeNull();
    o.version = (sent.data as { version: number }).version;
    expect(o.version).toBe(seen + 2);
    const before = await orderRow(o.orderId);
    expect(before.total_cents).toBe(12500 + 50 * (4500 + 500 + 1200));

    // Con la versión vigente: el comprobante es de otra versión.
    const res = await cancel(cashier.client, o, r);
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
    // Con la versión que vio el gerente: la cuenta ya no está ahí.
    expect((await cancel(cashier.client, o, r, "Se fueron", seen)).error?.message).toBe("stale");
    // Tampoco con una versión intermedia.
    expect((await cancel(cashier.client, o, r, "Se fueron", seen + 1)).error?.message).toBe("stale");

    // Nada cambió y el rechazo no gastó el comprobante (la transacción entera se deshizo).
    expect(await usedAt(r)).toBeNull();
    expect(await orderRow(o.orderId)).toMatchObject({ status: "open", version: o.version, total_cents: before.total_cents, authorized_by: null });
    for (const id of [l1, l2, extra.item_id]) {
      expect(await itemRow(id)).toMatchObject({ status: "active", authorized_by: null });
    }

    // El gerente vuelve a autorizar viendo la cuenta vigente: ahora sí.
    const again = await orderReceipt(o);
    const done = await cancel(cashier.client, o, again);
    expect(done.error).toBeNull();
    expect(done.data).toMatchObject({ status: "cancelled", voided_items: 3 });
    expect(await orderRow(o.orderId)).toMatchObject({ status: "cancelled", authorized_by: manager.membershipId, total_cents: 0 });
    // El viejo quedó sin usar y ya no sirve para nada.
    expect(await usedAt(r)).toBeNull();
  });

  it("un comprobante de la cuenta sin versión, o con una versión que no es la vigente, no sirve para cancelar", async () => {
    const { o, l1 } = await sentOrder();
    const attempts = [
      ["sin versión", await receipt(a, cashier, manager, o.orderId, "sale.cancel", null, CANCEL_REASON)],
      ["versión anterior", await receipt(a, cashier, manager, o.orderId, "sale.cancel", o.version - 1, CANCEL_REASON)],
      ["versión futura", await receipt(a, cashier, manager, o.orderId, "sale.cancel", o.version + 1, CANCEL_REASON)],
    ] as const;
    for (const [what, r] of attempts) {
      const res = await cancel(cashier.client, o, r);
      expect(res.error?.message, what).toBe("forbidden");
      expect(res.error?.code, what).toBe("42501");
      expect(await usedAt(r), what).toBeNull();
    }
    expect(await orderRow(o.orderId)).toMatchObject({ status: "open", version: o.version });
    expect((await itemRow(l1)).status).toBe("active");
  });

  it("anular una línea: un comprobante que trae versión solo sirve en esa versión; sin versión, como siempre", async () => {
    const { o, l1, l2 } = await sentOrder();
    const versioned = await receipt(a, cashier, manager, l1, "sale.cancel", o.version);
    const plain = await receipt(a, cashier, manager, l2);
    await addOkRaw(a.orgId, cashier.client, o, cat.bebida, 1, []);
    const res = await voidItem(cashier.client, o, l1, "Se cayó", versioned);
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
    expect(await usedAt(versioned)).toBeNull();
    expect((await itemRow(l1)).status).toBe("active");
    // Con la versión vigente sí; el que no trae versión (una línea enviada es inmutable) también.
    const fresh1 = await receipt(a, cashier, manager, l1, "sale.cancel", o.version);
    const first = await voidItem(cashier.client, o, l1, "Se cayó", fresh1);
    expect(first.error).toBeNull();
    o.version = (first.data as { version: number }).version;
    expect((await voidItem(cashier.client, o, l2, "Se cayó", plain)).error).toBeNull();
  });

  it("una versión mal formada, o versión sin sujeto, no emite comprobante ni gasta intentos", async () => {
    const { o } = await sentOrder();
    const state = async () =>
      one(
        db().from("memberships").select("pin_failed_attempts").eq("id", manager.membershipId).single<{ pin_failed_attempts: number }>(),
        "gerente",
      );
    const count = async () =>
      (await db().from("pin_authorizations").select("id", { count: "exact", head: true }).eq("authorized_by", manager.membershipId)).count;
    const before = await state();
    const issued = await count();
    const attempt = (subjectId: string | null, subjectVersion: unknown) =>
      attemptAuthorization(db(), {
        orgId: a.orgId,
        requesterId: cashier.membershipId,
        membershipId: manager.membershipId,
        pin: manager.pin,
        permissionKey: "sale.cancel",
        subjectId,
        subjectVersion: subjectVersion as number,
      });
    for (const bad of [1.5, -1, 0, 2 ** 31, "3", {}, [1], true, Number.NaN]) {
      expect(await attempt(o.orderId, bad), String(bad)).toEqual({ status: "invalid" });
    }
    expect(await attempt(null, o.version)).toEqual({ status: "invalid" });
    expect(await count()).toBe(issued);
    expect(await state()).toEqual(before);
  });

  it("una cuenta sin ninguna línea enviada se sigue cancelando gratis y anula sus líneas; cancelar dos veces: conflict; después no se agrega nada", async () => {
    const o = await fresh();
    const line = await add(o, cat.bebida);
    const res = await cancel(cashier.client, o);
    expect(res.error).toBeNull();
    expect(res.data).toMatchObject({ status: "cancelled", voided_items: 1 });
    expect(await itemRow(line.item_id)).toMatchObject({
      status: "void",
      void_reason: "Se fueron",
      voided_by: cashier.membershipId,
      authorized_by: null,
      sent_at: null,
    });
    expect(await orderRow(o.orderId)).toMatchObject({ authorized_by: null, total_cents: 0, tax_cents: 0, subtotal_cents: 0 });

    const v = (res.data as { version: number }).version;
    expect((await cancel(cashier.client, { orderId: o.orderId, version: v })).error?.message).toBe("conflict");
    const addAfter = await a.client.rpc("add_item", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_expected_version: v,
      p_product: cat.bebida,
      p_qty: 1,
      p_note: null,
      p_modifier_ids: [],
    });
    expect(addAfter.error?.message).toBe("conflict");
    expect((await voidItem(a.client, { orderId: o.orderId, version: v }, line.item_id)).error?.message).toBe("conflict");
  });

  it("si todas las líneas enviadas ya se anularon, la cuenta se cancela sin autorización", async () => {
    const { o, l1, l2 } = await sentOrder();
    let res = await voidItem(a.client, o, l1);
    o.version = (res.data as { version: number }).version;
    res = await voidItem(a.client, o, l2);
    o.version = (res.data as { version: number }).version;
    const done = await cancel(cashier.client, o);
    expect(done.error).toBeNull();
    // Ya no queda nada activo: no hay nada que anular ni que autorizar.
    expect(done.data).toMatchObject({ status: "cancelled", voided_items: 0 });
    expect(await orderRow(o.orderId)).toMatchObject({ status: "cancelled", total_cents: 0 });
  });

  it("anuladas las enviadas, la línea sin enviar que queda se anula sin autorización y la cuenta suma 0", async () => {
    const { o, l1, l2 } = await sentOrder();
    let res = await voidItem(a.client, o, l1);
    o.version = (res.data as { version: number }).version;
    res = await voidItem(a.client, o, l2);
    o.version = (res.data as { version: number }).version;
    const unsent = await add(o, cat.bebida, 2);
    const done = await cancel(cashier.client, o);
    expect(done.error).toBeNull();
    expect(done.data).toMatchObject({ status: "cancelled", voided_items: 1 });
    expect((await itemRow(unsent.item_id)).status).toBe("void");
    expect(await orderRow(o.orderId)).toMatchObject({ total_cents: 0, tax_cents: 0 });
  });

  it("otro negocio no puede cancelar la cuenta", async () => {
    const { o, l1 } = await sentOrder();
    const res = await cancel(b.client, o, null, "Se fueron", o.version, b.orgId);
    expect(res.error?.message).toBe("not_found");
    expect((await cancel(b.client, o)).error?.message).toBe("forbidden");
    expect((await itemRow(l1)).status).toBe("active");
  });
});

describe("funciones nuevas: privilegios", () => {
  it("void_item solo para sesiones; la clave anónima no puede; consume y pin_authorize solo service_role", async () => {
    const o = { orderId: randomUUID(), version: 1 };
    const anon = await voidItem(anonClient(), o, randomUUID());
    expect(anon.error).not.toBeNull();
    for (const [fn, args] of [
      ["consume_pin_authorization", { p_org: a.orgId, p_requester: a.membershipId, p_authorization: randomUUID(), p_permission: "sale.cancel", p_subject: null }],
      ["pin_authorize", { p_org: a.orgId, p_requester: a.membershipId, p_membership: manager.membershipId, p_pin_hash: "x", p_permission: "sale.cancel", p_subject: null }],
      ["pin_authorize", { p_org: a.orgId, p_requester: a.membershipId, p_membership: manager.membershipId, p_pin_hash: "x", p_permission: "sale.cancel", p_subject: randomUUID(), p_subject_version: 1 }],
    ] as const) {
      const res = await a.client.rpc(fn, args);
      expect(res.error?.code, fn).toBe("42501");
    }
  });
});
