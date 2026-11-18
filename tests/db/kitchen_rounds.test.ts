import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import {
  addOk as addOkRaw,
  freshOrder as freshOrderRaw,
  ins,
  one,
  seedKitchenCatalog,
  type FreshOrder,
  type KitchenCatalog,
} from "./helpers/orders";

/**
 * Pantalla de cocina, Tarea 2 (0043): rondas de cocina (`kitchen_rounds`), el gancho que las
 * crea al enviar o cobrar SOLO en modalidad `screen`, el cambio de estado versionado
 * (`set_kitchen_round_status`) y el tablero de la sucursal (`kitchen_board`).
 *
 * `send_to_kitchen` y `pay_order` no se reemplazan: sus suites (orders_kitchen, orders_pay...)
 * siguen pasando sin tocarlas. Aquí se comprueba además que en ambas modalidades devuelven lo
 * mismo que antes.
 */

let a: OrgWithOwner;
let b: OrgWithOwner;
let cook: OrgMember;
let cookB: OrgMember;
let cashier: OrgMember;
let waiter: OrgMember;
let manager: OrgMember;
let cat: KitchenCatalog;
let catB: KitchenCatalog;
const orgIds: string[] = [];
const userIds: string[] = [];

const db = () => adminClient();

interface KRow {
  order_id: string;
  round: number;
  org_id: string;
  branch_id: string;
  status: string;
  version: number;
  created_at: string;
  preparing_at: string | null;
  ready_at: string | null;
  updated_by: string | null;
}

interface Card {
  order_id: string;
  round: number;
  status: string;
  version: number;
  sent_at: string;
  preparing_at: string | null;
  ready_at: string | null;
  kind: string;
  table_name: string | null;
  takeout_number: number | null;
  customer_name: string | null;
  order_status: string;
  lines: {
    item_id: string;
    name: string;
    qty: number;
    note: string | null;
    voided: boolean;
    modifiers: { name: string; section_name: string | null }[];
  }[];
}

const setMode = async (org: OrgWithOwner, mode: "printer" | "screen") => {
  const r = await org.client.rpc("set_kitchen_mode", { p_org: org.orgId, p_mode: mode });
  if (r.error) throw new Error(`set_kitchen_mode: ${r.error.message}`);
};

const rounds = async (orderId: string): Promise<KRow[]> =>
  (
    await one(
      db().from("kitchen_rounds").select("*").eq("order_id", orderId).order("round"),
      "rondas",
    )
  ) as KRow[];

const fresh = (org: OrgWithOwner = a) => freshOrderRaw(org);
const add = (o: FreshOrder, product: string, qty = 1, mods: string[] = [], note: string | null = null, org = a) =>
  addOkRaw(org.orgId, org.client, o, product, qty, mods, note);

async function send(o: FreshOrder, org = a) {
  const res = await org.client.rpc("send_to_kitchen", {
    p_org: org.orgId,
    p_order: o.orderId,
    p_expected_version: o.version,
  });
  if (res.error) throw new Error(`send_to_kitchen: ${res.error.message}`);
  const data = res.data as { round: number; version: number; sent_at: string; items: unknown[] };
  o.version = data.version;
  return data;
}

async function pay(o: FreshOrder, org = a) {
  const total = (
    await one(db().from("orders").select("total_cents").eq("id", o.orderId).single<{ total_cents: number }>(), "total")
  ).total_cents;
  const res = await org.client.rpc("pay_order", {
    p_org: org.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_payments: [{ method: "cash", amount_cents: total, tip_cents: 0, received_cents: total, reference: null }],
    p_request_id: randomUUID(),
  });
  if (res.error) throw new Error(`pay_order: ${res.error.message}`);
  const data = res.data as { version: number; sent_round: number | null };
  o.version = data.version;
  return { data: res.data as Record<string, unknown>, total };
}

/**
 * `set_kitchen_round_status` (0044: atada a la sucursal). Sin `branch`, la sucursal de la cuenta
 * si es de `org` (lo que pide la app con la caja de esa sucursal); si no, la principal de `org`.
 */
const setStatus = async (
  client: SupabaseClient,
  orderId: string,
  round: number,
  status: unknown,
  version: unknown,
  org = a.orgId,
  branch?: string,
) => {
  let p_branch = branch;
  if (p_branch === undefined) {
    const own = await db().from("orders").select("branch_id").eq("org_id", org).eq("id", orderId).maybeSingle<{ branch_id: string }>();
    p_branch = own.data?.branch_id ?? (org === b.orgId ? b.branchId : a.branchId);
  }
  return client.rpc("set_kitchen_round_status", {
    p_org: org,
    p_branch,
    p_order: orderId,
    p_round: round,
    p_status: status,
    p_expected_version: version,
  });
};

