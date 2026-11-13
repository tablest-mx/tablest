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
import { addOk, freshOrder, one, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";

/**
 * Bloque 3B, Tarea 2 (migración 0024): el comprobante de gerente queda atado EN LA BASE
 * al motivo y al importe que el gerente vio, además del sujeto y la versión (0019, 0022).
 * `_consume_subject_authorization` deja de fijar `sale.cancel`: recibe el permiso, y las
 * operaciones de los bloques siguientes (descuento, quitar promoción, reembolso) la llaman
 * con el suyo. Aquí se ataca la función interna con el rol de servicio, y `void_item` y
 * `cancel_order` con la sesión de un cajero.
 */

vi.mock("@/lib/supabase/server", async () => {
  const { adminClient: admin } = await import("./helpers");
  return { createServerClient: async () => null, createAdminClient: () => admin() };
});
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => null }));

import { hashPin } from "@/lib/auth/pin";

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember; // order.manage, sin sale.cancel
let cashier2: OrgMember;
let cashierB: OrgMember;
let manager: Mgr;
let managerB: Mgr;
let cat: KitchenCatalog;
let pg: Client;
const orgIds: string[] = [];
const userIds: string[] = [];

interface Mgr extends OrgMember {
  pin: string;
}

const db = () => adminClient();

let pinSeq = 520000;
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

interface Issue {
  org?: OrgWithOwner;
  requester?: OrgMember;
  mgr?: Mgr;
  permission?: string;
  subject?: string | null;
  version?: number | null;
  reason?: string | null;
  amount?: number | null;
}

/** Llama a `pin_authorize` tal cual (rol de servicio, PIN real del gerente): fila {status, authorization_id}. */
async function issueRaw(i: Issue): Promise<{ status: string; authorization_id: string | null }> {
  const org = i.org ?? a;
  const mgr = i.mgr ?? manager;
  const res = await db().rpc("pin_authorize", {
    p_org: org.orgId,
    p_requester: (i.requester ?? cashier).membershipId,
    p_membership: mgr.membershipId,
    p_pin_hash: await hashPin(org.orgId, mgr.pin),
    p_permission: i.permission ?? "sale.cancel",
    p_subject: i.subject ?? null,
    p_subject_version: i.version ?? null,
    p_subject_reason: i.reason ?? null,
    p_subject_amount_cents: i.amount ?? null,
  });
  if (res.error) throw new Error(`pin_authorize: ${res.error.message}`);
  const row = (Array.isArray(res.data) ? res.data[0] : res.data) as { status: string; authorization_id: string | null };
  return row;
}

/** Comprobante emitido; lanza si la base no lo emitió. */
async function issue(i: Issue): Promise<string> {
  const row = await issueRaw(i);
  if (row.status !== "ok" || !row.authorization_id) throw new Error(`comprobante: ${row.status}`);
  return row.authorization_id;
}

interface Consume {
  org?: string;
  requester?: string;
  permission?: string | null;
  subject?: string | null;
  version?: number | null;
  versionRequired?: boolean | null;
  reason?: string | null;
  amount?: number | null;
}

/** La función interna, con el rol de servicio: devuelve la membresía que autorizó o null. */
async function consume(id: string | null, c: Consume): Promise<string | null> {
  const res = await db().rpc("_consume_subject_authorization", {
    p_org: c.org ?? a.orgId,
    p_requester: c.requester ?? cashier.membershipId,
    p_authorization: id,
    p_permission: c.permission === undefined ? "discount.apply" : c.permission,
    p_subject: c.subject === undefined ? null : c.subject,
    p_version: c.version === undefined ? 3 : c.version,
    p_version_required: c.versionRequired === undefined ? true : c.versionRequired,
    p_reason: c.reason === undefined ? "Cliente frecuente" : c.reason,
    p_amount_cents: c.amount === undefined ? 2350 : c.amount,
  });
  if (res.error) throw new Error(`_consume_subject_authorization: ${res.error.message}`);
  return res.data as string | null;
}

const stored = (id: string) =>
  one(
    db()
      .from("pin_authorizations")
      .select("subject_id, subject_version, subject_reason, subject_amount_cents, used_at")
      .eq("id", id)
      .single<{
        subject_id: string | null;
        subject_version: number | null;
        subject_reason: string | null;
        subject_amount_cents: number | null;
        used_at: string | null;
      }>(),
    "comprobante",
  );
