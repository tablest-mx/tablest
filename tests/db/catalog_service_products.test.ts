import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";

/** Servicio y acciones de productos y precios por sección contra Supabase local. */

const sess = vi.hoisted(() => ({ session: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({
  createServerClient: async () => sess.session,
}));
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { priceLine } from "@/lib/catalog/pricing";
import { createCategory, listTaxes, type CatalogCtx } from "@/lib/catalog/service-core";
import { createGroup, createModifier, createSection } from "@/lib/catalog/service-options";
import {
  copySectionPrices,
  createProduct,
  getProduct,
  listProducts,
  setProductActive,
  setProductGroups,
  setProductImagePath,
  setSectionPrices,
  updateProduct,
} from "@/lib/catalog/service-products";
import {
  createProductAction,
  setProductActiveAction,
  setSectionPricesAction,
  updateProductAction,
} from "@/app/catalog/actions";

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: TestUser;
const orgIds: string[] = [];
const userIds: string[] = [];

const ctxOf = (o: OrgWithOwner): CatalogCtx => ({ db: o.client, orgId: o.orgId });

function data<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(`esperaba ok, llegó ${r.error}`);
  return r.data;
}

beforeAll(async () => {
  a = await createOrgWithOwner("Productos A");
  b = await createOrgWithOwner("Productos B");
  cashier = await createUser("cashier");
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId, cashier.userId);
  const { error } = await adminClient()
    .from("memberships")
    .insert({ org_id: a.orgId, user_id: cashier.userId, role: "cashier", display_name: "Caja" });
  if (error) throw new Error(error.message);
});

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

beforeEach(() => {
  sess.session = a.client;
});

/** Mary Kekas: categoría, impuesto y grupo Guisado con tres secciones. */
async function menu(org: OrgWithOwner) {
  const ctx = ctxOf(org);
  const category = data(await createCategory(ctx, { name: "Antojitos" }));
  const tax = data(await listTaxes(ctx))[0];
  const group = data(await createGroup(ctx, { name: "Guisado", minSelect: 1, maxSelect: 1 }));
  const verde = data(await createSection(ctx, { groupId: group.id, name: "Verde" }));
  const roja = data(await createSection(ctx, { groupId: group.id, name: "Roja" }));
  const negra = data(await createSection(ctx, { groupId: group.id, name: "Negra" }));
  await createModifier(ctx, { groupId: group.id, sectionId: verde.id, name: "Tinga", priceCents: 0 });
  const mk = async (name: string, extra: Record<string, unknown> = {}) =>
    data(await createProduct(ctx, { categoryId: category.id, taxId: tax.id, name, ...extra }));
  return { ctx, category, tax, group, verde, roja, negra, mk };
}

async function prices(productId: string) {
  const { data: rows } = await adminClient()
    .from("section_prices")
    .select("section_id, price_cents")
    .eq("product_id", productId);
  return (rows ?? []) as { section_id: string; price_cents: number }[];
}

async function activeOf(id: string) {
  const { data: row } = await adminClient().from("products").select("active").eq("id", id).single();
  return (row as { active: boolean }).active;
}