const board = async (client: SupabaseClient, branch: string, org = a.orgId) =>
  client.rpc("kitchen_board", { p_org: org, p_branch: branch });

async function boardOk(branch: string, client: SupabaseClient = cook.client, org = a.orgId): Promise<Card[]> {
  const r = await board(client, branch, org);
  if (r.error) throw new Error(`kitchen_board: ${r.error.message}`);
  return r.data as Card[];
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Rondas A ${run}`);
  b = await createOrgWithOwner(`Rondas B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  cook = await createOrgMember(a.orgId, "cook");
  cookB = await createOrgMember(b.orgId, "cook");
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  manager = await createOrgMember(a.orgId, "manager");
  userIds.push(a.userId, b.userId, cook.userId, cookB.userId, cashier.userId, waiter.userId, manager.userId);
  cat = await seedKitchenCatalog(a.orgId);
  catB = await seedKitchenCatalog(b.orgId);
  await setMode(a, "screen");
  await setMode(b, "screen");
}, 60_000);

afterAll(async () => {
  await cleanup(orgIds, userIds);
}, 60_000);

describe("gancho: anular o editar después de enviar no crea ni cambia rondas", () => {
  it("anular una línea ya enviada no dispara el gancho: misma ronda, mismo estado y versión", async () => {
    const o = await fresh();
    const keep = await add(o, cat.bebida, 1);
    const gone = await add(o, cat.bebida, 2);
    await send(o);
    await setStatus(cook.client, o.orderId, 1, "preparing", 0);
    const before = await rounds(o.orderId);
    const v = await a.client.rpc("void_item", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_item: gone.item_id,
      p_expected_version: o.version,
      p_reason: "Se equivocó el mesero",
      p_authorization: null,
    });
    expect(v.error, v.error?.message).toBeNull();
    o.version = (v.data as { version: number }).version;
    expect(await rounds(o.orderId)).toEqual(before);
    expect(before.map((r) => [r.round, r.status, r.version])).toEqual([[1, "preparing", 1]]);
    // La tarjeta sigue (queda una línea activa) y muestra la anulada tachada.
    const [card] = (await boardOk(o.branch)).filter((c) => c.order_id === o.orderId);
    expect(card.lines.map((l) => [l.item_id, l.voided])).toEqual(
      expect.arrayContaining([
        [keep.item_id, false],
        [gone.item_id, true],
      ]),
    );
    // Una línea nueva sin enviar tampoco crea ronda hasta que se envía.
    await add(o, cat.bebida, 1);
    expect(await rounds(o.orderId)).toEqual(before);
  });
});