const usedAt = async (id: string) => (await stored(id)).used_at;

const issuedCount = async (mgr: Mgr = manager) =>
  (await db().from("pin_authorizations").select("id", { count: "exact", head: true }).eq("authorized_by", mgr.membershipId)).count;
const failedAttempts = async (mgr: Mgr = manager) =>
  (
    await one(
      db().from("memberships").select("pin_failed_attempts").eq("id", mgr.membershipId).single<{ pin_failed_attempts: number }>(),
      "gerente",
    )
  ).pin_failed_attempts;

type Ord = { orderId: string; version: number };

/** Cuenta con dos líneas enviadas (quesadilla x2 con rajas = 9000, bebida = 3500). */
async function sentOrder(): Promise<{ o: Ord; l1: string; l2: string }> {
  const o = await freshOrder(a);
  const l1 = await addOk(a.orgId, a.client, o, cat.quesadilla, 2, [cat.rajas]);
  const l2 = await addOk(a.orgId, a.client, o, cat.bebida, 1, []);
  const res = await a.client.rpc("send_to_kitchen", { p_org: a.orgId, p_order: o.orderId, p_expected_version: o.version });
  if (res.error) throw new Error(`send_to_kitchen: ${res.error.message}`);
  o.version = (res.data as { version: number }).version;
  return { o, l1: l1.item_id, l2: l2.item_id };
}

const voidItem = (client: SupabaseClient, o: Ord, item: string, reason: string | null, authorization: string | null) =>
  client.rpc("void_item", {
    p_org: a.orgId,
    p_order: o.orderId,
    p_item: item,
    p_expected_version: o.version,
    p_reason: reason,
    p_authorization: authorization,
  });

const cancel = (client: SupabaseClient, o: Ord, reason: string | null, authorization: string | null) =>
  client.rpc("cancel_order", {
    p_org: a.orgId,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_reason: reason,
    p_authorization: authorization,
  });

const itemRow = (id: string) =>
  one(db().from("order_items").select("*").eq("id", id).single<Record<string, unknown>>(), "línea");
const orderRow = (id: string) =>
  one(db().from("orders").select("*").eq("id", id).single<Record<string, unknown>>(), "cuenta");

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Comprobante A ${run}`);
  b = await createOrgWithOwner(`Comprobante B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  cashier2 = await createOrgMember(a.orgId, "cashier");
  cashierB = await createOrgMember(b.orgId, "cashier");
  userIds.push(cashier.userId, cashier2.userId, cashierB.userId);
  manager = await managerWithPin(a);
  managerB = await managerWithPin(b);
  cat = await seedKitchenCatalog(a.orgId);
  pg = new Client({ connectionString: loadLocalEnv().dbUrl });
  await pg.connect();
}, 120_000);

afterAll(async () => {
  await pg?.end();
  await cleanup(orgIds, userIds);
});

