import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";

/**
 * Modificadores y precios por sección (migración 0011): grupos de opciones,
 * secciones, opciones, ligadura de grupos a productos y precio de cada sección
 * por producto. Se prueba con sesiones reales (PostgREST + RLS) y, donde la
 * defensa es la propia base (claves foráneas compuestas, checks), con la clave de
 * servicio, que se salta el RLS: así solo queda la integridad referencial.
 */

const env = loadLocalEnv();

const CHECK = "23514";
const FK = "23503";
const UNIQUE = "23505";
const DENIED = "42501";
const COUNT = { count: "exact" } as const;

type Row = Record<string, unknown>;

let db: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: TestUser;
let cashier: TestUser;
let waiter: TestUser;
const orgIds: string[] = [];
const userIds: string[] = [];

async function addMember(org: OrgWithOwner, role: "manager" | "cashier" | "waiter"): Promise<TestUser> {
  const user = await createUser(role);
  userIds.push(user.userId);
  const { error } = await adminClient()
    .from("memberships")
    .insert({ org_id: org.orgId, user_id: user.userId, role, display_name: `${role} de prueba` });
  if (error) throw new Error(error.message);
  return user;
}

/** Inserta con la clave de servicio y devuelve el `id` de la fila nueva. */
async function insertId(table: string, row: Row): Promise<string> {
  const { data, error } = await adminClient().from(table).insert(row).select("id").single<{ id: string }>();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id;
}

/** Inserta con la clave de servicio una fila que no tiene `id` (tablas de ligadura). */
async function insertRow(table: string, row: Row): Promise<void> {
  const { error } = await adminClient().from(table).insert(row);
  if (error) throw new Error(`${table}: ${error.message}`);
}

const baseOf = new Map<string, { categoryId: string; taxId: string }>();

/** Un producto del negocio (con su categoría e impuesto, que se crean una vez por negocio). */
async function product(orgId: string, name = "Quesadilla"): Promise<string> {
  let base = baseOf.get(orgId);
  if (!base) {
    const categoryId = await insertId("categories", { org_id: orgId, name: "Antojitos" });
    const { data, error } = await adminClient()
      .from("taxes")
      .select("id")
      .eq("org_id", orgId)
      .eq("name", "IVA 16 %")
      .single<{ id: string }>();
    if (error) throw new Error(error.message);
    base = { categoryId, taxId: data.id };
    baseOf.set(orgId, base);
  }
  return insertId("products", {
    org_id: orgId,
    category_id: base.categoryId,
    tax_id: base.taxId,
    name,
    base_price_cents: 0,
  });
}

const group = (orgId: string, name: string, min = 0, max = 1) =>
  insertId("modifier_groups", { org_id: orgId, name, min_select: min, max_select: max });
const section = (orgId: string, groupId: string, name: string) =>
  insertId("modifier_sections", { org_id: orgId, group_id: groupId, name });

/**
 * Un árbol completo en un negocio:
 *   producto ── ligado a ── guisado (secciones verde, roja, naranja) y extra (sección extraVerde)
 *   complementos: sin secciones y SIN ligar al producto
 *   precios por sección: verde y roja del guisado, extraVerde del extra; naranja sin precio
 *   suelto / sueltaSec: un grupo y una sección sin ninguna dependencia (se pueden borrar)
 */
async function tree(orgId: string) {
  const prod = await product(orgId);
  const guisado = await group(orgId, "Guisado", 1, 1);
  const extra = await group(orgId, "Guisado extra", 0, 10);
  const complementos = await group(orgId, "Complementos", 0, 5);
  const suelto = await group(orgId, "Suelto");
  const verde = await section(orgId, guisado, "Verde");
  const roja = await section(orgId, guisado, "Roja");
  const naranja = await section(orgId, guisado, "Naranja");
  const extraVerde = await section(orgId, extra, "Verde");
  const sueltaSec = await section(orgId, guisado, "Suelta");
  const chorizo = await insertId("modifiers", {
    org_id: orgId, group_id: guisado, section_id: verde, name: "Chorizo",
  });
  const crema = await insertId("modifiers", {
    org_id: orgId, group_id: complementos, section_id: null, name: "Crema", price_cents: 800,
  });
  for (const g of [guisado, extra]) {
    await insertRow("product_modifier_groups", { org_id: orgId, product_id: prod, group_id: g, sort_order: 1 });
  }
  await insertRow("section_prices", { org_id: orgId, product_id: prod, group_id: guisado, section_id: verde, price_cents: 4000 });
  await insertRow("section_prices", { org_id: orgId, product_id: prod, group_id: guisado, section_id: roja, price_cents: 5000 });
  await insertRow("section_prices", { org_id: orgId, product_id: prod, group_id: extra, section_id: extraVerde, price_cents: 1000 });
  return { orgId, prod, guisado, extra, complementos, suelto, verde, roja, naranja, extraVerde, sueltaSec, chorizo, crema };
}
type Tree = Awaited<ReturnType<typeof tree>>;