describe("productos", () => {
  it("image_path solo lo escribe el flujo de imagen: las acciones ignoran imagePath", async () => {
    const m = await menu(a);
    const forged = `${a.orgId}/${crypto.randomUUID()}.webp`;
    const made = data(
      await createProductAction({
        categoryId: m.category.id,
        taxId: m.tax.id,
        name: "Foto falsa",
        imagePath: forged,
      }),
    ) as { id: string; image_path: string | null };
    expect(made.image_path).toBeNull();
    const upd = data(
      await updateProductAction(made.id, { name: "Foto falsa 2", imagePath: forged }),
    ) as { name: string; image_path: string | null };
    expect(upd).toMatchObject({ name: "Foto falsa 2", image_path: null });
    // El servicio tampoco lo acepta.
    expect(await updateProduct(m.ctx, made.id, { imagePath: forged } as never)).toEqual({
      ok: false,
      error: "invalid",
    });
    const imageOf = async () =>
      (await adminClient().from("products").select("image_path").eq("id", made.id).single()).data;
    expect(await imageOf()).toEqual({ image_path: null });
    // El único escritor sigue funcionando.
    data(await setProductImagePath(m.ctx, made.id, forged));
    expect(await imageOf()).toEqual({ image_path: forged });
  });

  it("crea, edita (lista blanca, '' a null, centavos enteros) y lista", async () => {
    const m = await menu(a);
    const p = await m.mk("  Quesadilla  ", {
      description: "  ",
      satProductKey: "",
      satUnitKey: "H87",
      basePriceCents: 0,
    });
    expect(p).toMatchObject({
      name: "Quesadilla",
      description: null,
      sat_product_key: null,
      sat_unit_key: "H87",
      base_price_cents: 0,
      image_path: null,
      active: true,
    });
    const u = data(
      await updateProduct(m.ctx, p.id, { name: "Quesadilla grande", basePriceCents: 3500, satUnitKey: "" }),
    );
    expect(u).toMatchObject({ name: "Quesadilla grande", base_price_cents: 3500, sat_unit_key: null });
    expect(data(await listProducts(m.ctx)).map((x) => x.id)).toContain(p.id);

    for (const bad of [{ basePriceCents: 12.5 }, { basePriceCents: -1 }, { name: " " }, { taxId: "x" }]) {
      expect(await updateProduct(m.ctx, p.id, bad)).toEqual({ ok: false, error: "invalid" });
    }
    expect(await updateProduct(m.ctx, p.id, {})).toEqual({ ok: false, error: "invalid" });
    expect(await updateProduct(m.ctx, crypto.randomUUID(), { name: "x" })).toEqual({
      ok: false,
      error: "not_found",
    });
    // Una categoría de otro negocio la rechaza la clave foránea compuesta.
    const other = await menu(b);
    expect(
      await createProduct(m.ctx, { categoryId: other.category.id, taxId: m.tax.id, name: "Cruce" }),
    ).toEqual({ ok: false, error: "invalid" });
  });

  it("activar con una sección sin precio devuelve invalid y la lista; con todos los precios se activa", async () => {
    const m = await menu(a);
    const p = await m.mk("Pambazo");
    data(await setProductGroups(m.ctx, p.id, [m.group.id]));
    data(await setProductActive(m.ctx, p.id, false));
    data(
      await setSectionPrices(m.ctx, p.id, [
        { groupId: m.group.id, sectionId: m.verde.id, priceCents: 5000 },
        { groupId: m.group.id, sectionId: m.roja.id, priceCents: 5000 },
      ]),
    );
    expect(await setProductActive(m.ctx, p.id, true)).toEqual({
      ok: false,
      error: "invalid",
      missing: [m.negra.id],
    });
    expect(await activeOf(p.id)).toBe(false);

    data(
      await setSectionPrices(m.ctx, p.id, [
        { groupId: m.group.id, sectionId: m.negra.id, priceCents: 7500 },
      ]),
    );
    expect(data(await setProductActive(m.ctx, p.id, true)).active).toBe(true);
    expect(data(await setProductActive(m.ctx, p.id, false)).active).toBe(false);
    // Un producto sin grupos se activa sin más.
    const plain = await m.mk("Agua");
    data(await setProductActive(m.ctx, plain.id, false));
    expect(data(await setProductActive(m.ctx, plain.id, true)).active).toBe(true);
  });

  it("setSectionPrices actualiza precios existentes y rechaza secciones de grupos no ligados", async () => {
    const m = await menu(a);
    const p = await m.mk("Taco");
    const other = data(await createGroup(m.ctx, { name: "Otro", minSelect: 0, maxSelect: 1 }));
    const otherSec = data(await createSection(m.ctx, { groupId: other.id, name: "X" }));
    data(await setProductGroups(m.ctx, p.id, [m.group.id]));

    const put = (priceCents: number) =>
      setSectionPrices(m.ctx, p.id, [{ groupId: m.group.id, sectionId: m.verde.id, priceCents }]);
    data(await put(4000));
    data(await put(4500));
    expect((await prices(p.id)).map((x) => x.price_cents)).toEqual([4500]);

    expect(
      await setSectionPrices(m.ctx, p.id, [{ groupId: other.id, sectionId: otherSec.id, priceCents: 1 }]),
    ).toEqual({ ok: false, error: "invalid" });
    expect(
      await setSectionPrices(m.ctx, p.id, [{ groupId: m.group.id, sectionId: otherSec.id, priceCents: 1 }]),
    ).toEqual({ ok: false, error: "invalid" });
    expect(await put(-1)).toEqual({ ok: false, error: "invalid" });
    expect(await put(10.5)).toEqual({ ok: false, error: "invalid" });
    expect(await put(Number.NaN)).toEqual({ ok: false, error: "invalid" });
    expect(
      await setSectionPrices(m.ctx, p.id, [
        { groupId: m.group.id, sectionId: m.verde.id, priceCents: 1 },
        { groupId: m.group.id, sectionId: m.verde.id, priceCents: 2 },
      ]),
    ).toEqual({ ok: false, error: "invalid" });
    expect((await prices(p.id)).map((x) => x.price_cents)).toEqual([4500]);
  });

  it("quitar un grupo del producto elimina los precios de sus secciones", async () => {
    const m = await menu(a);
    const p = await m.mk("Gordita");
    data(await setProductGroups(m.ctx, p.id, [m.group.id]));
    data(
      await setSectionPrices(m.ctx, p.id, [
        { groupId: m.group.id, sectionId: m.verde.id, priceCents: 4000 },
      ]),
    );
    expect(await prices(p.id)).toHaveLength(1);
    data(await setProductGroups(m.ctx, p.id, []));
    expect(await prices(p.id)).toHaveLength(0);
    expect(data(await getProduct(m.ctx, p.id)).groups).toEqual([]);
    data(await setProductGroups(m.ctx, p.id, [m.group.id]));
    expect(await prices(p.id)).toHaveLength(0);
    expect(await setProductGroups(m.ctx, p.id, [m.group.id, m.group.id])).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await setProductGroups(m.ctx, p.id, [crypto.randomUUID()])).toEqual({
      ok: false,
      error: "invalid",
    });
  });

  it("setProductGroups conserva el orden del arreglo", async () => {
    const m = await menu(a);
    const g2 = data(await createGroup(m.ctx, { name: "Extras", minSelect: 0, maxSelect: 2 }));
    const p = await m.mk("Torta");
    data(await setProductGroups(m.ctx, p.id, [m.group.id, g2.id]));
    expect(data(await getProduct(m.ctx, p.id)).groups.map((g) => g.name)).toEqual(["Guisado", "Extras"]);
    data(await setProductGroups(m.ctx, p.id, [g2.id, m.group.id]));
    expect(data(await getProduct(m.ctx, p.id)).groups.map((g) => g.name)).toEqual(["Extras", "Guisado"]);
  });

  it("copySectionPrices copia solo los grupos que ambos productos comparten", async () => {
    const m = await menu(a);
    const g2 = data(await createGroup(m.ctx, { name: "Tamaño", minSelect: 0, maxSelect: 1 }));
    const chico = data(await createSection(m.ctx, { groupId: g2.id, name: "Chico" }));
    const from = await m.mk("Origen");
    const to = await m.mk("Destino");
    data(await setProductGroups(m.ctx, from.id, [m.group.id, g2.id]));
    data(await setProductGroups(m.ctx, to.id, [m.group.id]));
    data(
      await setSectionPrices(m.ctx, from.id, [
        { groupId: m.group.id, sectionId: m.verde.id, priceCents: 4000 },
        { groupId: m.group.id, sectionId: m.negra.id, priceCents: 7500 },
        { groupId: g2.id, sectionId: chico.id, priceCents: 100 },
      ]),
    );
    data(
      await setSectionPrices(m.ctx, to.id, [
        { groupId: m.group.id, sectionId: m.verde.id, priceCents: 1 },
        { groupId: m.group.id, sectionId: m.roja.id, priceCents: 2 },
      ]),
    );
    expect(data(await copySectionPrices(m.ctx, from.id, to.id))).toBe(2);
    const got = Object.fromEntries((await prices(to.id)).map((x) => [x.section_id, x.price_cents]));
    // verde se sobrescribe, negra llega, roja del destino queda, el tamaño no se copia.
    expect(got).toEqual({ [m.verde.id]: 4000, [m.negra.id]: 7500, [m.roja.id]: 2 });
    expect(await copySectionPrices(m.ctx, from.id, from.id)).toEqual({ ok: false, error: "invalid" });
    expect(await copySectionPrices(m.ctx, from.id, crypto.randomUUID())).toEqual({
      ok: false,
      error: "not_found",
    });
    const lone = await m.mk("Sin grupos");
    expect(data(await copySectionPrices(m.ctx, from.id, lone.id))).toBe(0);
  });

  it("base 0 y guisado de $40 calcula 4000; pambazo negra 7500; bebida base 3500 (lectura real)", async () => {
    const m = await menu(a);
    const quesadilla = await m.mk("Quesadilla", { basePriceCents: 0 });
    const pambazo = await m.mk("Pambazo", { basePriceCents: 0 });
    const bebida = await m.mk("Bebida", { basePriceCents: 3500 });
    for (const p of [quesadilla, pambazo]) data(await setProductGroups(m.ctx, p.id, [m.group.id]));
    data(
      await setSectionPrices(m.ctx, quesadilla.id, [
        { groupId: m.group.id, sectionId: m.verde.id, priceCents: 4000 },
      ]),
    );
    data(
      await setSectionPrices(m.ctx, pambazo.id, [
        { groupId: m.group.id, sectionId: m.negra.id, priceCents: 7500 },
      ]),
    );

    const pricing = async (id: string) => {
      const d = data(await getProduct(m.ctx, id));
      return {
        baseCents: d.base_price_cents,
        sectionPrices: Object.fromEntries(d.section_prices.map((x) => [x.section_id, x.price_cents])),
      };
    };
    expect(priceLine(await pricing(quesadilla.id), [{ sectionId: m.verde.id, priceCents: 0 }])).toBe(4000);
    expect(priceLine(await pricing(pambazo.id), [{ sectionId: m.negra.id, priceCents: 0 }])).toBe(7500);
    expect(priceLine(await pricing(bebida.id), [])).toBe(3500);

    const d = data(await getProduct(m.ctx, quesadilla.id));
    expect(d.groups).toHaveLength(1);
    expect(d.groups[0].sections.map((s) => s.name)).toEqual(["Verde", "Roja", "Negra"]);
    expect(d.groups[0].modifiers.map((x) => x.name)).toEqual(["Tinga"]);
  });
});