describe("void_item y cancel_order: el motivo del comprobante es el de la operación", () => {
  it("un comprobante con otro motivo se rechaza en void_item y en cancel_order y sigue sin gastar", async () => {
    const { o, l1 } = await sentOrder();
    const rLine = await issue({ subject: l1, reason: "Se cayó" });
    const rOrder = await issue({ subject: o.orderId, version: o.version, reason: "Se fueron" });

    for (const other of ["Cortesía del gerente", "se cayó", "Se cayó.", "Se  cayó", "Se fueron"]) {
      const res = await voidItem(cashier.client, o, l1, other, rLine);
      expect(res.error?.message, other).toBe("forbidden");
      expect(res.error?.code, other).toBe("42501");
    }
    for (const other of ["Robo hormiga", "se fueron", "Se fueron sin pagar", "Se cayó"]) {
      const res = await cancel(cashier.client, o, other, rOrder);
      expect(res.error?.message, other).toBe("forbidden");
      expect(res.error?.code, other).toBe("42501");
    }
    expect(await usedAt(rLine)).toBeNull();
    expect(await usedAt(rOrder)).toBeNull();
    expect(await itemRow(l1)).toMatchObject({ status: "active", void_reason: null, authorized_by: null });
    expect(await orderRow(o.orderId)).toMatchObject({ status: "open", version: o.version, cancel_reason: null, authorized_by: null });

    // Los rechazos no gastaron nada: con el motivo que el gerente vio, cada uno sirve.
    const ok = await voidItem(cashier.client, o, l1, "Se cayó", rLine);
    expect(ok.error).toBeNull();
    expect(await itemRow(l1)).toMatchObject({ status: "void", void_reason: "Se cayó", authorized_by: manager.membershipId });
    expect(await usedAt(rLine)).not.toBeNull();
    // La anulación subió la versión: el comprobante de la cuenta (de la versión anterior) ya no sirve.
    o.version = (ok.data as { version: number }).version;
    expect((await cancel(cashier.client, o, "Se fueron", rOrder)).error?.message).toBe("forbidden");
    expect(await usedAt(rOrder)).toBeNull();
  });

  it("con el mismo motivo (con espacios alrededor) se acepta", async () => {
    const x = await sentOrder();
    const rLine = await issue({ subject: x.l1, reason: "   Se cayó al piso  " });
    expect((await stored(rLine)).subject_reason).toBe("Se cayó al piso");
    const voided = await voidItem(cashier.client, x.o, x.l1, " Se cayó al piso   ", rLine);
    expect(voided.error).toBeNull();
    expect(await itemRow(x.l1)).toMatchObject({
      status: "void",
      void_reason: "Se cayó al piso",
      voided_by: cashier.membershipId,
      authorized_by: manager.membershipId,
    });
    expect(await usedAt(rLine)).not.toBeNull();

    const y = await sentOrder();
    const rOrder = await issue({ subject: y.o.orderId, version: y.o.version, reason: "Se fueron  " });
    const done = await cancel(cashier.client, y.o, "  Se fueron", rOrder);
    expect(done.error).toBeNull();
    expect(await orderRow(y.o.orderId)).toMatchObject({
      status: "cancelled",
      cancel_reason: "Se fueron",
      cancelled_by: cashier.membershipId,
      authorized_by: manager.membershipId,
    });
    expect(await usedAt(rOrder)).not.toBeNull();
  });

  it("un comprobante sin motivo ya no sirve para anular", async () => {
    const { o, l1 } = await sentOrder();
    const rLine = await issue({ subject: l1 });
    const rLineV = await issue({ subject: l1, version: o.version });
    const rOrder = await issue({ subject: o.orderId, version: o.version });
    expect(await stored(rLine)).toMatchObject({ subject_id: l1, subject_reason: null, subject_amount_cents: null });
    for (const r of [rLine, rLineV]) {
      const res = await voidItem(cashier.client, o, l1, "Se cayó", r);
      expect(res.error?.message).toBe("forbidden");
      expect(res.error?.code).toBe("42501");
      expect(await usedAt(r)).toBeNull();
    }
    const res = await cancel(cashier.client, o, "Se fueron", rOrder);
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
    expect(await usedAt(rOrder)).toBeNull();
    expect((await itemRow(l1)).status).toBe("active");
    expect(await orderRow(o.orderId)).toMatchObject({ status: "open", version: o.version });
  });

  it("un comprobante que trae importe no sirve para anular ni cancelar (esas operaciones no llevan importe)", async () => {
    const { o, l1 } = await sentOrder();
    const rLine = await issue({ subject: l1, reason: "Se cayó", amount: 9000 });
    const rZero = await issue({ subject: l1, reason: "Se cayó", amount: 0 });
    const rOrder = await issue({ subject: o.orderId, version: o.version, reason: "Se fueron", amount: 12500 });
    for (const r of [rLine, rZero]) {
      expect((await voidItem(cashier.client, o, l1, "Se cayó", r)).error?.message).toBe("forbidden");
      expect(await usedAt(r)).toBeNull();
    }
    expect((await cancel(cashier.client, o, "Se fueron", rOrder)).error?.message).toBe("forbidden");
    expect(await usedAt(rOrder)).toBeNull();
    expect((await itemRow(l1)).status).toBe("active");
    expect((await orderRow(o.orderId)).status).toBe("open");
  });

  it("un comprobante de otro permiso con sujeto, versión y motivo correctos no anula ni cancela", async () => {
    const { o, l1 } = await sentOrder();
    const rLine = await issue({ subject: l1, reason: "Se cayó", permission: "discount.apply" });
    const rOrder = await issue({ subject: o.orderId, version: o.version, reason: "Se fueron", permission: "sale.refund" });
    expect((await voidItem(cashier.client, o, l1, "Se cayó", rLine)).error?.message).toBe("forbidden");
    expect((await cancel(cashier.client, o, "Se fueron", rOrder)).error?.message).toBe("forbidden");
    expect(await usedAt(rLine)).toBeNull();
    expect(await usedAt(rOrder)).toBeNull();
  });

  it("dos cancelaciones simultáneas con el mismo comprobante y el mismo motivo: exactamente una gana", async () => {
    const { o } = await sentOrder();
    const r = await issue({ subject: o.orderId, version: o.version, reason: "Se fueron" });
    const both = await Promise.all([cancel(cashier.client, o, "Se fueron", r), cancel(cashier.client, o, "Se fueron", r)]);
    expect(both.filter((x) => x.error === null)).toHaveLength(1);
    expect(both.find((x) => x.error !== null)?.error?.message).toMatch(/^(stale|conflict|forbidden)$/);
    expect(await orderRow(o.orderId)).toMatchObject({ status: "cancelled", version: o.version + 1 });
  });
});