let ta: Tree;
let tb: Tree;

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Modificadores A ${run}`);
  b = await createOrgWithOwner(`Modificadores B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  manager = await addMember(a, "manager");
  cashier = await addMember(a, "cashier");
  waiter = await addMember(a, "waiter");
  ta = await tree(a.orgId);
  tb = await tree(b.orgId);
}, 60_000);

afterAll(async () => {
  try {
    await cleanup(orgIds, userIds);
  } finally {
    await db?.end();
  }
}, 60_000);

describe("grupos de opciones: mínimo y máximo", () => {
  it("min_select mayor que max_select se rechaza (y mínimo negativo o máximo menor que 1)", async () => {
    const bad = [
      { min_select: 2, max_select: 1 },
      { min_select: 11, max_select: 10 },
      { min_select: -1, max_select: 1 },
      { min_select: 0, max_select: 0 },
      { min_select: 0, max_select: -3 },
    ];
    for (const limits of bad) {
      const res = await adminClient().from("modifier_groups").insert({ org_id: a.orgId, name: "Malo", ...limits });
      expect(res.error?.code, JSON.stringify(limits)).toBe(CHECK);
    }
    for (const limits of [
      { min_select: 1, max_select: 1 },
      { min_select: 0, max_select: 10 },
      { min_select: 2, max_select: 2 },
      { min_select: 0, max_select: 1 },
    ]) {
      const res = await adminClient().from("modifier_groups").insert({ org_id: a.orgId, name: "Bueno", ...limits });
      expect(res.error, JSON.stringify(limits)).toBeNull();
    }
    // Sin indicar nada: mínimo 0 y máximo 1.
    const id = await insertId("modifier_groups", { org_id: a.orgId, name: "Por omisión" });
    const { rows } = await db.query("select min_select, max_select from public.modifier_groups where id = $1", [id]);
    expect(rows).toEqual([{ min_select: 0, max_select: 1 }]);
  });

  it("al editar tampoco: el dueño no puede dejar un grupo con mínimo mayor que máximo", async () => {
    const id = await group(a.orgId, "Editable", 1, 1);
    for (const change of [{ min_select: 2 }, { max_select: 0 }, { min_select: -1 }, { min_select: 3, max_select: 2 }]) {
      const res = await a.client.from("modifier_groups").update(change).eq("id", id);
      expect(res.error?.code, JSON.stringify(change)).toBe(CHECK);
    }
    const ok = await a.client.from("modifier_groups").update({ min_select: 1, max_select: 3 }, COUNT).eq("id", id);
    expect(ok.error).toBeNull();
    expect(ok.count).toBe(1);
  });
});

describe("opciones y secciones", () => {
  it("una opción no puede usar una sección de otro grupo", async () => {
    const admin = adminClient();
    // Sección del grupo "extra" usada en una opción del grupo "guisado".
    const wrongGroup = await admin.from("modifiers").insert({
      org_id: a.orgId, group_id: ta.guisado, section_id: ta.extraVerde, name: "Cruzada",
    });
    expect(wrongGroup.error?.code).toBe(FK);
    // Lo mismo con la sesión del dueño.
    const viaOwner = await a.client.from("modifiers").insert({
      org_id: a.orgId, group_id: ta.guisado, section_id: ta.extraVerde, name: "Cruzada",
    });
    expect(viaOwner.error?.code).toBe(FK);
    // Sección de un grupo de otro negocio.
    const otherOrgSection = await admin.from("modifiers").insert({
      org_id: a.orgId, group_id: ta.guisado, section_id: tb.verde, name: "De otro negocio",
    });
    expect(otherOrgSection.error?.code).toBe(FK);
    // Grupo de otro negocio.
    const otherOrgGroup = await admin.from("modifiers").insert({
      org_id: a.orgId, group_id: tb.guisado, section_id: null, name: "Grupo ajeno",
    });
    expect(otherOrgGroup.error?.code).toBe(FK);
    const otherOrgBoth = await admin.from("modifiers").insert({
      org_id: a.orgId, group_id: tb.guisado, section_id: tb.verde, name: "Todo ajeno",
    });
    expect(otherOrgBoth.error?.code).toBe(FK);
    // Un grupo que no existe, aunque no lleve sección.
    const ghost = await admin.from("modifiers").insert({
      org_id: a.orgId, group_id: randomUUID(), section_id: null, name: "Fantasma",
    });
    expect(ghost.error?.code).toBe(FK);
  });

  it("una opción sin sección es válida, y con una sección de su propio grupo también", async () => {
    const noSection = await adminClient().from("modifiers").insert({
      org_id: a.orgId, group_id: ta.complementos, section_id: null, name: "Lechuga", price_cents: 800,
    });
    expect(noSection.error).toBeNull();
    const own = await a.client.from("modifiers").insert({
      org_id: a.orgId, group_id: ta.guisado, section_id: ta.roja, name: "Tinga de res",
    });
    expect(own.error).toBeNull();
    // Un complemento sin sección en un grupo que sí tiene secciones también es válido.
    const mixed = await adminClient().from("modifiers").insert({
      org_id: a.orgId, group_id: ta.guisado, section_id: null, name: "Sin sección", price_cents: 100,
    });
    expect(mixed.error).toBeNull();
  });

  it("al editar una opción, su sección sigue siendo de su grupo (o ninguna)", async () => {
    const id = await insertId("modifiers", {
      org_id: a.orgId, group_id: ta.guisado, section_id: ta.verde, name: "Movible",
    });
    const toOtherGroup = await a.client.from("modifiers").update({ section_id: ta.extraVerde }).eq("id", id);
    expect(toOtherGroup.error?.code).toBe(FK);
    const toOtherOrg = await a.client.from("modifiers").update({ section_id: tb.verde }).eq("id", id);
    expect(toOtherOrg.error?.code).toBe(FK);
    const toSibling = await a.client.from("modifiers").update({ section_id: ta.roja }, COUNT).eq("id", id);
    expect(toSibling.error).toBeNull();
    expect(toSibling.count).toBe(1);
    const toNone = await a.client.from("modifiers").update({ section_id: null }, COUNT).eq("id", id);
    expect(toNone.error).toBeNull();
    expect(toNone.count).toBe(1);
    // El grupo de una opción no se cambia (no hay privilegio de columna): se desactiva y se crea otra.
    const regroup = await a.client.from("modifiers").update({ group_id: ta.complementos }).eq("id", id);
    expect(regroup.error?.code).toBe(DENIED);
  });

  it("una sección debe ser de un grupo del mismo negocio", async () => {
    const cross = await adminClient().from("modifier_sections").insert({ org_id: a.orgId, group_id: tb.guisado, name: "Ajena" });
    expect(cross.error?.code).toBe(FK);
    const viaOwner = await a.client.from("modifier_sections").insert({ org_id: a.orgId, group_id: tb.guisado, name: "Ajena" });
    expect(viaOwner.error?.code).toBe(FK);
  });
});