describe("un producto activo nunca queda con precio indefinido", () => {
  it("ligar un grupo con secciones sin precio desactiva el producto activo y lo dice", async () => {
    const m = await menu(a);
    const p = await m.mk("Activo");
    expect(data(await setProductGroups(m.ctx, p.id, [m.group.id]))).toEqual({
      groupIds: [m.group.id],
      deactivated: true,
    });
    expect(await activeOf(p.id)).toBe(false);
  });

  it("ligar un grupo con todos sus precios (o sin secciones) lo deja activo", async () => {
    const m = await menu(a);
    const plain = data(await createGroup(m.ctx, { name: "Sin secciones", minSelect: 0, maxSelect: 1 }));
    const p = await m.mk("Activo2");
    expect(data(await setProductGroups(m.ctx, p.id, [plain.id])).deactivated).toBe(false);
    expect(await activeOf(p.id)).toBe(true);
    // Con el grupo de secciones ya priceado en otro producto no cuenta: el precio es por producto.
    data(await setProductGroups(m.ctx, p.id, [m.group.id]));
    data(
      await setSectionPrices(m.ctx, p.id, [
        { groupId: m.group.id, sectionId: m.verde.id, priceCents: 1 },
        { groupId: m.group.id, sectionId: m.roja.id, priceCents: 1 },
        { groupId: m.group.id, sectionId: m.negra.id, priceCents: 1 },
      ]),
    );
    data(await setProductActive(m.ctx, p.id, true));
    // Quitar un grupo no desactiva; reordenar tampoco.
    expect(data(await setProductGroups(m.ctx, p.id, [m.group.id, plain.id])).deactivated).toBe(false);
    expect(data(await setProductGroups(m.ctx, p.id, [m.group.id])).deactivated).toBe(false);
    expect(await activeOf(p.id)).toBe(true);
  });

  it("un producto inactivo no se toca al ligar un grupo incompleto", async () => {
    const m = await menu(a);
    const p = await m.mk("Inactivo");
    data(await setProductActive(m.ctx, p.id, false));
    expect(data(await setProductGroups(m.ctx, p.id, [m.group.id])).deactivated).toBe(false);
    expect(await activeOf(p.id)).toBe(false);
  });

  it("createSection en un grupo usado por productos activos los desactiva (y solo a esos)", async () => {
    const m = await menu(a);
    const other = data(await createGroup(m.ctx, { name: "Otro grupo", minSelect: 0, maxSelect: 1 }));
    const used = await m.mk("Usa el grupo");
    const inactive = await m.mk("Inactivo con grupo");
    const unrelated = await m.mk("Sin relación");
    const viaOther = await m.mk("Otro grupo prod");
    data(await setProductGroups(m.ctx, used.id, [m.group.id]));
    data(await setProductGroups(m.ctx, inactive.id, [m.group.id]));
    data(await setProductGroups(m.ctx, viaOther.id, [other.id]));
    // Los productos quedaron desactivados al ligar; se reactivan con precios completos.
    for (const prod of [used, inactive]) {
      data(
        await setSectionPrices(m.ctx, prod.id, [
          { groupId: m.group.id, sectionId: m.verde.id, priceCents: 1 },
          { groupId: m.group.id, sectionId: m.roja.id, priceCents: 1 },
          { groupId: m.group.id, sectionId: m.negra.id, priceCents: 1 },
        ]),
      );
    }
    data(await setProductActive(m.ctx, used.id, true));
    data(await setProductActive(m.ctx, viaOther.id, true));
    expect(await activeOf(used.id)).toBe(true);
    expect(await activeOf(inactive.id)).toBe(false);

    const s = data(await createSection(m.ctx, { groupId: m.group.id, name: "Nueva" }));
    expect(s).toMatchObject({ name: "Nueva", deactivatedProducts: 1 });
    expect(await activeOf(used.id)).toBe(false);
    expect(await activeOf(inactive.id)).toBe(false);
    expect(await activeOf(unrelated.id)).toBe(true);
    expect(await activeOf(viaOther.id)).toBe(true);
    // Sin productos activos que lo usen, no desactiva nada.
    expect(data(await createSection(m.ctx, { groupId: m.group.id, name: "Otra" })).deactivatedProducts).toBe(0);
  });
});