describe("consume_pin_authorization (genérica): no canjea comprobantes atados", () => {
  const generic = async (id: string, subject: string | null) => {
    const res = await db().rpc("consume_pin_authorization", {
      p_org: a.orgId,
      p_requester: cashier.membershipId,
      p_authorization: id,
      p_permission: "discount.apply",
      p_subject: subject,
    });
    if (res.error) throw new Error(`consume_pin_authorization: ${res.error.message}`);
    return res.data as string | null;
  };

  it.each([
    ["motivo", { reason: "Cliente frecuente" }],
    ["importe", { amount: 500 }],
    ["versión", { version: 3 }],
    ["motivo, importe y versión", { reason: "Cliente frecuente", amount: 500, version: 3 }],
  ] as [string, Issue][])("un comprobante con %s se rechaza sin gastarlo", async (_n, over) => {
    const subject = randomUUID();
    const r = await issue({ permission: "discount.apply", subject, ...over });
    expect(await generic(r, subject)).toBeNull();
    expect(await usedAt(r)).toBeNull();
  });

  it("un comprobante atado sigue sirviendo para la interna después del rechazo", async () => {
    const subject = randomUUID();
    const r = await issue({ permission: "discount.apply", subject, version: 3, reason: "Cliente frecuente", amount: 500 });
    expect(await generic(r, subject)).toBeNull();
    expect(await consume(r, { subject, amount: 500 })).toBe(manager.membershipId);
  });

  it("uno solo con sujeto, o sin sujeto, se canjea como antes", async () => {
    const subject = randomUUID();
    const bound = await issue({ permission: "discount.apply", subject });
    expect(await generic(bound, subject)).toBe(manager.membershipId);
    expect(await usedAt(bound)).not.toBeNull();
    const free = await issue({ permission: "discount.apply" });
    expect(await generic(free, null)).toBe(manager.membershipId);
  });
});