describe("ligadura de grupos a productos", () => {
  it("no se puede ligar un grupo de otro negocio a un producto (ni un producto de otro negocio)", async () => {
    const admin = adminClient();
    const cases: [string, Row][] = [
      ["grupo de B en producto de A", { org_id: a.orgId, product_id: ta.prod, group_id: tb.complementos }],
      ["producto de B con grupo de A", { org_id: a.orgId, product_id: tb.prod, group_id: ta.complementos }],
      ["todo de B declarado en A", { org_id: a.orgId, product_id: tb.prod, group_id: tb.complementos }],
      ["grupo de A en producto de A declarado en B", { org_id: b.orgId, product_id: ta.prod, group_id: ta.complementos }],
    ];
    for (const [what, row] of cases) {
      const viaAdmin = await admin.from("product_modifier_groups").insert(row);
      expect(viaAdmin.error?.code, `${what} (clave de servicio)`).toBe(FK);
    }
    // Con la sesión del dueño de A, que sí puede escribir en su negocio: solo falla la integridad.
    const viaOwner = await a.client
      .from("product_modifier_groups")
      .insert({ org_id: a.orgId, product_id: ta.prod, group_id: tb.complementos });
    expect(viaOwner.error?.code).toBe(FK);
    // Control: con referencias propias sí entra.
    const ok = await a.client
      .from("product_modifier_groups")
      .insert({ org_id: a.orgId, product_id: ta.prod, group_id: ta.complementos, sort_order: 3 });
    expect(ok.error).toBeNull();
  });

  it("un grupo no se liga dos veces al mismo producto", async () => {
    const dup = await adminClient()
      .from("product_modifier_groups")
      .insert({ org_id: a.orgId, product_id: ta.prod, group_id: ta.guisado });
    expect(dup.error?.code).toBe(UNIQUE);
  });

  it("ligar y desligar no cambian el producto ni el grupo: solo se edita el orden", async () => {
    for (const change of [{ product_id: randomUUID() }, { group_id: randomUUID() }, { org_id: b.orgId }]) {
      const res = await a.client
        .from("product_modifier_groups")
        .update(change)
        .eq("product_id", ta.prod)
        .eq("group_id", ta.guisado);
      expect(res.error?.code, JSON.stringify(Object.keys(change))).toBe(DENIED);
    }
    const reorder = await a.client
      .from("product_modifier_groups")
      .update({ sort_order: 9 }, COUNT)
      .eq("product_id", ta.prod)
      .eq("group_id", ta.guisado);
    expect(reorder.error).toBeNull();
    expect(reorder.count).toBe(1);
  });
});