describe("gancho: la ronda nace al enviar o cobrar solo en modalidad screen", () => {
  it("screen: send_to_kitchen crea la ronda nueva (versión 0) en la sucursal de la cuenta", async () => {
    const o = await fresh();
    await add(o, cat.quesadilla, 2, [cat.rajas]);
    const sent = await send(o);
    expect(Object.keys(sent).sort()).toEqual(["items", "round", "sent_at", "version"]);
    const rows = await rounds(o.orderId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      order_id: o.orderId,
      round: 1,
      org_id: a.orgId,
      branch_id: o.branch,
      status: "new",
      version: 0,
      preparing_at: null,
      ready_at: null,
      updated_by: null,
    });
    expect(new Date(rows[0].created_at).getTime()).toBe(new Date(sent.sent_at).getTime());
    // Segunda ronda: otra fila.
    await add(o, cat.bebida, 1);
    await send(o);
    expect((await rounds(o.orderId)).map((r) => [r.round, r.status])).toEqual([
      [1, "new"],
      [2, "new"],
    ]);
  });

  it("printer (o sin fila de modalidad): enviar no crea ronda y devuelve lo mismo", async () => {
    await setMode(a, "printer");
    try {
      const o = await fresh();
      await add(o, cat.quesadilla, 1, [cat.rajas]);
      const sent = await send(o);
      expect(sent.round).toBe(1);
      expect(Object.keys(sent).sort()).toEqual(["items", "round", "sent_at", "version"]);
      expect(await rounds(o.orderId)).toEqual([]);
    } finally {
      await setMode(a, "screen");
    }
    // Negocio sin fila de modalidad.
    const c = await createOrgWithOwner(`Rondas sin modo ${randomUUID().slice(0, 6)}`);
    orgIds.push(c.orgId);
    userIds.push(c.userId);
    const catC = await seedKitchenCatalog(c.orgId);
    const o = await fresh(c);
    await add(o, catC.bebida, 1, [], null, c);
    await send(o, c);
    expect(await rounds(o.orderId)).toEqual([]);
  });

  it("screen: cobrar sin enviar crea la ronda que manda pay_order; cobrar sin pendientes no crea otra", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 2);
    const { data } = await pay(o);
    expect(Object.keys(data).sort()).toEqual(
      ["change_cents", "closed_at", "folio", "order_id", "sent_round", "tip_cents", "total_cents", "version"].sort(),
    );
    expect(data.sent_round).toBe(1);
    expect((await rounds(o.orderId)).map((r) => [r.round, r.status, r.branch_id])).toEqual([[1, "new", o.branch]]);

    const p = await fresh();
    await add(p, cat.bebida, 1);
    await send(p);
    const paid = await pay(p);
    expect(paid.data.sent_round).toBeNull();
    expect((await rounds(p.orderId)).map((r) => r.round)).toEqual([1]);
  });

  it("printer: cobrar sin enviar no crea ronda", async () => {
    await setMode(a, "printer");
    try {
      const o = await fresh();
      await add(o, cat.bebida, 1);
      const { data } = await pay(o);
      expect(data.sent_round).toBe(1);
      expect(await rounds(o.orderId)).toEqual([]);
    } finally {
      await setMode(a, "screen");
    }
  });

  it("una ronda ya existente (p. ej. sembrada a mano) no rompe el envío: on conflict do nothing", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    // El servidor deja la ronda 1 lista antes de enviar; el envío no la toca ni falla.
    const { error } = await db()
      .from("kitchen_rounds")
      .insert({ order_id: o.orderId, round: 1, org_id: a.orgId, branch_id: o.branch, status: "new" });
    expect(error).toBeNull();
    await db()
      .from("kitchen_rounds")
      .update({ status: "preparing", preparing_at: new Date().toISOString(), version: 1 })
      .eq("order_id", o.orderId);
    await send(o);
    expect((await rounds(o.orderId)).map((r) => [r.round, r.status, r.version])).toEqual([[1, "preparing", 1]]);
  });
});

