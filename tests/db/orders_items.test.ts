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
import { priceLine, type OptionRef, type ProductPricing } from "../../src/lib/catalog/pricing";

/**
 * Bloque 3A, Tarea 4 (migración 0017): `add_item`, `update_item` y `remove_item`.
 * El precio, el impuesto y los totales los calcula la base (el cliente nunca manda
 * un precio). Catálogo de Mary Kekas sembrado con el administrador; sesiones reales
 * (PostgREST + RLS) para llamar a las funciones.
 */

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember;
let waiter: OrgMember;
const orgIds: string[] = [];
const userIds: string[] = [];

interface Catalog {
  quesadilla: string;
  pambazo: string;
  bebida: string;
  exento: string;
  inactivo: string;
  guisado: string;
  guisadoExtra: string;
  complementos: string;
  // Opciones
  quesillo: string; // Guisado, sección Verde (price_cents propio 999: se ignora)
  rajas: string; // Guisado, sección Negra (la quesadilla no tiene precio para Negra)
  extraVerde: string; // Guisado extra, sección Verde
  crema: string; // Complementos, 800 fijo
  crema2: string; // Complementos, otro
  inactiva: string; // Complementos, inactiva
  sinGrupo: string; // grupo no ligado a los productos
  taxIva: string;
  verdeSection: string;
}
let cat: Catalog;
let foreignModifier: string;

const db = () => adminClient();

async function one<T>(q: PromiseLike<{ data: T | null; error: { message: string } | null }>, what: string): Promise<T> {
  const { data, error } = await q;
  if (error || !data) throw new Error(`${what}: ${error?.message ?? "sin datos"}`);
  return data;
}

const ins = (table: string, row: Record<string, unknown>, what: string) =>
  one(db().from(table).insert(row).select("id").single<{ id: string }>(), what).then((r) => r.id);

async function newBranch(orgId: string): Promise<string> {
  return ins("branches", { org_id: orgId, name: `Sucursal ${randomUUID().slice(0, 6)}` }, "sucursal");
}

async function openShift(client: SupabaseClient, org: string, branch: string): Promise<string> {
  const res = await client.rpc("open_shift", { p_org: org, p_branch: branch, p_opening_cash_cents: 50000 });
  if (res.error) throw new Error(`open_shift: ${res.error.message}`);
  return (res.data as { shift_id: string }).shift_id;
}

/** Cuenta para llevar nueva en una sucursal nueva con turno abierto. */
async function freshOrder(org: OrgWithOwner = a, client: SupabaseClient = org.client) {
  const branch = await newBranch(org.orgId);
  const shift = await openShift(org.client, org.orgId, branch);
  const res = await client.rpc("open_order", {
    p_org: org.orgId,
    p_branch: branch,
    p_kind: "takeout",
    p_table: null,
    p_customer_name: null,
  });
  if (res.error) throw new Error(`open_order: ${res.error.message}`);
  const order = res.data as { order_id: string; version: number };
  return { branch, shift, orderId: order.order_id, version: order.version };
}

interface Added {
  item_id: string;
  version: number;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
}

function add(
  client: SupabaseClient,
  org: string,
  order: string,
  version: number,
  product: string,
  qty: number | null,
  modifiers: (string | null)[] | null,
  note: string | null = null,
) {
  return client.rpc("add_item", {
    p_org: org,
    p_order: order,
    p_expected_version: version,
    p_product: product,
    p_qty: qty,
    p_note: note,
    p_modifier_ids: modifiers,
  });
}

function update(
  client: SupabaseClient,
  org: string,
  order: string,
  item: string,
  version: number,
  qty: number | null,
  modifiers: string[] | null,
  note: string | null = null,
) {
  return client.rpc("update_item", {
    p_org: org,
    p_order: order,
    p_item: item,
    p_expected_version: version,
    p_qty: qty,
    p_note: note,
    p_modifier_ids: modifiers,
  });
}

function remove(client: SupabaseClient, org: string, order: string, item: string, version: number) {
  return client.rpc("remove_item", { p_org: org, p_order: order, p_item: item, p_expected_version: version });
}

async function addOk(
  o: { orderId: string; version: number },
  product: string,
  qty: number,
  modifiers: string[],
  client: SupabaseClient = a.client,
  note: string | null = null,
): Promise<Added> {
  const res = await add(client, a.orgId, o.orderId, o.version, product, qty, modifiers, note);
  if (res.error) throw new Error(`add_item: ${res.error.message}`);
  const out = res.data as Added;
  o.version = out.version;
  return out;
}