describe("precios por sección", () => {
  it("section_prices rechaza precios negativos y secciones sin grupo ligado al producto", async () => {
    const admin = adminClient();
    // Árbol propio: el producto tiene ligados "guisado" y "extra"; "naranja" no tiene precio todavía.
    const t = await tree(a.orgId);
    const base = { org_id: a.orgId, product_id: t.prod, group_id: t.guisado, section_id: t.naranja };
    const neg = await admin.from("section_prices").insert({ ...base, price_cents: -1 });
    expect(neg.error?.code).toBe(CHECK);

    // Primera integridad (producto + grupo ligado): otro producto al que NO se ha ligado
    // el grupo "guisado". La sección sí es de ese grupo, así que la segunda integridad
    // se cumpliría: solo falta la ligadura.
    const other = await product(a.orgId, "Pambazo");
    const unlinked = await admin.from("section_prices").insert({ ...base, product_id: other, price_cents: 5000 });
    expect(unlinked.error?.code).toBe(FK);
    // Con la sesión del dueño: igual.
    const viaOwner = await a.client.from("section_prices").insert({ ...base, product_id: other, price_cents: 5000 });
    expect(viaOwner.error?.code).toBe(FK);
    // Un grupo con su propia sección, que existe pero no está ligado al producto.
    const lonely = await group(a.orgId, "Sin ligar");
    const lonelySection = await section(a.orgId, lonely, "Única");
    const notLinkedGroup = await admin.from("section_prices").insert({
      org_id: a.orgId, product_id: t.prod, group_id: lonely, section_id: lonelySection, price_cents: 1000,
    });
    expect(notLinkedGroup.error?.code).toBe(FK);

    // Segunda integridad (la sección es del grupo): con el grupo SÍ ligado al producto.
    await insertRow("product_modifier_groups", { org_id: a.orgId, product_id: other, group_id: t.guisado });
    // Sección del grupo "extra" declarada con el grupo "guisado", que el producto sí tiene.
    const wrongGroup = await admin
      .from("section_prices")
      .insert({ ...base, product_id: other, section_id: t.extraVerde, price_cents: 1000 });
    expect(wrongGroup.error?.code).toBe(FK);
    // Y al revés: sección del grupo "guisado" declarada con el grupo "extra" (también ligado).
    const mislabeled = await admin
      .from("section_prices")
      .insert({ ...base, group_id: t.extra, price_cents: 1000 });
    expect(mislabeled.error?.code).toBe(FK);

    // Control: la fila correcta (grupo ligado y sección de ese grupo), incluso con precio 0.
    const ok = await a.client.from("section_prices").insert({ ...base, price_cents: 0 });
    expect(ok.error).toBeNull();
    const okOther = await admin.from("section_prices").insert({ ...base, product_id: other, price_cents: 5500 });
    expect(okOther.error).toBeNull();
  });

  it("no cruza negocios: ni producto, ni grupo, ni sección de otro negocio", async () => {
    const admin = adminClient();
    const own = { org_id: a.orgId, product_id: ta.prod, group_id: ta.extra, section_id: ta.extraVerde };
    // Producto de B: no existe en A.
    const crossProduct = await admin.from("section_prices").insert({ ...own, product_id: tb.prod, price_cents: 1 });
    expect(crossProduct.error?.code).toBe(FK);
    // Todo de B pero declarado como de A.
    const crossAll = await admin.from("section_prices").insert({
      org_id: a.orgId, product_id: tb.prod, group_id: tb.guisado, section_id: tb.naranja, price_cents: 1,
    });
    expect(crossAll.error?.code).toBe(FK);
    // Producto y grupo de A con una sección de B.
    const crossSection = await admin.from("section_prices").insert({
      org_id: a.orgId, product_id: ta.prod, group_id: ta.guisado, section_id: tb.naranja, price_cents: 1,
    });
    expect(crossSection.error?.code).toBe(FK);
    // Y desde la sesión del dueño de A.
    const viaOwner = await a.client.from("section_prices").insert({
      org_id: a.orgId, product_id: ta.prod, group_id: ta.guisado, section_id: tb.naranja, price_cents: 1,
    });
    expect(viaOwner.error?.code).toBe(FK);
  });

  it("un producto tiene un solo precio por sección (llave primaria producto + sección)", async () => {
    const dup = await adminClient().from("section_prices").insert({
      org_id: a.orgId, product_id: ta.prod, group_id: ta.guisado, section_id: ta.verde, price_cents: 1,
    });
    expect(dup.error?.code).toBe(UNIQUE);
    // Y se reprecia editando, sin tocar las llaves.
    const reprice = await a.client
      .from("section_prices")
      .update({ price_cents: 4100 }, COUNT)
      .eq("product_id", ta.prod)
      .eq("section_id", ta.verde);
    expect(reprice.error).toBeNull();
    expect(reprice.count).toBe(1);
    for (const change of [{ section_id: ta.roja }, { group_id: ta.extra }, { product_id: randomUUID() }, { org_id: b.orgId }]) {
      const res = await a.client
        .from("section_prices")
        .update(change)
        .eq("product_id", ta.prod)
        .eq("section_id", ta.verde);
      expect(res.error?.code, JSON.stringify(Object.keys(change))).toBe(DENIED);
    }
    const neg = await a.client
      .from("section_prices")
      .update({ price_cents: -5 })
      .eq("product_id", ta.prod)
      .eq("section_id", ta.verde);
    expect(neg.error?.code).toBe(CHECK);
  });
});