describe("cambio de estado versionado", () => {
  it("cocina: nueva → en preparación → lista, y deshacer un paso a la vez", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    const step = async (status: string, version: number) => {
      const r = await setStatus(cook.client, o.orderId, 1, status, version);
      expect(r.error, `${status}: ${r.error?.message}`).toBeNull();
      return r.data as { status: string; version: number };
    };
    expect(await step("preparing", 0)).toEqual({ status: "preparing", version: 1 });
    let [row] = await rounds(o.orderId);
    expect(row.preparing_at).not.toBeNull();
    expect(row.ready_at).toBeNull();
    expect(row.updated_by).toBe(cook.membershipId);
    expect(await step("ready", 1)).toEqual({ status: "ready", version: 2 });
    [row] = await rounds(o.orderId);
    expect(row.ready_at).not.toBeNull();
    const preparingAt = row.preparing_at;
    // Deshacer: lista → en preparación (conserva la hora de inicio) → nueva.
    expect(await step("preparing", 2)).toEqual({ status: "preparing", version: 3 });
    [row] = await rounds(o.orderId);
    expect(row.ready_at).toBeNull();
    expect(row.preparing_at).toBe(preparingAt);
    expect(await step("new", 3)).toEqual({ status: "new", version: 4 });
    [row] = await rounds(o.orderId);
    expect(row).toMatchObject({ status: "new", preparing_at: null, ready_at: null, version: 4 });
  });

  it("dueño y gerente también cambian estados (tienen kitchen.manage)", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    expect((await setStatus(a.client, o.orderId, 1, "preparing", 0)).data).toEqual({ status: "preparing", version: 1 });
    expect((await setStatus(manager.client, o.orderId, 1, "ready", 1)).data).toEqual({ status: "ready", version: 2 });
  });

  it("saltos inválidos (nueva → lista, lista → nueva): conflict y nada cambia", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    const r = await setStatus(cook.client, o.orderId, 1, "ready", 0);
    expect(r.error?.message).toBe("conflict");
    await setStatus(cook.client, o.orderId, 1, "preparing", 0);
    await setStatus(cook.client, o.orderId, 1, "ready", 1);
    const back = await setStatus(cook.client, o.orderId, 1, "new", 2);
    expect(back.error?.message).toBe("conflict");
    expect((await rounds(o.orderId))[0]).toMatchObject({ status: "ready", version: 2 });
  });

  it("idempotente: pedir el estado que ya tiene devuelve el actual sin subir la versión", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    expect((await setStatus(cook.client, o.orderId, 1, "preparing", 0)).data).toEqual({ status: "preparing", version: 1 });
    // La misma pulsación repetida (reintento con la versión vieja) no falla ni cambia nada.
    expect((await setStatus(cook.client, o.orderId, 1, "preparing", 0)).data).toEqual({ status: "preparing", version: 1 });
    expect((await setStatus(cook.client, o.orderId, 1, "preparing", 1)).data).toEqual({ status: "preparing", version: 1 });
    expect((await rounds(o.orderId))[0].version).toBe(1);
  });

  it("versión vieja con otro destino: stale y nada cambia", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    await setStatus(cook.client, o.orderId, 1, "preparing", 0);
    const r = await setStatus(cook.client, o.orderId, 1, "new", 0);
    expect(r.error?.message).toBe("stale");
    expect((await rounds(o.orderId))[0]).toMatchObject({ status: "preparing", version: 1 });
  });

  it("dos tablets a la vez con la misma versión y destinos distintos: una gana, la otra recibe stale", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    await setStatus(cook.client, o.orderId, 1, "preparing", 0);
    const [x, y] = await Promise.all([
      setStatus(cook.client, o.orderId, 1, "ready", 1),
      setStatus(manager.client, o.orderId, 1, "new", 1),
    ]);
    const outcomes = [x, y].map((r) => r.error?.message ?? (r.data as { status: string }).status).sort();
    expect([["new", "stale"], ["ready", "stale"]]).toContainEqual(outcomes);
    expect((await rounds(o.orderId))[0].version).toBe(2);
  });

  it("entradas inválidas: invalid; ronda inexistente: not_found", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    for (const [status, version, round] of [
      ["done", 0, 1],
      ["", 0, 1],
      [null, 0, 1],
      ["preparing", null, 1],
      ["preparing", -1, 1],
    ] as [unknown, unknown, number][]) {
      const r = await setStatus(cook.client, o.orderId, round, status, version);
      expect(r.error?.message, JSON.stringify([status, version])).toBe("invalid");
    }
    const nullRound = await cook.client.rpc("set_kitchen_round_status", {
      p_org: a.orgId,
      p_branch: o.branch,
      p_order: o.orderId,
      p_round: null,
      p_status: "preparing",
      p_expected_version: 0,
    });
    expect(nullRound.error?.message).toBe("invalid");
    expect((await setStatus(cook.client, o.orderId, 9, "preparing", 0)).error?.message).toBe("not_found");
    expect((await setStatus(cook.client, randomUUID(), 1, "preparing", 0)).error?.message).toBe("not_found");
    expect((await rounds(o.orderId))[0]).toMatchObject({ status: "new", version: 0 });
  });

  it("cuenta cancelada: conflict", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    const c = await a.client.rpc("cancel_order", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_expected_version: o.version,
      p_reason: "Se fue el cliente",
      p_authorization: null,
    });
    expect(c.error, c.error?.message).toBeNull();
    expect((await setStatus(cook.client, o.orderId, 1, "preparing", 0)).error?.message).toBe("conflict");
  });

  it("cajero y mesero (sin kitchen.manage) no cambian estados, pero sí leen las rondas (order.manage)", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    for (const m of [cashier, waiter]) {
      const r = await setStatus(m.client, o.orderId, 1, "preparing", 0);
      expect(r.error?.code).toBe("42501");
      expect(r.error?.message).toBe("forbidden");
      const read = await m.client.from("kitchen_rounds").select("order_id, round, status, version").eq("order_id", o.orderId);
      expect(read.error).toBeNull();
      expect(read.data).toEqual([{ order_id: o.orderId, round: 1, status: "new", version: 0 }]);
      const upd = await m.client.from("kitchen_rounds").update({ status: "ready" }).eq("order_id", o.orderId);
      expect(upd.error?.code).toBe("42501");
    }
    // La cocina tampoco escribe directo a la tabla: solo por la función.
    const upd = await cook.client.from("kitchen_rounds").update({ status: "ready" }).eq("order_id", o.orderId);
    expect(upd.error?.code).toBe("42501");
    const ins2 = await cook.client
      .from("kitchen_rounds")
      .insert({ order_id: o.orderId, round: 5, org_id: a.orgId, branch_id: o.branch });
    expect(ins2.error?.code).toBe("42501");
    expect((await rounds(o.orderId)).map((r) => [r.round, r.status, r.version])).toEqual([[1, "new", 0]]);
  });

  it("sin sesión: nada", async () => {
    const anon = anonClient();
    expect((await setStatus(anon, randomUUID(), 1, "preparing", 0)).error?.code).toBe("42501");
    expect((await board(anon, a.branchId)).error?.code).toBe("42501");
    expect((await anon.from("kitchen_rounds").select("order_id")).error?.code).toBe("42501");
  });
});