const itemRow = (id: string) =>
  one(db().from("order_items").select("*").eq("id", id).single<Record<string, unknown>>(), "línea");
const orderRow = (id: string) =>
  one(db().from("orders").select("*").eq("id", id).single<Record<string, unknown>>(), "cuenta");
const modsOf = async (itemId: string) => {
  const { data } = await db()
    .from("order_item_modifiers")
    .select("modifier_id, name_snapshot, section_name_snapshot, price_cents")
    .eq("item_id", itemId)
    .order("name_snapshot");
  return data ?? [];
};

/** La fórmula del spec, en JS, para fijar los valores esperados. */
const taxOf = (total: number, bps: number) => Math.floor((2 * total * bps + (10000 + bps)) / (2 * (10000 + bps)));

async function seedCatalog(orgId: string): Promise<Catalog> {
  const category = await ins("categories", { org_id: orgId, name: "Antojitos", sort_order: 1 }, "categoría");
  const tax = async (name: string) =>
    (await one(db().from("taxes").select("id").eq("org_id", orgId).eq("name", name).single<{ id: string }>(), name)).id;
  const iva = await tax("IVA 16 %");
  const exento = await tax("Exento");
  const prod = (name: string, base: number, taxId: string, active = true) =>
    ins("products", { org_id: orgId, category_id: category, tax_id: taxId, name, base_price_cents: base, active }, name);
  const quesadilla = await prod("Quesadilla", 0, iva);
  const pambazo = await prod("Pambazo", 0, iva);
  const bebida = await prod("Agua de horchata", 3500, iva);
  const exentoP = await prod("Tamal exento", 1000, exento);
  const inactivo = await prod("Descontinuado", 500, iva, false);

  const group = (name: string, min: number, max: number) =>
    ins("modifier_groups", { org_id: orgId, name, min_select: min, max_select: max }, name);
  const guisado = await group("Guisado", 1, 1);
  const guisadoExtra = await group("Guisado extra", 0, 10);
  const complementos = await group("Complementos extra", 0, 5);
  const sueltos = await group("Salsas", 0, 3);

  const section = (groupId: string, name: string) =>
    ins("modifier_sections", { org_id: orgId, group_id: groupId, name }, name);
  const negra = await section(guisado, "Negra");
  const verde = await section(guisado, "Verde");
  const extraVerdeSec = await section(guisadoExtra, "Verde");

  const opt = (groupId: string, name: string, price: number, sectionId: string | null = null, active = true) =>
    ins("modifiers", { org_id: orgId, group_id: groupId, section_id: sectionId, name, price_cents: price, active }, name);
  const rajas = await opt(guisado, "Rajas con crema", 0, negra);
  // price_cents propio distinto del de la sección: debe ignorarse.
  const quesillo = await opt(guisado, "Quesillo", 999, verde);
  const extraVerde = await opt(guisadoExtra, "Quesillo extra", 777, extraVerdeSec);
  const crema = await opt(complementos, "Crema", 800);
  const crema2 = await opt(complementos, "Aguacate", 1200);
  const inactiva = await opt(complementos, "Descontinuada", 300, null, false);
  const sinGrupo = await opt(sueltos, "Salsa roja", 0);

  for (const [p, g, order] of [
    [quesadilla, guisado, 1],
    [quesadilla, guisadoExtra, 2],
    [quesadilla, complementos, 3],
    [pambazo, guisado, 1],
    [pambazo, complementos, 2],
  ] as const) {
    await db().from("product_modifier_groups").insert({ org_id: orgId, product_id: p, group_id: g, sort_order: order });
  }
  const price = async (p: string, g: string, s: string, cents: number) => {
    const { error } = await db()
      .from("section_prices")
      .insert({ org_id: orgId, product_id: p, group_id: g, section_id: s, price_cents: cents });
    if (error) throw new Error(`precio de sección: ${error.message}`);
  };
  await price(quesadilla, guisado, verde, 4000);
  await price(quesadilla, guisadoExtra, extraVerdeSec, 1000);
  await price(pambazo, guisado, negra, 7500);

  return {
    quesadilla,
    pambazo,
    bebida,
    exento: exentoP,
    inactivo,
    guisado,
    guisadoExtra,
    complementos,
    quesillo,
    rajas,
    extraVerde,
    crema,
    crema2,
    inactiva,
    sinGrupo,
    taxIva: iva,
    verdeSection: verde,
  };
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Líneas A ${run}`);
  b = await createOrgWithOwner(`Líneas B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(cashier.userId, waiter.userId);
  cat = await seedCatalog(a.orgId);
  // Una opción del negocio B (para probar que no se acepta en A).
  const groupB = await ins("modifier_groups", { org_id: b.orgId, name: "Guisado B", min_select: 0, max_select: 3 }, "grupo B");
  foreignModifier = await ins("modifiers", { org_id: b.orgId, group_id: groupB, name: "Ajena", price_cents: 100 }, "opción B");
}, 90_000);

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