describe("_consume_subject_authorization (interna, rol de servicio)", () => {
  const SUBJECT = () => randomUUID();
  /** Comprobante de descuento: sujeto, versión 3, motivo "Cliente frecuente", importe 2350. */
  const discountReceipt = (subject: string, over: Issue = {}) =>
    issue({ permission: "discount.apply", subject, version: 3, reason: "Cliente frecuente", amount: 2350, ...over });

  it("guarda sujeto, versión, motivo recortado e importe", async () => {
    const subject = SUBJECT();
    const r = await discountReceipt(subject, { reason: "  Cliente frecuente " });
    expect(await stored(r)).toEqual({
      subject_id: subject,
      subject_version: 3,
      subject_reason: "Cliente frecuente",
      subject_amount_cents: 2350,
      used_at: null,
    });
  });

  it("importe distinto, versión distinta, otro sujeto y otro permiso se rechazan sin gastar", async () => {
    const subject = SUBJECT();
    const r = await discountReceipt(subject);
    const rejected: [string, Consume][] = [
      ["importe mayor", { subject, amount: 2351 }],
      ["importe menor", { subject, amount: 2349 }],
      ["importe cero", { subject, amount: 0 }],
      ["sin importe", { subject, amount: null }],
      ["versión anterior", { subject, version: 2 }],
      ["versión siguiente", { subject, version: 4 }],
      ["versión nula", { subject, version: null }],
      ["versión no exigida pero distinta", { subject, version: 4, versionRequired: false }],
      ["versión exigida nula", { subject, versionRequired: null }],
      ["otro sujeto", { subject: SUBJECT() }],
      ["sin sujeto", { subject: null }],
      ["otro permiso", { subject, permission: "sale.cancel" }],
      ["otro permiso (promoción)", { subject, permission: "promotion.remove" }],
      ["permiso nulo", { subject, permission: null }],
      ["permiso inexistente", { subject, permission: "no.existe" }],
      ["otro motivo", { subject, reason: "Cortesía" }],
      ["motivo con otra capitalización", { subject, reason: "cliente frecuente" }],
      ["motivo nulo", { subject, reason: null }],
      ["motivo vacío", { subject, reason: "" }],
      ["otro negocio", { subject, org: b.orgId }],
      ["otro negocio y su cajero", { subject, org: b.orgId, requester: cashierB.membershipId }],
      ["pedido por otra persona", { subject, requester: cashier2.membershipId }],
      ["pedido por el gerente que autorizó", { subject, requester: manager.membershipId }],
    ];
    for (const [what, c] of rejected) {
      expect(await consume(r, c), what).toBeNull();
      expect(await usedAt(r), `${what}: no se gasta`).toBeNull();
    }
    expect(await consume(null, { subject })).toBeNull();
    expect(await consume(randomUUID(), { subject })).toBeNull();

    // Tras todos los rechazos, el canje exacto sirve una vez (con espacios alrededor del motivo) y solo una.
    expect(await consume(r, { subject, reason: "  Cliente frecuente  " })).toBe(manager.membershipId);
    expect(await usedAt(r)).not.toBeNull();
    expect(await consume(r, { subject })).toBeNull();
  });

  it("un comprobante sin importe solo sirve cuando la operación no lleva importe, y al revés", async () => {
    const subject = SUBJECT();
    const noAmount = await discountReceipt(subject, { amount: null });
    expect(await consume(noAmount, { subject })).toBeNull();
    expect(await consume(noAmount, { subject, amount: 0 })).toBeNull();
    expect(await usedAt(noAmount)).toBeNull();
    expect(await consume(noAmount, { subject, amount: null })).toBe(manager.membershipId);

    // Importe 0 es un importe (p. ej. una promoción que hoy no descuenta nada): no equivale a "sin importe".
    const zero = await discountReceipt(subject, { amount: 0 });
    expect(await consume(zero, { subject, amount: null })).toBeNull();
    expect(await usedAt(zero)).toBeNull();
    expect(await consume(zero, { subject, amount: 0 })).toBe(manager.membershipId);
  });

  it("la versión: uno sin versión solo vale si no se exige; uno con versión, solo en esa", async () => {
    const subject = SUBJECT();
    const plain = await discountReceipt(subject, { version: null });
    expect(await consume(plain, { subject, versionRequired: true })).toBeNull();
    expect(await usedAt(plain)).toBeNull();
    expect(await consume(plain, { subject, versionRequired: false })).toBe(manager.membershipId);

    const versioned = await discountReceipt(subject);
    expect(await consume(versioned, { subject, version: 4, versionRequired: false })).toBeNull();
    expect(await consume(versioned, { subject, version: 3, versionRequired: false })).toBe(manager.membershipId);
  });

  it("vencido, de otro negocio, o con el autorizador desactivado o sin el permiso: null sin gastar", async () => {
    const subject = SUBJECT();
    const expired = await discountReceipt(subject);
    await db().from("pin_authorizations").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("id", expired);
    expect(await consume(expired, { subject })).toBeNull();
    expect(await usedAt(expired)).toBeNull();

    // Emitido en el negocio B con los mismos datos: no sirve en A ni cruzando cajero y negocio.
    const foreign = await discountReceipt(subject, { org: b, requester: cashierB, mgr: managerB });
    expect(await consume(foreign, { subject })).toBeNull();
    expect(await consume(foreign, { subject, requester: cashierB.membershipId })).toBeNull();
    expect(await consume(foreign, { subject, org: b.orgId })).toBeNull();
    expect(await usedAt(foreign)).toBeNull();
    expect(await consume(foreign, { subject, org: b.orgId, requester: cashierB.membershipId })).toBe(managerB.membershipId);

    // El rol del gerente pierde el permiso después de emitir.
    const r = await discountReceipt(subject);
    const del = await db().from("role_permissions").delete().eq("org_id", a.orgId).eq("role", "manager").eq("permission_key", "discount.apply");
    expect(del.error).toBeNull();
    try {
      expect(await consume(r, { subject })).toBeNull();
      expect(await usedAt(r)).toBeNull();
    } finally {
      const back = await db().from("role_permissions").insert({ org_id: a.orgId, role: "manager", permission_key: "discount.apply" });
      expect(back.error).toBeNull();
    }

    // El gerente que autorizó se desactiva; y quien lo pidió, también.
    const m = await managerWithPin(a);
    const byGone = await discountReceipt(subject, { mgr: m });
    await db().from("memberships").update({ active: false }).eq("id", m.membershipId);
    expect(await consume(byGone, { subject })).toBeNull();
    expect(await usedAt(byGone)).toBeNull();

    const leaver = await createOrgMember(a.orgId, "cashier");
    userIds.push(leaver.userId);
    const forLeaver = await discountReceipt(subject, { requester: leaver });
    await db().from("memberships").update({ active: false }).eq("id", leaver.membershipId);
    expect(await consume(forLeaver, { subject, requester: leaver.membershipId })).toBeNull();
    expect(await usedAt(forLeaver)).toBeNull();

    // Devuelto el permiso, el comprobante vigente sigue sirviendo.
    expect(await consume(r, { subject })).toBe(manager.membershipId);
  });

  it("diez canjes simultáneos del mismo comprobante: exactamente uno lo obtiene", async () => {
    for (let round = 0; round < 3; round++) {
      const subject = SUBJECT();
      const r = await discountReceipt(subject);
      const results = await Promise.all(Array.from({ length: 10 }, () => consume(r, { subject })));
      expect(results.filter((x) => x === manager.membershipId), `ronda ${round}`).toHaveLength(1);
      expect(results.filter((x) => x === null), `ronda ${round}`).toHaveLength(9);
    }
  });

  it("si la transacción de la operación se deshace después de canjear, el comprobante queda sin gastar", async () => {
    const subject = SUBJECT();
    const r = await discountReceipt(subject);
    await pg.query("begin");
    try {
      const { rows } = await pg.query<{ by: string | null }>(
        `select public._consume_subject_authorization($1, $2, $3, 'discount.apply', $4, 3, true, 'Cliente frecuente', 2350) as by`,
        [a.orgId, cashier.membershipId, r, subject],
      );
      expect(rows[0].by).toBe(manager.membershipId);
    } finally {
      await pg.query("rollback");
    }
    expect(await usedAt(r)).toBeNull();
    expect(await consume(r, { subject })).toBe(manager.membershipId);
  });

  it("el canje deja rastro en la bitácora con quién autorizó y quién pidió", async () => {
    const subject = SUBJECT();
    const r = await discountReceipt(subject);
    const count = async () =>
      (
        await pg.query<{ n: number }>(
          `select count(*)::int as n from public.access_log
            where org_id = $1 and membership_id = $2 and actor_membership_id = $3
              and event = 'pin_authorization_used' and detail = 'discount.apply'`,
          [a.orgId, manager.membershipId, cashier.membershipId],
        )
      ).rows[0].n;
    const before = await count();
    expect(await consume(r, { subject, amount: 1 })).toBeNull();
    expect(await count()).toBe(before);
    expect(await consume(r, { subject })).toBe(manager.membershipId);
    expect(await count()).toBe(before + 1);
  });
});

