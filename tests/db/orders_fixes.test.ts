import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, cleanup, createOrgMember, createOrgWithOwner, type OrgMember, type OrgWithOwner } from "./helpers";
import { freshOrder as freshOrderRaw, ins, one } from "./helpers/orders";

/**
 * Bloque 3A, Tarea 6 (migración 0020): `close_shift` con topes y `update_item` que
 * conserva el precio de las opciones que la línea ya tenía.
 */

let a: OrgWithOwner;
let waiter: OrgMember;
const orgIds: string[] = [];
const userIds: string[] = [];
let iva = "";
let category = "";

const db = () => adminClient();

beforeAll(async () => {
  a = await createOrgWithOwner(`Correcciones ${randomUUID().slice(0, 8)}`);
  orgIds.push(a.orgId);
  userIds.push(a.userId);
  waiter = await createOrgMember(a.orgId, "waiter");
  userIds.push(waiter.userId);
  category = await ins("categories", { org_id: a.orgId, name: "Antojitos", sort_order: 1 }, "categoría");
  iva = (await one(db().from("taxes").select("id").eq("org_id", a.orgId).eq("name", "IVA 16 %").single<{ id: string }>(), "IVA")).id;
}, 90_000);

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

type Ord = { orderId: string; version: number };
const fresh = () => freshOrderRaw(a);

interface Cat {
  product: string;
  group: string; // Complementos 0..3
  section: string;
  opA: string; // 500
  opB: string; // 800
  opS: string; // con sección "Verde": precio de sección 1000 (el propio, 0, se ignora)
  opC: string; // 300
  required: string; // grupo Guisado 1..1
  r1: string;
  r2: string;
}

/** Producto nuevo (base 4000) con un grupo opcional con sección y otro obligatorio. */
async function seedProduct(base = 4000): Promise<Cat> {
  const org = a.orgId;
  const product = await ins("products", { org_id: org, category_id: category, tax_id: iva, name: `Prod ${randomUUID().slice(0, 6)}`, base_price_cents: base, active: true }, "producto");
  const group = await ins("modifier_groups", { org_id: org, name: "Complementos", min_select: 0, max_select: 3 }, "grupo");
  const required = await ins("modifier_groups", { org_id: org, name: "Guisado", min_select: 1, max_select: 1 }, "grupo");
  const section = await ins("modifier_sections", { org_id: org, group_id: group, name: "Verde", sort_order: 1 }, "sección");
  const opt = (g: string, name: string, price: number, extra: Record<string, unknown> = {}) =>
    ins("modifiers", { org_id: org, group_id: g, name, price_cents: price, ...extra }, name);
  const opA = await opt(group, "Crema", 500);
  const opB = await opt(group, "Aguacate", 800);
  const opC = await opt(group, "Queso", 300);
  const opS = await opt(group, "Salsa verde", 0, { section_id: section });
  const r1 = await opt(required, "Rajas", 0);
  const r2 = await opt(required, "Quesillo", 600);
  for (const [g, n] of [
    [group, 1],
    [required, 2],
  ] as const) {
    const { error } = await db().from("product_modifier_groups").insert({ org_id: org, product_id: product, group_id: g, sort_order: n });
    if (error) throw new Error(error.message);
  }
  const sp = await db().from("section_prices").insert({ org_id: org, product_id: product, group_id: group, section_id: section, price_cents: 1000 });
  if (sp.error) throw new Error(sp.error.message);
  return { product, group, section, opA, opB, opC, opS, required, r1, r2 };
}

const add = (client: SupabaseClient, o: Ord, product: string, qty: number, mods: string[]) =>
  client.rpc("add_item", { p_org: a.orgId, p_order: o.orderId, p_expected_version: o.version, p_product: product, p_qty: qty, p_note: null, p_modifier_ids: mods });
const update = (client: SupabaseClient, o: Ord, item: string, qty: number, mods: string[], note: string | null = null) =>
  client.rpc("update_item", { p_org: a.orgId, p_order: o.orderId, p_item: item, p_expected_version: o.version, p_qty: qty, p_note: note, p_modifier_ids: mods });