describe("precio calculado en la base", () => {
  it("quesadilla con guisado de sección verde, guisado extra verde y crema da 5800 centavos", async () => {
    const o = await freshOrder();
    const res = await addOk(o, cat.quesadilla, 1, [cat.quesillo, cat.extraVerde, cat.crema]);
    const line = await itemRow(res.item_id);
    expect(line.line_total_cents).toBe(5800);
    expect(line.qty).toBe(1);
    // Cada opción guarda su precio efectivo: el de la sección (no el propio de la opción).
    expect(await modsOf(res.item_id)).toEqual([
      { modifier_id: cat.crema, name_snapshot: "Crema", section_name_snapshot: null, price_cents: 800 },
      { modifier_id: cat.quesillo, name_snapshot: "Quesillo", section_name_snapshot: "Verde", price_cents: 4000 },
      { modifier_id: cat.extraVerde, name_snapshot: "Quesillo extra", section_name_snapshot: "Verde", price_cents: 1000 },
    ]);
    expect(res.total_cents).toBe(5800);
  });

  it("pambazo con guisado negra da 7500", async () => {
    const o = await freshOrder();
    const res = await addOk(o, cat.pambazo, 1, [cat.rajas]);
    expect((await itemRow(res.item_id)).line_total_cents).toBe(7500);
  });

  it("bebida con base 3500 y sin grupos da 3500", async () => {
    const o = await freshOrder();
    const res = await addOk(o, cat.bebida, 1, []);
    const line = await itemRow(res.item_id);
    expect(line.line_total_cents).toBe(3500);
    expect(await modsOf(res.item_id)).toEqual([]);
  });

  it("qty 2 duplica el total de la línea", async () => {
    const o = await freshOrder();
    const res = await addOk(o, cat.quesadilla, 2, [cat.quesillo, cat.extraVerde, cat.crema]);
    const line = await itemRow(res.item_id);
    expect(line.qty).toBe(2);
    expect(line.line_total_cents).toBe(11600);
    expect(res.total_cents).toBe(11600);
  });

  it("IVA 16 % de una línea de 5800 da 800 de impuesto con la fórmula del spec; exento da 0", async () => {
    const o = await freshOrder();
    const r1 = await addOk(o, cat.quesadilla, 1, [cat.quesillo, cat.extraVerde, cat.crema]);
    const l1 = await itemRow(r1.item_id);
    expect(l1.tax_cents).toBe(800);
    expect(l1.tax_rate_bps).toBe(1600);
    expect(l1.tax_kind).toBe("rate");
    // Redondeo hacia arriba en la mitad: 3500 -> 483 (482.76), 7500 -> 1034 (1034.48).
    const r2 = await addOk(o, cat.bebida, 1, []);
    expect((await itemRow(r2.item_id)).tax_cents).toBe(483);
    expect(taxOf(3500, 1600)).toBe(483);
    const r3 = await addOk(o, cat.pambazo, 1, [cat.rajas]);
    expect((await itemRow(r3.item_id)).tax_cents).toBe(1034);
    expect(taxOf(7500, 1600)).toBe(1034);
    const r4 = await addOk(o, cat.exento, 1, []);
    const l4 = await itemRow(r4.item_id);
    expect(l4.line_total_cents).toBe(1000);
    expect(l4.tax_cents).toBe(0);
    expect(l4.tax_rate_bps).toBe(0);
    expect(l4.tax_kind).toBe("exempt");
  });

  it("los totales de la cuenta son la suma de las líneas activas y subtotal = total - impuesto", async () => {
    const o = await freshOrder();
    await addOk(o, cat.quesadilla, 1, [cat.quesillo, cat.extraVerde, cat.crema]); // 5800 / 800
    await addOk(o, cat.pambazo, 1, [cat.rajas]); // 7500 / 1034
    const last = await addOk(o, cat.bebida, 1, []); // 3500 / 483
    expect(last).toMatchObject({ total_cents: 16800, tax_cents: 2317, subtotal_cents: 14483, version: 4 });
    const row = await orderRow(o.orderId);
    expect(row).toMatchObject({ total_cents: 16800, tax_cents: 2317, subtotal_cents: 14483, version: 4 });
    // Una línea anulada no suma (se simula con el administrador); el recálculo la ignora.
    const { data: lines } = await db().from("order_items").select("id").eq("order_id", o.orderId).eq("name_snapshot", "Pambazo");
    await db()
      .from("order_items")
      .update({
        status: "void",
        voided_by: a.membershipId,
        void_reason: "Prueba",
        voided_at: new Date().toISOString(),
      })
      .eq("id", lines![0].id);
    const next = await addOk(o, cat.exento, 1, []); // 1000 / 0
    expect(next).toMatchObject({ total_cents: 5800 + 3500 + 1000, tax_cents: 800 + 483, subtotal_cents: 10300 - 1283 });
  });
});