describe("aislamiento entre negocios y sucursales", () => {
  it("la cocina de B no ve ni cambia rondas de A; la de A no ve ni cambia las de B", async () => {
    const oa = await fresh();
    await add(oa, cat.bebida, 1);
    await send(oa);
    const ob = await fresh(b);
    await add(ob, catB.bebida, 1, [], null, b);
    await send(ob, b);

    const seenByB = await cookB.client.from("kitchen_rounds").select("order_id").eq("order_id", oa.orderId);
    expect(seenByB.data).toEqual([]);
    const seenByA = await cook.client.from("kitchen_rounds").select("order_id").eq("order_id", ob.orderId);
    expect(seenByA.data).toEqual([]);

    // Con el negocio ajeno: forbidden (no es miembro). Con el propio y la ronda ajena: not_found.
    expect((await setStatus(cookB.client, oa.orderId, 1, "preparing", 0, a.orgId)).error?.message).toBe("forbidden");
    expect((await setStatus(cookB.client, oa.orderId, 1, "preparing", 0, b.orgId)).error?.message).toBe("not_found");
    expect((await setStatus(b.client, oa.orderId, 1, "preparing", 0, b.orgId)).error?.message).toBe("not_found");
    expect((await rounds(oa.orderId))[0]).toMatchObject({ status: "new", version: 0 });

    // Tablero: sucursal ajena con el negocio ajeno o con el propio → forbidden.
    expect((await board(cookB.client, oa.branch, a.orgId)).error?.message).toBe("forbidden");
    expect((await board(cookB.client, oa.branch, b.orgId)).error?.message).toBe("forbidden");
    expect((await boardOk(ob.branch, cookB.client, b.orgId)).map((c) => c.order_id)).toEqual([ob.orderId]);
  });

  it("0044: la cocina de la sucursal A no cambia rondas de la B del mismo negocio", async () => {
    const oa = await fresh();
    await add(oa, cat.bebida, 1);
    await send(oa);
    const ob = await fresh();
    await add(ob, cat.bebida, 1);
    await send(ob);
    expect(oa.branch).not.toBe(ob.branch);

    // Con la sucursal A (la de su equipo) la ronda de B no existe para ella.
    const r = await setStatus(cook.client, ob.orderId, 1, "preparing", 0, a.orgId, oa.branch);
    expect(r.error?.message).toBe("not_found");
    // Tampoco el dueño ni el gerente cruzan sucursales con una sucursal equivocada.
    for (const m of [a.client, manager.client]) {
      expect((await setStatus(m, ob.orderId, 1, "preparing", 0, a.orgId, oa.branch)).error?.message).toBe("not_found");
    }
    expect((await rounds(ob.orderId))[0]).toMatchObject({ status: "new", version: 0 });
    // Con su propia sucursal sí.
    expect((await setStatus(cook.client, ob.orderId, 1, "preparing", 0, a.orgId, ob.branch)).data).toEqual({
      status: "preparing",
      version: 1,
    });
    // Sucursal nula, inexistente o de otro negocio: forbidden.
    for (const branch of [null, randomUUID(), b.branchId]) {
      const bad = await setStatus(cook.client, oa.orderId, 1, "preparing", 0, a.orgId, branch as string);
      expect(bad.error?.message, String(branch)).toBe("forbidden");
    }
    expect((await rounds(oa.orderId))[0]).toMatchObject({ status: "new", version: 0 });
  });

  it("0044: la firma vieja (sin sucursal) ya no existe", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    const old = await cook.client.rpc("set_kitchen_round_status", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_round: 1,
      p_status: "preparing",
      p_expected_version: 0,
    });
    expect(old.error).not.toBeNull();
    expect((await rounds(o.orderId))[0]).toMatchObject({ status: "new", version: 0 });
  });

  it("la fila no puede apuntar a otra sucursal que la de su cuenta ni cambiar de cuenta (ni con el servidor)", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    const other = await ins("branches", { org_id: a.orgId, name: `Otra ${randomUUID().slice(0, 6)}` }, "sucursal");
    const bad = await db()
      .from("kitchen_rounds")
      .insert({ order_id: o.orderId, round: 1, org_id: a.orgId, branch_id: other });
    expect(bad.error?.message).toBe("invalid");
    // Cuenta de A con el negocio B: la FK compuesta lo impide.
    const cross = await db()
      .from("kitchen_rounds")
      .insert({ order_id: o.orderId, round: 1, org_id: b.orgId, branch_id: b.branchId });
    expect(cross.error?.code).toBe("23503");
    await send(o);
    const moved = await db().from("kitchen_rounds").update({ branch_id: other }).eq("order_id", o.orderId);
    expect(moved.error?.message).toBe("conflict");
    const renum = await db().from("kitchen_rounds").update({ round: 7 }).eq("order_id", o.orderId);
    expect(renum.error?.message).toBe("conflict");
    const badState = await db().from("kitchen_rounds").update({ status: "ready" }).eq("order_id", o.orderId);
    expect(badState.error?.code).toBe("23514");
  });

  it("cajero no consulta el tablero (sin kitchen.manage)", async () => {
    const o = await fresh();
    expect((await board(cashier.client, o.branch)).error?.message).toBe("forbidden");
    expect((await board(waiter.client, o.branch)).error?.message).toBe("forbidden");
  });
});