describe("pin_authorize: motivo e importe al emitir", () => {
  it("motivo o importe sin sujeto se rechazan al emitir", async () => {
    const issued = await issuedCount();
    const attempts = await failedAttempts();
    expect((await issueRaw({ reason: "Se cayó" })).status).toBe("invalid");
    expect((await issueRaw({ amount: 100 })).status).toBe("invalid");
    expect((await issueRaw({ amount: 0 })).status).toBe("invalid");
    expect((await issueRaw({ reason: "Se cayó", amount: 100 })).status).toBe("invalid");
    expect(await issuedCount()).toBe(issued);
    expect(await failedAttempts()).toBe(attempts);

    // La tabla tampoco lo admite, ni siquiera escribiendo directamente como administrador.
    const base = `insert into public.pin_authorizations
      (org_id, authorized_by, requested_by, permission_key, expires_at, subject_id, subject_reason, subject_amount_cents)
      values ($1, $2, $3, 'sale.cancel', now() + interval '2 minutes', $4, $5, $6)`;
    const args = [a.orgId, manager.membershipId, cashier.membershipId];
    for (const [what, tail] of [
      ["motivo sin sujeto", [null, "Se cayó", null]],
      ["importe sin sujeto", [null, null, 100]],
      ["importe negativo", [randomUUID(), "Se cayó", -1]],
      ["motivo vacío", [randomUUID(), "", null]],
      ["motivo sin recortar", [randomUUID(), " Se cayó ", null]],
      ["motivo de 201", [randomUUID(), "x".repeat(201), null]],
    ] as const) {
      await expect(pg.query(base, [...args, ...tail]), what).rejects.toMatchObject({ code: "23514" });
    }
  });

  it("motivo de 201 caracteres es invalid", async () => {
    const subject = randomUUID();
    const issued = await issuedCount();
    const attempts = await failedAttempts();
    expect((await issueRaw({ subject, reason: "x".repeat(201) })).status).toBe("invalid");
    // El límite se mide ya recortado: 200 más espacios alrededor sí entra.
    const ok = await issueRaw({ subject, reason: `  ${"x".repeat(200)}  ` });
    expect(ok.status).toBe("ok");
    expect((await stored(ok.authorization_id!)).subject_reason).toBe("x".repeat(200));
    // Vacío o solo espacios no es un motivo.
    expect((await issueRaw({ subject, reason: "" })).status).toBe("invalid");
    expect((await issueRaw({ subject, reason: "    " })).status).toBe("invalid");
    expect(await issuedCount()).toBe(issued! + 1);
    expect(await failedAttempts()).toBe(attempts);
  });

  it("importe negativo es invalid; cero y positivo se guardan", async () => {
    const subject = randomUUID();
    const issued = await issuedCount();
    expect((await issueRaw({ subject, reason: "Cortesía", amount: -1 })).status).toBe("invalid");
    expect(await issuedCount()).toBe(issued);
    const zero = await issue({ subject, reason: "Cortesía", amount: 0 });
    expect((await stored(zero)).subject_amount_cents).toBe(0);
    const big = await issue({ subject, reason: "Cortesía", amount: 2_147_483_647 });
    expect((await stored(big)).subject_amount_cents).toBe(2_147_483_647);
    // Un importe sin motivo es válido al emitir (cada operación exige después su motivo).
    const bare = await issue({ subject, amount: 500 });
    expect(await stored(bare)).toMatchObject({ subject_reason: null, subject_amount_cents: 500 });
  });

  it("el motivo y el importe no cambian las reglas del PIN: uno equivocado suma intento y no emite", async () => {
    const m = await managerWithPin(a);
    const res = await db().rpc("pin_authorize", {
      p_org: a.orgId,
      p_requester: cashier.membershipId,
      p_membership: m.membershipId,
      p_pin_hash: await hashPin(a.orgId, "999999"),
      p_permission: "discount.apply",
      p_subject: randomUUID(),
      p_subject_version: 1,
      p_subject_reason: "Cortesía",
      p_subject_amount_cents: 100,
    });
    expect(res.error).toBeNull();
    expect((res.data as { status: string }[])[0].status).toBe("invalid");
    expect(await failedAttempts(m)).toBe(1);
    expect(await issuedCount(m)).toBe(0);
  });

  it("un cajero no se autoriza a sí mismo ni a otro: quien firma debe ser gerente o dueño con ese permiso", async () => {
    const res = await db().rpc("pin_authorize", {
      p_org: a.orgId,
      p_requester: cashier.membershipId,
      p_membership: cashier.membershipId,
      p_pin_hash: await hashPin(a.orgId, "123456"),
      p_permission: "sale.cancel",
      p_subject: randomUUID(),
      p_subject_version: 1,
      p_subject_reason: "Se cayó",
      p_subject_amount_cents: null,
    });
    expect(res.error).toBeNull();
    expect((res.data as { status: string }[])[0].status).toBe("no_permission");
    // Un gerente de otro negocio tampoco firma en este.
    expect((await issueRaw({ mgr: managerB, subject: randomUUID(), reason: "Se cayó" })).status).toBe("invalid");
  });
});