describe("validación del catálogo", () => {
  it("una opción de un grupo no ligado al producto, inactiva o de otro negocio se rechaza con invalid", async () => {
    const o = await freshOrder();
    for (const bad of [cat.sinGrupo, cat.inactiva, foreignModifier]) {
      const res = await add(a.client, a.orgId, o.orderId, o.version, cat.quesadilla, 1, [cat.quesillo, bad]);
      expect(res.error?.message, bad).toBe("invalid");
      expect(res.error?.code).toBe("P0001");
    }
    // Un grupo ligado a OTRO producto: la bebida no ofrece Complementos.
    const other = await add(a.client, a.orgId, o.orderId, o.version, cat.bebida, 1, [cat.crema]);
    expect(other.error?.message).toBe("invalid");
    const { count } = await db().from("order_items").select("id", { count: "exact", head: true }).eq("order_id", o.orderId);
    expect(count).toBe(0);
    expect((await orderRow(o.orderId)).version).toBe(1);
  });

  it("no elegir el guisado obligatorio o elegir dos se rechaza con invalid", async () => {
    const o = await freshOrder();
    const none = await add(a.client, a.orgId, o.orderId, o.version, cat.quesadilla, 1, [cat.crema]);
    expect(none.error?.message).toBe("invalid");
    const two = await add(a.client, a.orgId, o.orderId, o.version, cat.quesadilla, 1, [cat.quesillo, cat.rajas]);
    expect(two.error?.message).toBe("invalid");
  });

  it("producto inexistente o de otro negocio es not_found; inactivo es invalid", async () => {
    const o = await freshOrder();
    const inactive = await add(a.client, a.orgId, o.orderId, o.version, cat.inactivo, 1, []);
    expect(inactive.error?.message).toBe("invalid");
    const missing = await add(a.client, a.orgId, o.orderId, o.version, randomUUID(), 1, []);
    expect(missing.error?.message).toBe("not_found");
    const foreign = await ins(
      "products",
      {
        org_id: b.orgId,
        category_id: await ins("categories", { org_id: b.orgId, name: "B" }, "cat B"),
        tax_id: (await one(db().from("taxes").select("id").eq("org_id", b.orgId).eq("name", "Exento").single<{ id: string }>(), "tax B")).id,
        name: "De B",
      },
      "producto B",
    );
    const other = await add(a.client, a.orgId, o.orderId, o.version, foreign, 1, []);
    expect(other.error?.message).toBe("not_found");
  });

  it("una opción con sección sin precio de sección para ese producto se rechaza con invalid (nunca 0)", async () => {
    const o = await freshOrder();
    // Quesadilla no tiene precio para la sección Negra.
    const res = await add(a.client, a.orgId, o.orderId, o.version, cat.quesadilla, 1, [cat.rajas]);
    expect(res.error?.message).toBe("invalid");
    expect(res.error?.code).toBe("P0001");
    const { count } = await db().from("order_items").select("id", { count: "exact", head: true }).eq("order_id", o.orderId);
    expect(count).toBe(0);
  });

  it("qty 0, 100, negativa o nula se rechaza con invalid; 1 y 99 pasan", async () => {
    const o = await freshOrder();
    for (const qty of [0, 100, -1, null]) {
      const res = await add(a.client, a.orgId, o.orderId, o.version, cat.bebida, qty, []);
      expect(res.error?.message, String(qty)).toBe("invalid");
    }
    expect((await addOk(o, cat.bebida, 99, [])).total_cents).toBe(3500 * 99);
  });

  it("opciones duplicadas, nulas, lista nula o más de 50 se rechazan con invalid", async () => {
    const o = await freshOrder();
    const cases: (string | null)[][] = [
      [cat.quesillo, cat.crema, cat.crema],
      [cat.quesillo, null],
      Array.from({ length: 51 }, () => randomUUID()),
    ];
    for (const ids of cases) {
      const res = await add(a.client, a.orgId, o.orderId, o.version, cat.quesadilla, 1, ids);
      expect(res.error?.message).toBe("invalid");
    }
    const nul = await add(a.client, a.orgId, o.orderId, o.version, cat.bebida, 1, null);
    expect(nul.error?.message).toBe("invalid");
  });

  it("la nota se recorta, vacía se guarda nula y de más de 200 caracteres es invalid", async () => {
    const o = await freshOrder();
    const r1 = await addOk(o, cat.bebida, 1, [], a.client, "  sin hielo  ");
    expect((await itemRow(r1.item_id)).note).toBe("sin hielo");
    const r2 = await addOk(o, cat.bebida, 1, [], a.client, "   ");
    expect((await itemRow(r2.item_id)).note).toBeNull();
    const r3 = await addOk(o, cat.bebida, 1, [], a.client, null);
    expect((await itemRow(r3.item_id)).note).toBeNull();
    const long = await add(a.client, a.orgId, o.orderId, o.version, cat.bebida, 1, [], "x".repeat(201));
    expect(long.error?.message).toBe("invalid");
    const ok200 = await add(a.client, a.orgId, o.orderId, o.version, cat.bebida, 1, [], "x".repeat(200));
    expect(ok200.error).toBeNull();
  });

  it("una cuenta admite como máximo 100 líneas", async () => {
    const o = await freshOrder();
    const rows = Array.from({ length: 100 }, () => ({
      org_id: a.orgId,
      order_id: o.orderId,
      product_id: cat.bebida,
      name_snapshot: "Agua de horchata",
      base_price_cents: 3500,
      tax_rate_bps: 1600,
      tax_kind: "rate",
      qty: 1,
      added_by: a.membershipId,
      line_total_cents: 3500,
      tax_cents: 483,
    }));
    const seeded = await db().from("order_items").insert(rows);
    expect(seeded.error).toBeNull();
    const res = await add(a.client, a.orgId, o.orderId, o.version, cat.bebida, 1, []);
    expect(res.error?.message).toBe("invalid");
  });
});