describe("permisos, aislamiento y entradas hostiles", () => {
  it("datos de otro negocio: grupo, sección y producto ajenos son invalid y no escriben", async () => {
    const m = await menu(a);
    const other = await menu(b);
    const p = await m.mk("Con ajenos");
    expect(await setProductGroups(m.ctx, p.id, [other.group.id])).toEqual({ ok: false, error: "invalid" });
    const { data: links } = await adminClient()
      .from("product_modifier_groups")
      .select("group_id")
      .eq("product_id", p.id);
    expect(links).toEqual([]);
    data(await setProductGroups(m.ctx, p.id, [m.group.id]));
    expect(
      await setSectionPrices(m.ctx, p.id, [
        { groupId: m.group.id, sectionId: other.verde.id, priceCents: 1 },
      ]),
    ).toEqual({ ok: false, error: "invalid" });
    expect(await prices(p.id)).toEqual([]);
  });

  it("un cajero no puede cambiar grupos, precios ni activo (nunca devuelve ok sin escribir)", async () => {
    const m = await menu(a);
    const p = await m.mk("Del dueño");
    data(await setProductGroups(m.ctx, p.id, [m.group.id]));
    data(
      await setSectionPrices(m.ctx, p.id, [
        { groupId: m.group.id, sectionId: m.verde.id, priceCents: 100 },
      ]),
    );
    const direct = { db: cashier.client, orgId: a.orgId };
    const g2 = data(await createGroup(m.ctx, { name: "Extra", minSelect: 0, maxSelect: 1 }));
    for (const r of [
      await setProductGroups(direct, p.id, [m.group.id, g2.id]), // alta
      await setProductGroups(direct, p.id, []), // baja
      await setProductGroups(direct, p.id, [m.group.id]), // reordenar sin cambios
      await setSectionPrices(direct, p.id, [{ groupId: m.group.id, sectionId: m.verde.id, priceCents: 1 }]),
      await setProductActive(direct, p.id, false),
    ]) {
      expect(r.ok).toBe(false);
      expect(["forbidden", "not_found"]).toContain((r as { error: string }).error);
    }
    expect((await prices(p.id)).map((x) => x.price_cents)).toEqual([100]);
    expect(await activeOf(p.id)).toBe(false); // lo dejó así el alta de grupo sin precios completos
    const { data: links } = await adminClient()
      .from("product_modifier_groups")
      .select("group_id")
      .eq("product_id", p.id);
    expect(links).toEqual([{ group_id: m.group.id }]);
  });

  it("un cajero no puede crear ni editar productos (acción y servicio)", async () => {
    const m = await menu(a);
    const p = await m.mk("Protegido");
    sess.session = cashier.client;
    const input = { categoryId: m.category.id, taxId: m.tax.id, name: "Intruso" };
    expect(await createProductAction(input)).toEqual({ ok: false, error: "forbidden" });
    expect(await updateProductAction(p.id, { name: "Hackeado" })).toEqual({
      ok: false,
      error: "forbidden",
    });
    const direct = { db: cashier.client, orgId: a.orgId };
    expect(await createProduct(direct, input)).toEqual({ ok: false, error: "forbidden" });
    // El RLS de update no deja ver la fila a escribir: cero filas -> not_found.
    expect(await updateProduct(direct, p.id, { name: "Hackeado" })).toEqual({
      ok: false,
      error: "not_found",
    });
    const { data: rows } = await adminClient().from("products").select("name").eq("id", p.id);
    expect(rows).toEqual([{ name: "Protegido" }]);
    const { data: intruder } = await adminClient()
      .from("products")
      .select("id")
      .eq("org_id", a.orgId)
      .eq("name", "Intruso");
    expect(intruder).toEqual([]);
  });

  it("los productos de A son invisibles e intocables para B", async () => {
    const m = await menu(a);
    const p = await m.mk("Solo de A");
    data(await setProductGroups(m.ctx, p.id, [m.group.id]));
    const ctxB = ctxOf(b);
    expect(data(await listProducts(ctxB)).map((x) => x.id)).not.toContain(p.id);
    expect(await getProduct(ctxB, p.id)).toEqual({ ok: false, error: "not_found" });
    expect(await updateProduct(ctxB, p.id, { name: "Robado" })).toEqual({ ok: false, error: "not_found" });
    expect(await setProductActive(ctxB, p.id, false)).toEqual({ ok: false, error: "not_found" });
    expect(await setProductGroups(ctxB, p.id, [])).toEqual({ ok: false, error: "not_found" });
    expect(
      await setSectionPrices(ctxB, p.id, [{ groupId: m.group.id, sectionId: m.verde.id, priceCents: 1 }]),
    ).toEqual({ ok: false, error: "not_found" });
    const other = await m.mk("Otro de A");
    expect(await copySectionPrices(ctxB, p.id, other.id)).toEqual({ ok: false, error: "not_found" });
  });

  it("las acciones validan UUID/tipos y no admiten asignación masiva", async () => {
    const m = await menu(a);
    const p = await m.mk("Masivo");
    expect(await updateProductAction("no-uuid", { name: "x" })).toEqual({ ok: false, error: "invalid" });
    expect(await createProductAction("nope")).toEqual({ ok: false, error: "invalid" });
    expect(await setProductActiveAction(p.id, "yes")).toEqual({ ok: false, error: "invalid" });
    expect(await setSectionPricesAction(p.id, "nope")).toEqual({ ok: false, error: "invalid" });
    expect(await setSectionPricesAction(p.id, [{ groupId: 1, sectionId: 2, priceCents: "3" }])).toEqual({
      ok: false,
      error: "invalid",
    });

    const r = await updateProductAction(p.id, {
      name: "Cambiado",
      org_id: b.orgId,
      id: crypto.randomUUID(),
      active: false,
      sort_order: 99,
    });
    expect(data(r)).toMatchObject({ id: p.id, name: "Cambiado", active: true, sort_order: p.sort_order });
    const { data: row } = await adminClient()
      .from("products")
      .select("org_id, active, sort_order")
      .eq("id", p.id)
      .single();
    expect(row).toEqual({ org_id: a.orgId, active: true, sort_order: p.sort_order });

    const made = await createProductAction({
      categoryId: m.category.id,
      taxId: m.tax.id,
      name: "Por acción",
      org_id: b.orgId,
      active: false,
    });
    const { data: made2 } = await adminClient()
      .from("products")
      .select("org_id, active")
      .eq("id", data(made).id)
      .single();
    expect(made2).toEqual({ org_id: a.orgId, active: true });
  });
});