const remove = (client: SupabaseClient, o: Ord, item: string) =>
  client.rpc("remove_item", { p_org: a.orgId, p_order: o.orderId, p_item: item, p_expected_version: o.version });

async function addOk(o: Ord, product: string, qty: number, mods: string[], client = a.client): Promise<string> {
  const res = await add(client, o, product, qty, mods);
  if (res.error) throw new Error(`add_item: ${res.error.message}`);
  o.version = (res.data as { version: number }).version;
  return (res.data as { item_id: string }).item_id;
}
async function updateOk(o: Ord, item: string, qty: number, mods: string[], client = a.client) {
  const res = await update(client, o, item, qty, mods);
  if (res.error) throw new Error(`update_item: ${res.error.message}`);
  o.version = (res.data as { version: number }).version;
  return res.data as { total_cents: number };
}

const lineRow = (id: string) =>
  one(db().from("order_items").select("*").eq("id", id).single<Record<string, unknown>>(), "línea");
async function optionRows(id: string) {
  const { data, error } = await db()
    .from("order_item_modifiers")
    .select("modifier_id, name_snapshot, section_name_snapshot, price_cents")
    .eq("item_id", id);
  if (error) throw new Error(error.message);
  return data as { modifier_id: string; name_snapshot: string; section_name_snapshot: string | null; price_cents: number }[];
}
const prices = (rows: { modifier_id: string; price_cents: number }[]) =>
  Object.fromEntries(rows.map((r) => [r.modifier_id, r.price_cents]));