describe("versión y concurrencia", () => {
  it("una versión desfasada recibe stale y no cambia nada; cada alta sube la versión en 1", async () => {
    const o = await freshOrder();
    const first = await addOk(o, cat.bebida, 1, []);
    expect(first.version).toBe(2);
    const stale = await add(a.client, a.orgId, o.orderId, 1, cat.bebida, 1, []);
    expect(stale.error?.message).toBe("stale");
    expect(stale.error?.code).toBe("P0001");
    const nul = await add(a.client, a.orgId, o.orderId, null as unknown as number, cat.bebida, 1, []);
    expect(nul.error?.message).toBe("invalid");
    const { count } = await db().from("order_items").select("id", { count: "exact", head: true }).eq("order_id", o.orderId);
    expect(count).toBe(1);
    expect((await orderRow(o.orderId)).version).toBe(2);
  });

  it("dos add_item con la misma versión en paralelo: solo uno gana y el otro recibe stale", async () => {
    for (let round = 0; round < 3; round++) {
      const o = await freshOrder();
      const results = await Promise.all([
        add(a.client, a.orgId, o.orderId, o.version, cat.bebida, 1, []),
        add(cashier.client, a.orgId, o.orderId, o.version, cat.bebida, 1, []),
      ]);
      const ok = results.filter((r) => !r.error);
      const failed = results.filter((r) => r.error);
      expect(ok, `ronda ${round}`).toHaveLength(1);
      expect(failed).toHaveLength(1);
      expect(failed[0].error?.message).toBe("stale");
      const { count } = await db().from("order_items").select("id", { count: "exact", head: true }).eq("order_id", o.orderId);
      expect(count).toBe(1);
      expect((await orderRow(o.orderId)).version).toBe(2);
    }
  });

  it("update_item y remove_item también comparan la versión", async () => {
    const o = await freshOrder();
    const first = await addOk(o, cat.bebida, 1, []);
    const staleUpdate = await update(a.client, a.orgId, o.orderId, first.item_id, 1, 2, []);
    expect(staleUpdate.error?.message).toBe("stale");
    const staleRemove = await remove(a.client, a.orgId, o.orderId, first.item_id, 1);
    expect(staleRemove.error?.message).toBe("stale");
    expect((await itemRow(first.item_id)).qty).toBe(1);
  });
});