describe("borrados: qué se arrastra y qué se protege", () => {
  it("desligar un grupo de un producto borra los precios por sección de ese producto y grupo, y solo esos", async () => {
    const t = await tree(a.orgId);
    // Otro producto con el mismo grupo y sus propios precios.
    const other = await product(a.orgId, "Pambazo");
    await insertRow("product_modifier_groups", { org_id: a.orgId, product_id: other, group_id: t.guisado });
    await insertRow("section_prices", { org_id: a.orgId, product_id: other, group_id: t.guisado, section_id: t.verde, price_cents: 5000 });

    const prices = async (product_id: string) =>
      (
        await db.query<{ section_id: string }>(
          "select section_id from public.section_prices where product_id = $1 order by section_id",
          [product_id],
        )
      ).rows.map((r) => r.section_id).sort();
    expect(await prices(t.prod)).toEqual([t.verde, t.roja, t.extraVerde].sort());

    const unlink = await a.client
      .from("product_modifier_groups")
      .delete(COUNT)
      .eq("product_id", t.prod)
      .eq("group_id", t.guisado);
    expect(unlink.error).toBeNull();
    expect(unlink.count).toBe(1);

    // Se fueron los precios de guisado en ese producto...
    expect(await prices(t.prod)).toEqual([t.extraVerde]);
    // ...pero no los del otro producto ni los del otro grupo.
    expect(await prices(other)).toEqual([t.verde]);
    // El grupo, sus secciones y sus opciones siguen donde estaban.
    const { rows } = await db.query("select 1 from public.modifier_sections where group_id = $1", [t.guisado]);
    expect(rows.length).toBeGreaterThan(0);
  });

  it("un grupo, una sección o una opción en uso no desaparece; vacíos sí se pueden borrar", async () => {
    const t = await tree(a.orgId);
    // Grupo con secciones, opciones y ligado a un producto.
    const delGroup = await a.client.from("modifier_groups").delete().eq("id", t.guisado);
    expect(delGroup.error?.code).toBe(FK);
    // Grupo ligado a un producto pero sin secciones ni opciones.
    await insertRow("product_modifier_groups", { org_id: a.orgId, product_id: t.prod, group_id: t.suelto });
    const delLinked = await a.client.from("modifier_groups").delete().eq("id", t.suelto);
    expect(delLinked.error?.code).toBe(FK);
    // Sección con precios y con opciones.
    const delSection = await a.client.from("modifier_sections").delete().eq("id", t.verde);
    expect(delSection.error?.code).toBe(FK);
    // Sección solo con precio (sin opciones): también protegida mientras tenga precio.
    const delPriced = await a.client.from("modifier_sections").delete().eq("id", t.roja);
    expect(delPriced.error?.code).toBe(FK);
    const dropPrice = await a.client.from("section_prices").delete(COUNT).eq("product_id", t.prod).eq("section_id", t.roja);
    expect(dropPrice.count).toBe(1);
    const delFree = await a.client.from("modifier_sections").delete(COUNT).eq("id", t.roja);
    expect(delFree.error).toBeNull();
    expect(delFree.count).toBe(1);
    // Sección sin nada: se borra.
    const delLoose = await a.client.from("modifier_sections").delete(COUNT).eq("id", t.sueltaSec);
    expect(delLoose.error).toBeNull();
    expect(delLoose.count).toBe(1);
    // Una vez desligado, el grupo vacío se borra.
    const unlink = await a.client.from("product_modifier_groups").delete(COUNT).eq("product_id", t.prod).eq("group_id", t.suelto);
    expect(unlink.count).toBe(1);
    const delEmpty = await a.client.from("modifier_groups").delete(COUNT).eq("id", t.suelto);
    expect(delEmpty.error).toBeNull();
    expect(delEmpty.count).toBe(1);
  });

  it("las opciones no se borran desde el cliente (se desactivan), ni el dueño ni el gerente", async () => {
    const t = await tree(a.orgId);
    for (const user of [a, manager]) {
      const del = await user.client.from("modifiers").delete().eq("id", t.crema);
      expect(del.error?.code).toBe(DENIED);
    }
    const off = await a.client.from("modifiers").update({ active: false }, COUNT).eq("id", t.crema);
    expect(off.error).toBeNull();
    expect(off.count).toBe(1);
    const { rows } = await db.query("select active from public.modifiers where id = $1", [t.crema]);
    expect(rows).toEqual([{ active: false }]);
  });

  it("borrar un producto (solo el servidor puede) arrastra sus ligaduras y precios, no los grupos", async () => {
    const t = await tree(a.orgId);
    const del = await adminClient().from("products").delete().eq("id", t.prod);
    expect(del.error).toBeNull();
    const links = await db.query("select 1 from public.product_modifier_groups where product_id = $1", [t.prod]);
    const prices = await db.query("select 1 from public.section_prices where product_id = $1", [t.prod]);
    expect(links.rows).toHaveLength(0);
    expect(prices.rows).toHaveLength(0);
    const groups = await db.query("select 1 from public.modifier_groups where id = any($1)", [[t.guisado, t.extra]]);
    expect(groups.rows).toHaveLength(2);
  });

  it("al borrar el negocio se borra en cascada todo, aunque las tablas se referencien entre sí", async () => {
    const tmp = await createOrgWithOwner(`Efímero ${randomUUID()}`);
    userIds.push(tmp.userId);
    await tree(tmp.orgId);
    for (const table of ["modifier_groups", "modifier_sections", "modifiers", "product_modifier_groups", "section_prices"]) {
      const { rows } = await db.query(`select 1 from public.${table} where org_id = $1`, [tmp.orgId]);
      expect(rows.length, `${table} antes de borrar`).toBeGreaterThan(0);
    }
    const del = await adminClient().from("orgs").delete().eq("id", tmp.orgId);
    expect(del.error, del.error?.message).toBeNull();
    for (const table of ["products", "modifier_groups", "modifier_sections", "modifiers", "product_modifier_groups", "section_prices"]) {
      const { rows } = await db.query(`select 1 from public.${table} where org_id = $1`, [tmp.orgId]);
      expect(rows, table).toHaveLength(0);
    }
  });
});