describe("update_item conserva lo que la línea ya tenía", () => {
  it("cambiar solo la cantidad después de editar el catálogo no cambia el precio unitario", async () => {
    const c = await seedProduct();
    const o = await fresh();
    const item = await addOk(o, c.product, 1, [c.r1, c.opA, c.opS]);
    // 4000 + 0 + 500 + 1000 (precio de sección).
    expect((await lineRow(item)).line_total_cents).toBe(5500);

    // El catálogo cambia: base, precio de la opción y precio de sección.
    await db().from("products").update({ base_price_cents: 9000 }).eq("id", c.product);
    await db().from("modifiers").update({ price_cents: 900 }).eq("id", c.opA);
    await db().from("section_prices").update({ price_cents: 2500 }).eq("product_id", c.product).eq("section_id", c.section);

    const out = await updateOk(o, item, 3, [c.r1, c.opA, c.opS]);
    expect(out.total_cents).toBe(5500 * 3);
    const row = await lineRow(item);
    expect(row).toMatchObject({ qty: 3, base_price_cents: 4000, line_total_cents: 16500 });
    expect(prices(await optionRows(item))).toEqual({ [c.r1]: 0, [c.opA]: 500, [c.opS]: 1000 });
    const names = Object.fromEntries((await optionRows(item)).map((r) => [r.modifier_id, [r.name_snapshot, r.section_name_snapshot]]));
    expect(names[c.opS]).toEqual(["Salsa verde", "Verde"]);
  });

  it("una opción nueva se cotiza con el precio vigente y las que ya estaban conservan el viejo", async () => {
    const c = await seedProduct();
    const o = await fresh();
    const item = await addOk(o, c.product, 2, [c.r1, c.opA]);
    await db().from("modifiers").update({ price_cents: 999 }).eq("id", c.opA);
    await db().from("modifiers").update({ price_cents: 1100 }).eq("id", c.opB);
    await db().from("section_prices").update({ price_cents: 1500 }).eq("product_id", c.product).eq("section_id", c.section);

    const out = await updateOk(o, item, 2, [c.r1, c.opA, c.opB, c.opS]);
    // (4000 + 0 + 500 viejo + 1100 nuevo + 1500 de sección nuevo) × 2
    expect(out.total_cents).toBe((4000 + 500 + 1100 + 1500) * 2);
    expect(prices(await optionRows(item))).toEqual({ [c.r1]: 0, [c.opA]: 500, [c.opB]: 1100, [c.opS]: 1500 });
  });

  it("quitar una opción funciona, y cambiar una por otra cotiza solo la nueva", async () => {
    const c = await seedProduct();
    const o = await fresh();
    const item = await addOk(o, c.product, 1, [c.r2, c.opA, c.opB]);
    expect((await lineRow(item)).line_total_cents).toBe(4000 + 600 + 500 + 800);
    expect((await updateOk(o, item, 1, [c.r2, c.opB])).total_cents).toBe(4000 + 600 + 800);
    await db().from("modifiers").update({ price_cents: 350 }).eq("id", c.opC);
    expect((await updateOk(o, item, 1, [c.r1, c.opC])).total_cents).toBe(4000 + 0 + 350);
    expect(Object.keys(prices(await optionRows(item))).sort()).toEqual([c.r1, c.opC].sort());
    expect((await db().from("orders").select("total_cents").eq("id", o.orderId).single()).data?.total_cents).toBe(4350);
  });

  it("producto desactivado: cambiar solo cantidad o nota se permite; cambiar opciones, invalid", async () => {
    const c = await seedProduct();
    const o = await fresh();
    const item = await addOk(o, c.product, 1, [c.r1, c.opA]);
    await db().from("products").update({ active: false }).eq("id", c.product);

    expect((await updateOk(o, item, 4, [c.r1, c.opA])).total_cents).toBe(4500 * 4);
    const note = await update(a.client, o, item, 4, [c.r1, c.opA], "sin cebolla");
    expect(note.error).toBeNull();
    o.version = (note.data as { version: number }).version;
    expect((await lineRow(item)).note).toBe("sin cebolla");

    for (const mods of [[c.r1], [c.r1, c.opA, c.opB], [c.r2, c.opA]]) {
      const res = await update(a.client, o, item, 4, mods);
      expect(res.error?.message).toBe("invalid");
    }
    expect(prices(await optionRows(item))).toEqual({ [c.r1]: 0, [c.opA]: 500 });
    expect((await lineRow(item)).qty).toBe(4);
  });

  // Migración 0022 (M1 de la revisión final): desactivar una categoría saca sus productos de la
  // venta también en la base, no solo en el menú.
  it("categoría desactivada: add_item responde invalid; la línea que ya estaba admite cantidad y nota, no opciones nuevas", async () => {
    const c = await seedProduct();
    const own = await ins("categories", { org_id: a.orgId, name: `Desayunos ${randomUUID().slice(0, 6)}`, sort_order: 9 }, "categoría");
    const moved = await db().from("products").update({ category_id: own }).eq("id", c.product);
    expect(moved.error).toBeNull();
    const o = await fresh();
    const item = await addOk(o, c.product, 1, [c.r1, c.opA]);

    const off = await db().from("categories").update({ active: false }).eq("id", own);
    expect(off.error).toBeNull();
    const before = await db().from("orders").select("version, total_cents").eq("id", o.orderId).single();
    const res = await add(a.client, o, c.product, 1, [c.r1]);
    expect(res.error?.message).toBe("invalid");
    expect(res.error?.code).toBe("P0001");
    expect((await db().from("orders").select("version, total_cents").eq("id", o.orderId).single()).data).toEqual(before.data);
    expect((await db().from("order_items").select("id").eq("order_id", o.orderId)).data).toHaveLength(1);

    // La línea existente: como con un producto desactivado (0020).
    expect((await updateOk(o, item, 2, [c.r1, c.opA])).total_cents).toBe(4500 * 2);
    for (const mods of [[c.r1], [c.r1, c.opA, c.opB]]) {
      expect((await update(a.client, o, item, 2, mods)).error?.message).toBe("invalid");
    }
    expect(prices(await optionRows(item))).toEqual({ [c.r1]: 0, [c.opA]: 500 });

    // Reactivada la categoría, todo vuelve a funcionar.
    await db().from("categories").update({ active: true }).eq("id", own);
    await addOk(o, c.product, 1, [c.r1]);
    await updateOk(o, item, 2, [c.r1, c.opA, c.opB]);
  });

  it("una opción desactivada o quitada del producto no impide editar sin cambiar opciones; añadir otra tampoco la rompe", async () => {
    const c = await seedProduct();
    const o = await fresh();
    const item = await addOk(o, c.product, 1, [c.r1, c.opA, c.opB]);
    await db().from("modifiers").update({ active: false }).eq("id", c.opA);
    expect((await updateOk(o, item, 2, [c.r1, c.opA, c.opB])).total_cents).toBe((4000 + 500 + 800) * 2);
    // Cambia el conjunto (añade una activa) y la desactivada que se conserva no estorba.
    expect((await updateOk(o, item, 2, [c.r1, c.opA, c.opB, c.opC])).total_cents).toBe((4000 + 500 + 800 + 300) * 2);
    // Pero una opción NUEVA desactivada sí se rechaza.
    await db().from("modifiers").update({ active: false }).eq("id", c.opS);
    const res = await update(a.client, o, item, 2, [c.r1, c.opA, c.opB, c.opC, c.opS]);
    expect(res.error?.message).toBe("invalid");

    // Quitada del producto: el grupo ya no se ofrece, la línea sigue editable por cantidad.
    const c2 = await seedProduct();
    const o2 = await fresh();
    const item2 = await addOk(o2, c2.product, 1, [c2.r1, c2.opA]);
    await db().from("product_modifier_groups").delete().eq("product_id", c2.product).eq("group_id", c2.group);
    expect((await updateOk(o2, item2, 5, [c2.r1, c2.opA])).total_cents).toBe(4500 * 5);
  });

  it("los mínimos y máximos de cada grupo se siguen exigiendo sobre la selección final", async () => {
    const c = await seedProduct();
    const o = await fresh();
    const item = await addOk(o, c.product, 1, [c.r1]);
    expect((await update(a.client, o, item, 1, [])).error?.message).toBe("invalid"); // Guisado obligatorio
    expect((await update(a.client, o, item, 1, [c.r1, c.r2])).error?.message).toBe("invalid"); // máx. 1
    expect((await update(a.client, o, item, 1, [c.r1, c.opA, c.opB, c.opC, c.opS])).error?.message).toBe("invalid"); // máx. 3
    expect((await update(a.client, o, item, 1, [c.r1, randomUUID()])).error?.message).toBe("invalid");
    expect((await update(a.client, o, item, 1, [c.r1, c.r1])).error?.message).toBe("invalid");
    expect(prices(await optionRows(item))).toEqual({ [c.r1]: 0 });
  });

  it("un mesero (order.manage) puede editar y quitar líneas", async () => {
    const c = await seedProduct();
    const o = await fresh();
    const item = await addOk(o, c.product, 1, [c.r1], waiter.client);
    expect((await updateOk(o, item, 2, [c.r1, c.opA], waiter.client)).total_cents).toBe(4500 * 2);
    const removed = await remove(waiter.client, o, item);
    expect(removed.error).toBeNull();
    expect(removed.data).toMatchObject({ total_cents: 0 });
    expect((await db().from("order_items").select("id").eq("id", item)).data).toEqual([]);
  });
});