describe("update_item y remove_item", () => {
  it("update_item recalcula y reemplaza las opciones", async () => {
    const o = await freshOrder();
    const first = await addOk(o, cat.quesadilla, 1, [cat.quesillo, cat.crema]); // 4000 + 800
    expect(first.total_cents).toBe(4800);
    const res = await update(a.client, a.orgId, o.orderId, first.item_id, o.version, 3, [cat.quesillo, cat.extraVerde], "  bien dorada ");
    expect(res.error).toBeNull();
    const out = res.data as Added;
    expect(out.item_id).toBe(first.item_id);
    expect(out.version).toBe(first.version + 1);
    // (4000 + 1000) * 3 = 15000; impuesto por la fórmula.
    expect(out.total_cents).toBe(15000);
    expect(out.tax_cents).toBe(taxOf(15000, 1600));
    expect(out.subtotal_cents).toBe(15000 - taxOf(15000, 1600));
    const line = await itemRow(first.item_id);
    expect(line).toMatchObject({ qty: 3, note: "bien dorada", line_total_cents: 15000, tax_cents: taxOf(15000, 1600) });
    expect((await modsOf(first.item_id)).map((m) => m.name_snapshot)).toEqual(["Quesillo", "Quesillo extra"]);
    expect(await orderRow(o.orderId)).toMatchObject({ total_cents: 15000, version: first.version + 1 });
  });

  it("update_item valida igual que add_item y no deja la línea a medias", async () => {
    const o = await freshOrder();
    const first = await addOk(o, cat.quesadilla, 1, [cat.quesillo, cat.crema]);
    const bad = await update(a.client, a.orgId, o.orderId, first.item_id, o.version, 1, [cat.crema]); // sin guisado
    expect(bad.error?.message).toBe("invalid");
    const qty = await update(a.client, a.orgId, o.orderId, first.item_id, o.version, 100, [cat.quesillo]);
    expect(qty.error?.message).toBe("invalid");
    expect((await modsOf(first.item_id)).map((m) => m.name_snapshot)).toEqual(["Crema", "Quesillo"]);
    expect((await itemRow(first.item_id)).line_total_cents).toBe(4800);
    expect((await orderRow(o.orderId)).version).toBe(first.version);
  });

  it("remove_item borra la línea y resta", async () => {
    const o = await freshOrder();
    const first = await addOk(o, cat.pambazo, 1, [cat.rajas]); // 7500
    const second = await addOk(o, cat.bebida, 1, []); // 3500
    expect(second.total_cents).toBe(11000);
    const res = await remove(a.client, a.orgId, o.orderId, first.item_id, o.version);
    expect(res.error).toBeNull();
    expect(res.data).toMatchObject({
      version: second.version + 1,
      total_cents: 3500,
      tax_cents: 483,
      subtotal_cents: 3500 - 483,
    });
    const { data } = await db().from("order_items").select("id").eq("order_id", o.orderId);
    expect(data).toEqual([{ id: second.item_id }]);
    expect(await modsOf(first.item_id)).toEqual([]);
    const last = await remove(a.client, a.orgId, o.orderId, second.item_id, second.version + 1);
    expect(last.data).toMatchObject({ total_cents: 0, tax_cents: 0, subtotal_cents: 0 });
  });

  it("update y remove de una línea ya enviada se rechazan con conflict", async () => {
    const o = await freshOrder();
    const sent = await addOk(o, cat.bebida, 1, []);
    const sentAt = await db()
      .from("order_items")
      .update({ sent_at: new Date().toISOString(), round: 1 })
      .eq("id", sent.item_id);
    expect(sentAt.error).toBeNull();
    const upd = await update(a.client, a.orgId, o.orderId, sent.item_id, o.version, 2, []);
    expect(upd.error?.message).toBe("conflict");
    expect(upd.error?.code).toBe("P0001");
    const rem = await remove(a.client, a.orgId, o.orderId, sent.item_id, o.version);
    expect(rem.error?.message).toBe("conflict");
    expect(await itemRow(sent.item_id)).toMatchObject({ qty: 1, line_total_cents: 3500 });
    expect((await orderRow(o.orderId)).version).toBe(o.version);
    // Una línea anulada tampoco se toca.
    const other = await addOk(o, cat.bebida, 1, []);
    await db()
      .from("order_items")
      .update({ status: "void", voided_by: a.membershipId, void_reason: "Prueba", voided_at: new Date().toISOString() })
      .eq("id", other.item_id);
    expect((await remove(a.client, a.orgId, o.orderId, other.item_id, o.version)).error?.message).toBe("conflict");
  });

  it("una línea de otra cuenta o inexistente es not_found", async () => {
    const o1 = await freshOrder();
    const o2 = await freshOrder();
    const line = await addOk(o1, cat.bebida, 1, []);
    const upd = await update(a.client, a.orgId, o2.orderId, line.item_id, o2.version, 2, []);
    expect(upd.error?.message).toBe("not_found");
    const rem = await remove(a.client, a.orgId, o2.orderId, randomUUID(), o2.version);
    expect(rem.error?.message).toBe("not_found");
    expect((await itemRow(line.item_id)).qty).toBe(1);
  });
});