describe("tablero de la sucursal", () => {
  it("rondas del turno abierto, la más antigua primero, con líneas, opciones, nota y anuladas", async () => {
    const o1 = await fresh();
    const branch = o1.branch;
    const l1 = await add(o1, cat.quesadilla, 2, [cat.rajas, cat.crema], "Sin cebolla");
    const l2 = await add(o1, cat.bebida, 1);
    const sent1 = (await send(o1)) as { items: { item_id: string; modifiers: unknown[] }[] };
    // Segunda cuenta en la MISMA sucursal y turno: mesa.
    const table = await ins(
      "dining_tables",
      { org_id: a.orgId, branch_id: branch, name: "Mesa 7", sort_order: 1 },
      "mesa",
    );
    const opened = await a.client.rpc("open_order", {
      p_org: a.orgId,
      p_branch: branch,
      p_kind: "dine_in",
      p_table: table,
      p_customer_name: null,
    });
    expect(opened.error).toBeNull();
    const o2: FreshOrder = {
      branch,
      shift: o1.shift,
      orderId: (opened.data as { order_id: string }).order_id,
      version: (opened.data as { version: number }).version,
    };
    await add(o2, cat.bebida, 3);
    await send(o2);
    // Ronda 2 de la primera cuenta, después.
    await add(o1, cat.bebida, 1);
    await send(o1);
    // Anular la bebida de la ronda 1 (el dueño tiene sale.cancel).
    const v = await a.client.rpc("void_item", {
      p_org: a.orgId,
      p_order: o1.orderId,
      p_item: l2.item_id,
      p_expected_version: o1.version,
      p_reason: "Se equivocó el mesero",
      p_authorization: null,
    });
    expect(v.error, v.error?.message).toBeNull();
    o1.version = (v.data as { version: number }).version;

    const cards = await boardOk(branch);
    expect(cards.map((c) => [c.order_id, c.round])).toEqual([
      [o1.orderId, 1],
      [o2.orderId, 1],
      [o1.orderId, 2],
    ]);
    const first = cards[0];
    expect(first).toMatchObject({
      status: "new",
      version: 0,
      kind: "takeout",
      table_name: null,
      customer_name: null,
      order_status: "open",
      preparing_at: null,
      ready_at: null,
    });
    expect(first.takeout_number).toBeGreaterThan(0);
    expect(first.lines).toEqual([
      {
        item_id: l1.item_id,
        name: "Quesadilla",
        qty: 2,
        note: "Sin cebolla",
        voided: false,
        // Mismas opciones y mismo orden que la comanda de `send_to_kitchen`.
        modifiers: sent1.items.find((i) => i.item_id === l1.item_id)!.modifiers,
      },
      { item_id: l2.item_id, name: "Agua de horchata", qty: 1, note: null, voided: true, modifiers: [] },
    ]);
    expect(first.lines[0].modifiers.map((m) => m.name).sort()).toEqual(["Crema", "Rajas con crema"]);
    expect(cards[1]).toMatchObject({ kind: "dine_in", table_name: "Mesa 7", takeout_number: null });
    expect(cards[1].lines.map((l) => [l.name, l.qty])).toEqual([["Agua de horchata", 3]]);
    // Ordenadas por hora de envío.
    const times = cards.map((c) => new Date(c.sent_at).getTime());
    expect([...times].sort((x, y) => x - y)).toEqual(times);

    // El dueño y el gerente también lo consultan.
    expect((await boardOk(branch, a.client)).length).toBe(3);
    expect((await boardOk(branch, manager.client)).length).toBe(3);
  });

  it("omite cuentas canceladas y rondas con todas sus líneas anuladas; muestra las cobradas", async () => {
    const o1 = await fresh();
    const branch = o1.branch;
    const item = await add(o1, cat.bebida, 1);
    await send(o1);
    // Cuenta 2 cancelada, misma sucursal.
    const opened = await a.client.rpc("open_order", {
      p_org: a.orgId,
      p_branch: branch,
      p_kind: "takeout",
      p_table: null,
      p_customer_name: "Luis",
    });
    const o2: FreshOrder = {
      branch,
      shift: o1.shift,
      orderId: (opened.data as { order_id: string }).order_id,
      version: (opened.data as { version: number }).version,
    };
    await add(o2, cat.bebida, 1);
    await send(o2);
    const c = await a.client.rpc("cancel_order", {
      p_org: a.orgId,
      p_order: o2.orderId,
      p_expected_version: o2.version,
      p_reason: "Se fue",
      p_authorization: null,
    });
    expect(c.error).toBeNull();
    // Cuenta 3 cobrada sin enviar: aparece (la cocina la prepara igual).
    const opened3 = await a.client.rpc("open_order", {
      p_org: a.orgId,
      p_branch: branch,
      p_kind: "takeout",
      p_table: null,
      p_customer_name: "Ana",
    });
    const o3: FreshOrder = {
      branch,
      shift: o1.shift,
      orderId: (opened3.data as { order_id: string }).order_id,
      version: (opened3.data as { version: number }).version,
    };
    await add(o3, cat.bebida, 2);
    await pay(o3);

    // Ronda 1 de la cuenta 1 con su única línea anulada: no queda pendiente para siempre.
    await add(o1, cat.quesadilla, 1, [cat.rajas]);
    await send(o1);
    const v = await a.client.rpc("void_item", {
      p_org: a.orgId,
      p_order: o1.orderId,
      p_item: item.item_id,
      p_expected_version: o1.version,
      p_reason: "Ya no la quiso",
      p_authorization: null,
    });
    expect(v.error, v.error?.message).toBeNull();

    const cards = await boardOk(branch);
    expect(cards.map((x) => [x.order_id, x.round])).toEqual([
      [o3.orderId, 1],
      [o1.orderId, 2],
    ]);
    expect(cards[0]).toMatchObject({ order_status: "closed", customer_name: "Ana" });
  });

  const closeShift = async (o: FreshOrder, total: number) => {
    const closed = await a.client.rpc("close_shift", {
      p_org: a.orgId,
      p_branch: o.branch,
      p_shift: o.shift,
      p_counted_cash_cents: 50000 + total,
      p_counted_card_cents: 0,
      p_counted_transfer_cents: 0,
      p_note: null,
      p_tip_members: [],
    });
    expect(closed.error, closed.error?.message).toBeNull();
  };

  it("0045: al cerrar el turno, las rondas cobradas sin terminar siguen en el tablero; las listas no", async () => {
    // Dos cuentas cobradas en el mismo turno: una ronda pendiente y otra ya lista.
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    const first = await pay(o);
    const res = await a.client.rpc("open_order", {
      p_org: a.orgId,
      p_branch: o.branch,
      p_kind: "takeout",
      p_table: null,
      p_customer_name: null,
    });
    expect(res.error, res.error?.message).toBeNull();
    const done: FreshOrder = { ...o, orderId: (res.data as { order_id: string }).order_id, version: (res.data as { version: number }).version };
    await add(done, cat.bebida, 1);
    await send(done);
    const second = await pay(done);
    await setStatus(cook.client, done.orderId, 1, "preparing", 0);
    await setStatus(cook.client, done.orderId, 1, "ready", 1);
    expect((await boardOk(o.branch)).map((c) => c.order_id).sort()).toEqual([o.orderId, done.orderId].sort());

    await closeShift(o, first.total + second.total);
    // Pendiente de un turno cerrado (hace menos de 12 h): sigue; la lista sale.
    const after = await boardOk(o.branch);
    expect(after.map((c) => [c.order_id, c.status, c.order_status])).toEqual([[o.orderId, "new", "closed"]]);
    // La cocina la termina y sale del tablero.
    expect((await setStatus(cook.client, o.orderId, 1, "preparing", 0)).error).toBeNull();
    expect((await boardOk(o.branch)).map((c) => c.status)).toEqual(["preparing"]);
    expect((await setStatus(cook.client, o.orderId, 1, "ready", 1)).error).toBeNull();
    expect(await boardOk(o.branch)).toEqual([]);
    // Las rondas siguen en la tabla (historial).
    expect(await rounds(o.orderId)).toHaveLength(1);
    // Otra sucursal sin turno: vacío.
    expect(await boardOk(a.branchId)).toEqual([]);
  });

  it("0045: con un turno nuevo abierto, las pendientes del turno cerrado se ven junto a las nuevas", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    const { total } = await pay(o);
    await closeShift(o, total);
    const reopened = await a.client.rpc("open_shift", { p_org: a.orgId, p_branch: o.branch, p_opening_cash_cents: 0 });
    expect(reopened.error, reopened.error?.message).toBeNull();
    const res = await a.client.rpc("open_order", {
      p_org: a.orgId,
      p_branch: o.branch,
      p_kind: "takeout",
      p_table: null,
      p_customer_name: null,
    });
    expect(res.error, res.error?.message).toBeNull();
    const next: FreshOrder = {
      branch: o.branch,
      shift: (reopened.data as { shift_id: string }).shift_id,
      orderId: (res.data as { order_id: string }).order_id,
      version: (res.data as { version: number }).version,
    };
    await add(next, cat.bebida, 1);
    await send(next);
    // La más antigua primero.
    expect((await boardOk(o.branch)).map((c) => c.order_id)).toEqual([o.orderId, next.orderId]);
  });

  it("0045: un turno cerrado hace más de 12 h ya no aporta rondas pendientes", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    const { total } = await pay(o);
    await closeShift(o, total);
    expect((await boardOk(o.branch)).map((c) => c.order_id)).toEqual([o.orderId]);
    // Se simula el paso del tiempo moviendo la hora de cierre (sin disparadores: el turno cerrado es inmutable).
    const pg = new Client({ connectionString: loadLocalEnv().dbUrl });
    await pg.connect();
    try {
      await pg.query("begin");
      await pg.query("set local session_replication_role = replica");
      await pg.query("update public.shifts set closed_at = now() - interval '13 hours' where id = $1", [o.shift]);
      await pg.query("commit");
    } finally {
      await pg.end();
    }
    expect(await boardOk(o.branch)).toEqual([]);
  });

  it("rondas enviadas en modalidad impresora no aparecen al pasar a pantalla", async () => {
    await setMode(a, "printer");
    const o = await fresh();
    try {
      await add(o, cat.bebida, 1);
      await send(o);
    } finally {
      await setMode(a, "screen");
    }
    expect(await boardOk(o.branch)).toEqual([]);
    await add(o, cat.bebida, 1);
    await send(o);
    expect((await boardOk(o.branch)).map((c) => c.round)).toEqual([2]);
  });

  it("el tablero refleja el estado y la versión al cambiar", async () => {
    const o = await fresh();
    await add(o, cat.bebida, 1);
    await send(o);
    await setStatus(cook.client, o.orderId, 1, "preparing", 0);
    const [card] = await boardOk(o.branch);
    expect(card).toMatchObject({ status: "preparing", version: 1 });
    expect(card.preparing_at).not.toBeNull();
  });

  it("entradas inválidas del tablero", async () => {
    expect((await cook.client.rpc("kitchen_board", { p_org: a.orgId, p_branch: null })).error?.message).toBe(
      "forbidden",
    );
    expect((await board(cook.client, randomUUID())).error?.message).toBe("forbidden");
  });
});