describe("dinero: desbordes", () => {
  it("el total de una línea que no cabe en un entero (2e9 × 2) responde invalid, al agregar y al editar", async () => {
    const c = await seedProduct(2_000_000_000);
    const o = await fresh();
    // Sin grupo obligatorio no se puede agregar: usamos el producto sin opciones.
    const plain = await ins("products", { org_id: a.orgId, category_id: category, tax_id: iva, name: `Caro ${randomUUID().slice(0, 6)}`, base_price_cents: 2_000_000_000, active: true }, "producto");
    const over = await add(a.client, o, plain, 2, []);
    expect(over.error?.message).toBe("invalid");
    expect(over.error?.code).toBe("P0001");
    const item = await addOk(o, plain, 1, []);
    const edit = await update(a.client, o, item, 2, []);
    expect(edit.error?.message).toBe("invalid");
    expect((await lineRow(item)).qty).toBe(1);
    expect(c.product).toBeTruthy();
  });

  it("la suma de la cuenta por encima de un entero responde invalid y no escribe", async () => {
    const o = await fresh();
    const big = await ins("products", { org_id: a.orgId, category_id: category, tax_id: iva, name: `Grande ${randomUUID().slice(0, 6)}`, base_price_cents: 1_200_000_000, active: true }, "producto");
    const first = await addOk(o, big, 1, []);
    const second = await add(a.client, o, big, 1, []);
    expect(second.error?.message).toBe("invalid");
    expect((await db().from("orders").select("total_cents, version").eq("id", o.orderId).single()).data).toMatchObject({
      total_cents: 1_200_000_000,
      version: o.version,
    });
    // Con una línea más barata y editando hacia arriba también se rechaza.
    const cheap = await ins("products", { org_id: a.orgId, category_id: category, tax_id: iva, name: `Barato ${randomUUID().slice(0, 6)}`, base_price_cents: 700_000_000, active: true }, "producto");
    const l2 = await addOk(o, cheap, 1, []);
    expect((await update(a.client, o, l2, 2, [])).error?.message).toBe("invalid");
    expect((await lineRow(l2)).qty).toBe(1);
    expect(first).toBeTruthy();
  });
});