describe("privilegios y firmas", () => {
  it("pin_authorize y la interna no son ejecutables por authenticated", async () => {
    const authorize = {
      p_org: a.orgId,
      p_requester: a.membershipId,
      p_membership: manager.membershipId,
      p_pin_hash: "x",
      p_permission: "sale.cancel",
      p_subject: randomUUID(),
      p_subject_version: 1,
      p_subject_reason: "Se cayó",
      p_subject_amount_cents: 100,
    };
    const internal = {
      p_org: a.orgId,
      p_requester: a.membershipId,
      p_authorization: randomUUID(),
      p_permission: "sale.cancel",
      p_subject: randomUUID(),
      p_version: 1,
      p_version_required: false,
      p_reason: "Se cayó",
      p_amount_cents: null,
    };
    for (const client of [a.client, cashier.client, manager.client, anonClient()]) {
      expect((await client.rpc("pin_authorize", authorize)).error?.code).toBe("42501");
      expect((await client.rpc("_consume_subject_authorization", internal)).error?.code).toBe("42501");
    }
    const { rows } = await pg.query<{ name: string; args: string; definer: boolean; config: string[] | null; auth: boolean; anon: boolean; pub: boolean; service: boolean }>(
      `select p.proname as name, pg_get_function_identity_arguments(p.oid) as args, p.prosecdef as definer, p.proconfig as config,
              has_function_privilege('authenticated', p.oid, 'execute') as auth,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('public', p.oid, 'execute') as pub,
              has_function_privilege('service_role', p.oid, 'execute') as service
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace
          and p.proname in ('pin_authorize', '_consume_subject_authorization')
        order by p.proname`,
    );
    // Una sola firma de cada una: las de la 0022 ya no existen.
    expect(rows.map((r) => [r.name, r.args])).toEqual([
      [
        "_consume_subject_authorization",
        "p_org uuid, p_requester uuid, p_authorization uuid, p_permission text, p_subject uuid, p_version integer, p_version_required boolean, p_reason text, p_amount_cents integer",
      ],
      [
        "pin_authorize",
        "p_org uuid, p_requester uuid, p_membership uuid, p_pin_hash text, p_permission text, p_subject uuid, p_subject_version integer, p_subject_reason text, p_subject_amount_cents integer",
      ],
    ]);
    for (const r of rows) {
      expect(r, r.name).toMatchObject({ definer: true, auth: false, anon: false, pub: false, service: true });
      expect(r.config, r.name).toContain('search_path=""');
    }
  });

  it("void_item y cancel_order conservan su firma pública, security definer y search_path vacío", async () => {
    const { rows } = await pg.query<{ name: string; args: string; definer: boolean; config: string[] | null; auth: boolean; anon: boolean }>(
      `select p.proname as name, pg_get_function_identity_arguments(p.oid) as args, p.prosecdef as definer, p.proconfig as config,
              has_function_privilege('authenticated', p.oid, 'execute') as auth,
              has_function_privilege('anon', p.oid, 'execute') as anon
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace and p.proname in ('void_item', 'cancel_order')
        order by p.proname`,
    );
    expect(rows.map((r) => [r.name, r.args])).toEqual([
      ["cancel_order", "p_org uuid, p_order uuid, p_expected_version integer, p_reason text, p_authorization uuid"],
      ["void_item", "p_org uuid, p_order uuid, p_item uuid, p_expected_version integer, p_reason text, p_authorization uuid"],
    ]);
    for (const r of rows) {
      expect(r, r.name).toMatchObject({ definer: true, auth: true, anon: false });
      expect(r.config, r.name).toContain('search_path=""');
    }
  });

  it("nadie con sesión puede fijar motivo o importe en un comprobante por escritura directa", async () => {
    const r = await issue({ subject: randomUUID(), reason: "Se cayó", amount: 100 });
    for (const client of [a.client, cashier.client, manager.client]) {
      const upd = await client.from("pin_authorizations").update({ subject_reason: "Otro", subject_amount_cents: 1 }).eq("id", r).select("id");
      expect(upd.error?.code ?? (upd.data?.length === 0 ? "sin filas" : "escribió")).toMatch(/^(42501|sin filas)$/);
    }
    expect(await stored(r)).toMatchObject({ subject_reason: "Se cayó", subject_amount_cents: 100 });
  });
});