describe("validaciones de texto e importes", () => {
  it("nombre vacío, con espacios sobrantes o de más de 120 caracteres se rechaza en grupos, secciones y opciones", async () => {
    const admin = adminClient();
    for (const name of ["", "   ", " con espacios ", "x".repeat(121)]) {
      const g = await admin.from("modifier_groups").insert({ org_id: a.orgId, name });
      expect(g.error?.code, `grupo "${name.slice(0, 10)}"`).toBe(CHECK);
      const s = await admin.from("modifier_sections").insert({ org_id: a.orgId, group_id: ta.guisado, name });
      expect(s.error?.code, `sección "${name.slice(0, 10)}"`).toBe(CHECK);
      const m = await admin.from("modifiers").insert({ org_id: a.orgId, group_id: ta.guisado, name });
      expect(m.error?.code, `opción "${name.slice(0, 10)}"`).toBe(CHECK);
    }
    const name = "x".repeat(120);
    expect((await admin.from("modifier_groups").insert({ org_id: a.orgId, name })).error).toBeNull();
    expect((await admin.from("modifier_sections").insert({ org_id: a.orgId, group_id: ta.guisado, name })).error).toBeNull();
    expect((await admin.from("modifiers").insert({ org_id: a.orgId, group_id: ta.guisado, name })).error).toBeNull();
  });

  it("el precio de una opción no puede ser negativo", async () => {
    const neg = await adminClient()
      .from("modifiers")
      .insert({ org_id: a.orgId, group_id: ta.complementos, name: "Negativa", price_cents: -1 });
    expect(neg.error?.code).toBe(CHECK);
    const upd = await a.client.from("modifiers").update({ price_cents: -1 }).eq("id", ta.crema);
    expect(upd.error?.code).toBe(CHECK);
    const zero = await adminClient()
      .from("modifiers")
      .insert({ org_id: a.orgId, group_id: ta.complementos, name: "Gratis", price_cents: 0 });
    expect(zero.error).toBeNull();
  });
});

/**
 * Operaciones de escritura sobre cada una de las cinco tablas, armadas para que
 * TUVIERAN éxito si el usuario tuviera permiso (filas válidas, sin dependencias
 * que las frenen): una negativa solo puede deberse al RLS o al privilegio.
 */
interface WriteSpec {
  table: string;
  insert: Row;
  /** Cómo encontrar la fila insertada. */
  find: Row;
  /** Fila existente que se modifica, y el cambio. */
  key: Row;
  update: Row;
  /** Fila existente que se intenta borrar. */
  del: Row;
  /** Si authenticated tiene el privilegio DELETE sobre la tabla. */
  canDelete: boolean;
}

function writeSpecs(t: Tree): WriteSpec[] {
  const tag = randomUUID().slice(0, 6);
  return [
    {
      table: "modifier_groups",
      insert: { org_id: t.orgId, name: `Nuevo ${tag}`, min_select: 0, max_select: 2 },
      find: { name: `Nuevo ${tag}` },
      key: { id: t.guisado },
      update: { name: `Renombrado ${tag}` },
      del: { id: t.suelto },
      canDelete: true,
    },
    {
      table: "modifier_sections",
      insert: { org_id: t.orgId, group_id: t.guisado, name: `Nueva ${tag}`, sort_order: 9 },
      find: { name: `Nueva ${tag}` },
      key: { id: t.roja },
      update: { name: `Renombrada ${tag}` },
      del: { id: t.sueltaSec },
      canDelete: true,
    },
    {
      table: "modifiers",
      insert: { org_id: t.orgId, group_id: t.complementos, name: `Lechuga ${tag}`, price_cents: 800 },
      find: { name: `Lechuga ${tag}` },
      key: { id: t.crema },
      update: { price_cents: 900 },
      del: { id: t.crema },
      canDelete: false, // sin privilegio de DELETE: se desactivan
    },
    {
      table: "product_modifier_groups",
      insert: { org_id: t.orgId, product_id: t.prod, group_id: t.complementos, sort_order: 3 },
      find: { product_id: t.prod, group_id: t.complementos },
      key: { product_id: t.prod, group_id: t.guisado },
      update: { sort_order: 7 },
      del: { product_id: t.prod, group_id: t.extra }, // arrastra el precio de extraVerde
      canDelete: true,
    },
    {
      table: "section_prices",
      insert: { org_id: t.orgId, product_id: t.prod, group_id: t.guisado, section_id: t.naranja, price_cents: 4500 },
      find: { product_id: t.prod, section_id: t.naranja },
      key: { product_id: t.prod, section_id: t.verde },
      update: { price_cents: 4200 },
      del: { product_id: t.prod, section_id: t.roja },
      canDelete: true,
    },
  ];
}