describe("close_shift: topes", () => {
  async function newShift(): Promise<string> {
    const branch = await ins("branches", { org_id: a.orgId, name: `Sucursal ${randomUUID().slice(0, 6)}` }, "sucursal");
    const res = await a.client.rpc("open_shift", { p_org: a.orgId, p_branch: branch, p_opening_cash_cents: 50000 });
    if (res.error) throw new Error(res.error.message);
    return (res.data as { shift_id: string }).shift_id;
  }
  const close = (shift: string, counted: number | null) =>
    a.client.rpc("close_shift", { p_org: a.orgId, p_shift: shift, p_counted_cash_cents: counted, p_note: null });
  const status = async (shift: string) =>
    (await db().from("shifts").select("status").eq("id", shift).single()).data?.status;

  it("un contado enorme responde invalid (no 22003) y el turno sigue abierto; el tope exacto cierra", async () => {
    const shift = await newShift();
    for (const counted of [2_147_483_647, 100_000_001, 1_000_000_000]) {
      const res = await close(shift, counted);
      expect(res.error?.message, String(counted)).toBe("invalid");
      expect(res.error?.code, String(counted)).toBe("P0001");
    }
    expect((await close(shift, -1)).error?.message).toBe("invalid");
    expect(await status(shift)).toBe("open");
    const ok = await close(shift, 100_000_000);
    expect(ok.error).toBeNull();
    expect(ok.data).toMatchObject({ expected_cash_cents: 50000, counted_cash_cents: 100_000_000, difference_cents: 99_950_000 });
    expect(await status(shift)).toBe("closed");
  });

  it("un esperado que no cabe en un entero (movimientos enormes) responde invalid y el turno sigue abierto", async () => {
    const shift = await newShift();
    for (let i = 0; i < 2; i++) {
      const mv = await a.client.rpc("add_cash_movement", { p_org: a.orgId, p_shift: shift, p_kind: "in", p_amount_cents: 2_000_000_000, p_reason: "Prueba" });
      expect(mv.error).toBeNull();
    }
    const res = await close(shift, 0);
    expect(res.error?.message).toBe("invalid");
    expect(res.error?.code).toBe("P0001");
    expect(await status(shift)).toBe("open");
    // Sacar efectivo lo devuelve a un rango válido y cierra.
    const out = await a.client.rpc("add_cash_movement", { p_org: a.orgId, p_shift: shift, p_kind: "out", p_amount_cents: 2_000_000_000, p_reason: "Prueba" });
    expect(out.error).toBeNull();
    const ok = await close(shift, 1000);
    expect(ok.error).toBeNull();
    expect(ok.data).toMatchObject({ expected_cash_cents: 2_000_050_000, counted_cash_cents: 1000, difference_cents: -2_000_049_000 });
  });

  it("un cierre normal sigue funcionando", async () => {
    const shift = await newShift();
    const res = await close(shift, 49500);
    expect(res.error).toBeNull();
    expect(res.data).toMatchObject({ expected_cash_cents: 50000, counted_cash_cents: 49500, difference_cents: -500 });
  });
});