describe("copias en la línea", () => {
  it("el nombre y los precios copiados no cambian si luego se edita el catálogo", async () => {
    const o = await freshOrder();
    const res = await addOk(o, cat.quesadilla, 1, [cat.quesillo, cat.crema]);
    const before = await itemRow(res.item_id);
    const modsBefore = await modsOf(res.item_id);
    expect(before).toMatchObject({ name_snapshot: "Quesadilla", base_price_cents: 0, tax_rate_bps: 1600, tax_kind: "rate" });

    await db().from("products").update({ name: "Quesadilla renombrada", base_price_cents: 9999 }).eq("id", cat.quesadilla);
    await db().from("modifiers").update({ name: "Quesillo renombrado", price_cents: 5 }).eq("id", cat.quesillo);
    await db().from("modifiers").update({ price_cents: 1 }).eq("id", cat.crema);
    await db().from("section_prices").update({ price_cents: 1234 }).eq("product_id", cat.quesadilla).eq("section_id", cat.verdeSection);
    await db().from("taxes").update({ rate_bps: 800 }).eq("id", cat.taxIva);

    const after = await itemRow(res.item_id);
    expect(after).toMatchObject({
      name_snapshot: "Quesadilla",
      base_price_cents: 0,
      tax_rate_bps: 1600,
      tax_kind: "rate",
      line_total_cents: 4800,
      tax_cents: before.tax_cents,
    });
    expect(await modsOf(res.item_id)).toEqual(modsBefore);

    // Se restaura el catálogo para el resto de las pruebas.
    await db().from("products").update({ name: "Quesadilla", base_price_cents: 0 }).eq("id", cat.quesadilla);
    await db().from("modifiers").update({ name: "Quesillo", price_cents: 999 }).eq("id", cat.quesillo);
    await db().from("modifiers").update({ price_cents: 800 }).eq("id", cat.crema);
    await db().from("section_prices").update({ price_cents: 4000 }).eq("product_id", cat.quesadilla).eq("section_id", cat.verdeSection);
    await db().from("taxes").update({ rate_bps: 1600 }).eq("id", cat.taxIva);
  });
});