const rowsWhere = async (table: string, where: Row) => {
  const cols = Object.keys(where);
  const { rows } = await db.query(
    `select * from public.${table} where ${cols.map((c, i) => `${c} = $${i + 1}`).join(" and ")} order by 1`,
    cols.map((c) => where[c]),
  );
  return rows;
};

describe("permisos: lectura para miembros, escritura solo con catalog.manage", () => {
  it("un cajero no puede escribir en ninguna de estas tablas y un miembro las lee", async () => {
    const t = await tree(a.orgId);
    // Lectura: todo miembro activo lee las cinco tablas de su negocio y de ningún otro.
    for (const user of [a, manager, cashier, waiter]) {
      for (const { table } of writeSpecs(t)) {
        const res = await user.client.from(table).select("org_id");
        expect(res.error, `${table}: ${res.error?.message}`).toBeNull();
        expect(res.data!.length, `${table} sin filas visibles`).toBeGreaterThan(0);
        expect(new Set(res.data!.map((r) => r.org_id)), table).toEqual(new Set([a.orgId]));
      }
    }
    // Escritura: ni el cajero ni el mesero pueden insertar, modificar ni borrar.
    for (const user of [cashier, waiter]) {
      for (const s of writeSpecs(t)) {
        const keyBefore = await rowsWhere(s.table, s.key);
        const delBefore = await rowsWhere(s.table, s.del);
        expect(keyBefore.length, `${s.table}: fila a modificar`).toBe(1);
        expect(delBefore.length, `${s.table}: fila a borrar`).toBe(1);

        const ins = await user.client.from(s.table).insert(s.insert);
        expect(ins.error?.code, `insert ${s.table}`).toBe(DENIED);
        expect(await rowsWhere(s.table, s.find), `insert ${s.table}: no debe quedar fila`).toEqual([]);

        const upd = await user.client.from(s.table).update(s.update, COUNT).match(s.key);
        expect(upd.error, `update ${s.table}: ${upd.error?.message}`).toBeNull();
        expect(upd.count, `update ${s.table}`).toBe(0);
        expect(await rowsWhere(s.table, s.key), `update ${s.table}`).toEqual(keyBefore);

        const del = await user.client.from(s.table).delete(COUNT).match(s.del);
        if (s.canDelete) {
          expect(del.error, `delete ${s.table}: ${del.error?.message}`).toBeNull();
          expect(del.count, `delete ${s.table}`).toBe(0);
        } else {
          expect(del.error?.code, `delete ${s.table}`).toBe(DENIED);
        }
        expect(await rowsWhere(s.table, s.del), `delete ${s.table}`).toEqual(delBefore);
      }
    }
  });

  it.each([
    ["dueño", () => a],
    ["gerente", () => manager],
  ])("el %s sí escribe en las cinco tablas (control positivo)", async (_label, who) => {
    const t = await tree(a.orgId);
    const user = who();
    for (const s of writeSpecs(t)) {
      const ins = await user.client.from(s.table).insert(s.insert);
      expect(ins.error, `insert ${s.table}: ${ins.error?.message}`).toBeNull();
      expect((await rowsWhere(s.table, s.find)).length, `insert ${s.table}`).toBe(1);

      const upd = await user.client.from(s.table).update(s.update, COUNT).match(s.key);
      expect(upd.error, `update ${s.table}: ${upd.error?.message}`).toBeNull();
      expect(upd.count, `update ${s.table}`).toBe(1);
      const after = (await rowsWhere(s.table, s.key))[0];
      for (const [col, value] of Object.entries(s.update)) expect(after[col], `${s.table}.${col}`).toBe(value);

      const del = await user.client.from(s.table).delete(COUNT).match(s.del);
      if (s.canDelete) {
        expect(del.error, `delete ${s.table}: ${del.error?.message}`).toBeNull();
        expect(del.count, `delete ${s.table}`).toBe(1);
        expect(await rowsWhere(s.table, s.del), `delete ${s.table}`).toEqual([]);
      } else {
        expect(del.error?.code, `delete ${s.table}`).toBe(DENIED);
        expect((await rowsWhere(s.table, s.del)).length, `delete ${s.table}`).toBe(1);
      }
    }
  });

  it("el permiso se lee de role_permissions: sin catalog.manage el gerente deja de escribir", async () => {
    const strip = () =>
      db.query("delete from public.role_permissions where org_id = $1 and role = 'manager' and permission_key = 'catalog.manage'", [a.orgId]);
    await strip();
    try {
      const t = await tree(a.orgId);
      for (const s of writeSpecs(t)) {
        const ins = await manager.client.from(s.table).insert(s.insert);
        expect(ins.error?.code, `insert ${s.table}`).toBe(DENIED);
        const upd = await manager.client.from(s.table).update(s.update, COUNT).match(s.key);
        expect(upd.count, `update ${s.table}`).toBe(0);
      }
      // Lectura intacta.
      const read = await manager.client.from("modifier_groups").select("id").eq("id", t.guisado);
      expect(read.data).toEqual([{ id: t.guisado }]);
    } finally {
      await db.query(
        "insert into public.role_permissions (org_id, role, permission_key) values ($1, 'manager', 'catalog.manage') on conflict do nothing",
        [a.orgId],
      );
    }
  });

  it("el dueño de A no ve ni escribe nada de B en estas tablas", async () => {
    for (const { table } of writeSpecs(tb)) {
      const read = await a.client.from(table).select("org_id").eq("org_id", b.orgId);
      expect(read.data, table).toEqual([]);
    }
    const ins = await a.client.from("modifier_groups").insert({ org_id: b.orgId, name: "Infiltrado" });
    expect(ins.error?.code).toBe(DENIED);
    const move = await a.client.from("modifier_groups").update({ org_id: b.orgId }).eq("id", ta.complementos);
    expect(move.error?.code).toBe(DENIED);
  });
});