describe("permisos y estado de la cuenta", () => {
  it("un miembro de otro negocio y un usuario sin membresía reciben forbidden", async () => {
    const o = await freshOrder();
    const item = await addOk(o, cat.bebida, 1, []);
    for (const res of [
      await add(b.client, a.orgId, o.orderId, o.version, cat.bebida, 1, []),
      await update(b.client, a.orgId, o.orderId, item.item_id, o.version, 2, []),
      await remove(b.client, a.orgId, o.orderId, item.item_id, o.version),
    ]) {
      expect(res.error?.message).toBe("forbidden");
      expect(res.error?.code).toBe("42501");
    }
    // Un miembro de B con p_org = B no ve la cuenta de A.
    const own = await add(b.client, b.orgId, o.orderId, o.version, cat.bebida, 1, []);
    expect(own.error?.message).toBe("not_found");
    // Sin sesión.
    const anon = await add(anonClient(), a.orgId, o.orderId, o.version, cat.bebida, 1, []);
    expect(anon.error).not.toBeNull();
    expect((await itemRow(item.item_id)).qty).toBe(1);
  });

  it("un cajero sin order.manage recibe forbidden; con el permiso (mesero) puede", async () => {
    const org = await createOrgWithOwner(`Líneas permisos ${randomUUID().slice(0, 6)}`);
    orgIds.push(org.orgId);
    userIds.push(org.userId);
    const member = await createOrgMember(org.orgId, "cashier");
    userIds.push(member.userId);
    const catalog = await seedCatalog(org.orgId);
    const o = await freshOrder(org, member.client);
    expect((await add(member.client, org.orgId, o.orderId, o.version, catalog.bebida, 1, [])).error).toBeNull();
    await db()
      .from("role_permissions")
      .delete()
      .eq("org_id", org.orgId)
      .eq("role", "cashier")
      .eq("permission_key", "order.manage");
    const res = await add(member.client, org.orgId, o.orderId, o.version + 1, catalog.bebida, 1, []);
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");

    const w = await freshOrder(a, waiter.client);
    expect((await addOk(w, cat.bebida, 1, [], waiter.client)).total_cents).toBe(3500);
  });

  it("una membresía desactivada recibe forbidden", async () => {
    const o = await freshOrder();
    const gone = await createOrgMember(a.orgId, "cashier");
    userIds.push(gone.userId);
    expect((await add(gone.client, a.orgId, o.orderId, o.version, cat.bebida, 1, [])).error).toBeNull();
    await db().from("memberships").update({ active: false }).eq("id", gone.membershipId);
    const res = await add(gone.client, a.orgId, o.orderId, o.version + 1, cat.bebida, 1, []);
    expect(res.error?.message).toBe("forbidden");
  });

  it("una cuenta cancelada rechaza las tres operaciones con conflict", async () => {
    const o = await freshOrder();
    const item = await addOk(o, cat.bebida, 1, []);
    const cancelled = await a.client.rpc("cancel_order", {
      p_org: a.orgId,
      p_order: o.orderId,
      p_expected_version: o.version,
      p_reason: "Prueba",
    });
    expect(cancelled.error).toBeNull();
    const v = (cancelled.data as { version: number }).version;
    for (const res of [
      await add(a.client, a.orgId, o.orderId, v, cat.bebida, 1, []),
      await update(a.client, a.orgId, o.orderId, item.item_id, v, 2, []),
      await remove(a.client, a.orgId, o.orderId, item.item_id, v),
    ]) {
      expect(res.error?.message).toBe("conflict");
      expect(res.error?.code).toBe("P0001");
    }
    expect((await itemRow(item.item_id)).qty).toBe(1);
  });

  it("una cuenta que no existe, o es de otro negocio, es not_found", async () => {
    const res = await add(a.client, a.orgId, randomUUID(), 1, cat.bebida, 1, []);
    expect(res.error?.message).toBe("not_found");
    const o = await freshOrder(b);
    const foreign = await add(a.client, a.orgId, o.orderId, o.version, cat.bebida, 1, []);
    expect(foreign.error?.message).toBe("not_found");
  });

  it("los clientes no pueden escribir líneas directamente ni llamar al cálculo interno", async () => {
    const o = await freshOrder();
    const direct = await a.client.from("order_items").insert({
      org_id: a.orgId,
      order_id: o.orderId,
      product_id: cat.bebida,
      name_snapshot: "x",
      base_price_cents: 1,
      tax_rate_bps: 0,
      tax_kind: "exempt",
      qty: 1,
      added_by: a.membershipId,
      line_total_cents: 1,
      tax_cents: 0,
    });
    expect(direct.error?.code).toBe("42501");
    const internal = await a.client.rpc("_price_line", {
      p_org: a.orgId,
      p_product: cat.bebida,
      p_modifier_ids: [],
    });
    expect(internal.error).not.toBeNull();
  });
});

describe("paridad con priceLine (TypeScript)", () => {
  /** Lee de la base lo mismo que ve el cálculo SQL y lo pasa a `priceLine`. */
  async function tsPrice(productId: string, modifierIds: string[]): Promise<number> {
    const product = await one(
      db().from("products").select("base_price_cents").eq("id", productId).single<{ base_price_cents: number }>(),
      "producto",
    );
    const { data: prices } = await db().from("section_prices").select("section_id, price_cents").eq("product_id", productId);
    const pricing: ProductPricing = {
      baseCents: product.base_price_cents,
      sectionPrices: Object.fromEntries((prices ?? []).map((p) => [p.section_id as string, p.price_cents as number])),
    };
    const { data: mods } = await db().from("modifiers").select("section_id, price_cents").in("id", modifierIds);
    const options: OptionRef[] = (mods ?? []).map((m) => ({
      sectionId: m.section_id as string | null,
      priceCents: m.price_cents as number,
    }));
    return priceLine(pricing, options);
  }

  it("coincide con la línea guardada por add_item en los tres ejemplos", async () => {
    const examples: [string, string[], number][] = [
      [cat.quesadilla, [cat.quesillo, cat.extraVerde, cat.crema], 5800],
      [cat.pambazo, [cat.rajas], 7500],
      [cat.bebida, [], 3500],
    ];
    for (const [product, mods, expected] of examples) {
      const o = await freshOrder();
      const res = await addOk(o, product, 1, mods);
      const stored = (await itemRow(res.item_id)).line_total_cents;
      expect(stored).toBe(expected);
      expect(await tsPrice(product, mods)).toBe(stored);
    }
  });
});