describe("privilegios de columna y de tabla de authenticated", () => {
  const TABLES = ["modifier_groups", "modifier_sections", "modifiers", "product_modifier_groups", "section_prices"];

  /**
   * Lo concedido, tabla por tabla. Las llaves (grupo, producto, sección) y `org_id`
   * se fijan al insertar y no se cambian después; `id` lo genera la base. Las
   * opciones no tienen DELETE: se desactivan con `active`.
   */
  const EXPECTED: Record<string, { insert: string[]; update: string[]; del: boolean }> = {
    modifier_groups: {
      insert: ["active", "max_select", "min_select", "name", "org_id", "sort_order"],
      update: ["active", "max_select", "min_select", "name", "sort_order"],
      del: true,
    },
    modifier_sections: {
      insert: ["group_id", "name", "org_id", "sort_order"],
      update: ["name", "sort_order"],
      del: true,
    },
    modifiers: {
      insert: ["active", "group_id", "name", "org_id", "price_cents", "section_id", "sort_order"],
      update: ["active", "name", "price_cents", "section_id", "sort_order"],
      del: false,
    },
    product_modifier_groups: {
      insert: ["group_id", "org_id", "product_id", "sort_order"],
      update: ["sort_order"],
      del: true,
    },
    section_prices: {
      insert: ["group_id", "org_id", "price_cents", "product_id", "section_id"],
      update: ["price_cents"],
      del: true,
    },
  };

  it("authenticated tiene exactamente estas columnas escribibles y estos DELETE", async () => {
    const { rows } = await db.query<{ t: string; col: string; sel: boolean; ins: boolean; upd: boolean }>(
      `select c.relname as t, a.attname as col,
              has_column_privilege('authenticated', c.oid, a.attnum, 'select') as sel,
              has_column_privilege('authenticated', c.oid, a.attnum, 'insert') as ins,
              has_column_privilege('authenticated', c.oid, a.attnum, 'update') as upd
         from pg_class c
         join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        where c.relnamespace = 'public'::regnamespace and c.relname = any($1)
        order by 1, 2`,
      [TABLES],
    );
    for (const table of TABLES) {
      const cols = rows.filter((r) => r.t === table);
      expect(cols.length, table).toBeGreaterThan(0);
      expect(cols.filter((c) => !c.sel).map((c) => c.col), `${table}: columnas sin lectura`).toEqual([]);
      expect(cols.filter((c) => c.ins).map((c) => c.col).sort(), `${table}: insert`).toEqual(EXPECTED[table].insert);
      expect(cols.filter((c) => c.upd).map((c) => c.col).sort(), `${table}: update`).toEqual(EXPECTED[table].update);
      const { rows: del } = await db.query<{ ok: boolean; table_insert: boolean; table_update: boolean }>(
        `select has_table_privilege('authenticated', $1, 'delete') as ok,
                has_table_privilege('authenticated', $1, 'insert') as table_insert,
                has_table_privilege('authenticated', $1, 'update') as table_update`,
        [`public.${table}`],
      );
      expect(del[0].ok, `${table}: delete`).toBe(EXPECTED[table].del);
      // Nada a nivel de tabla: todo escritura es por columnas concedidas.
      expect([del[0].table_insert, del[0].table_update], `${table}: privilegio de tabla`).toEqual([false, false]);
    }
  });

  it("la clave de servicio conserva todo y anon no tiene nada", async () => {
    for (const table of TABLES) {
      const { rows } = await db.query<{ service: boolean; anon: boolean }>(
        `select has_table_privilege('service_role', $1, 'select, insert, update, delete') as service,
                (has_table_privilege('anon', $1, 'select, insert, update, delete, truncate, references, trigger')
                  or has_any_column_privilege('anon', $1, 'select, insert, update, references')) as anon`,
        [`public.${table}`],
      );
      expect(rows[0], table).toEqual({ service: true, anon: false });
    }
  });
});
