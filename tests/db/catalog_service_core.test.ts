import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";

/**
 * Servicio y acciones del catálogo (categorías, impuestos, grupos de opciones) contra
 * Supabase local con sesiones reales. Lo único simulado es de dónde salen la sesión y la
 * cookie de vinculación (en la aplicación, las cookies de la petición).
 */

const sess = vi.hoisted(() => ({ session: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({
  createServerClient: async () => sess.session,
}));
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { requireCatalogCtx } from "@/lib/catalog/context";
import {
  createCategory,
  createTax,
  listCategories,
  listTaxes,
  moveCategory,
  setCategoryActive,
  setCategoryImagePath,
  updateCategory,
  updateTax,
  type CatalogCtx,
} from "@/lib/catalog/service-core";
import {
  createGroup,
  createModifier,
  createSection,
  listGroups,
  moveModifier,
  moveSection,
  renameSection,
  setModifierActive,
  updateGroup,
  updateModifier,
} from "@/lib/catalog/service-options";
import {
  createCategoryAction,
  createGroupAction,
  moveCategoryAction,
  updateCategoryAction,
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
  a = await createOrgWithOwner("Catálogo A");
  b = await createOrgWithOwner("Catálogo B");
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

async function categoryCount(orgId: string): Promise<number> {
  const { count } = await adminClient()
    .from("categories")
    .select("id", { count: "exact", head: true })
    .eq("org_id", orgId);
  return count ?? 0;
}

describe("requireCatalogCtx y acciones", () => {
  it("un cajero que llama una acción recibe forbidden y no se escribe nada", async () => {
    sess.session = cashier.client;
    const before = await categoryCount(a.orgId);
    expect(await requireCatalogCtx()).toEqual({ ok: false, error: "forbidden" });
    expect(await createCategoryAction({ name: "Intrusa" })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(await createGroupAction({ name: "G", minSelect: 0, maxSelect: 1 })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(await categoryCount(a.orgId)).toBe(before);
  });

  it("incluso con un cliente de cajero, el RLS niega la escritura (42501 -> forbidden)", async () => {
    const r = await createCategory({ db: cashier.client, orgId: a.orgId }, { name: "Directa" });
    expect(r).toEqual({ ok: false, error: "forbidden" });
    const { data: rows } = await adminClient()
      .from("categories")
      .select("id")
      .eq("org_id", a.orgId)
      .eq("name", "Directa");
    expect(rows).toEqual([]);
  });

  it("sin sesión es unauthenticated", async () => {
    sess.session = (await import("./helpers")).anonClient();
    expect(await requireCatalogCtx()).toEqual({ ok: false, error: "unauthenticated" });
    expect(await createCategoryAction({ name: "x" })).toEqual({
      ok: false,
      error: "unauthenticated",
    });
  });

  it("el dueño obtiene el contexto de SU negocio y la acción valida lo que recibe", async () => {
    const ctx = await requireCatalogCtx();
    expect(ctx.ok && ctx.data.orgId).toBe(a.orgId);
    expect(await moveCategoryAction("no-es-uuid", "up")).toEqual({ ok: false, error: "invalid" });
    expect(await moveCategoryAction(crypto.randomUUID(), "sideways")).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await createCategoryAction("no es un objeto")).toEqual({ ok: false, error: "invalid" });
    const made = await createCategoryAction({ name: "  Vía acción  " });
    expect(data(made)).toMatchObject({ name: "Vía acción", image_path: null });
  });
});

describe("negocio de la sesión", () => {
  it("requireCatalogCtx con el id de otro negocio se niega", async () => {
    const r = await requireCatalogCtx(b.orgId);
    expect(r.ok).toBe(false);
  });

  it("createCategoryAction ignora un org_id enviado: la fila queda solo en el negocio de la sesión", async () => {
    const name = "Con org_id ajeno " + crypto.randomUUID().slice(0, 8);
    const r = await createCategoryAction({ name, org_id: b.orgId, orgId: b.orgId });
    expect(r.ok).toBe(true);
    const { data: rows } = await adminClient().from("categories").select("org_id").eq("name", name);
    expect(rows).toEqual([{ org_id: a.orgId }]);
  });
});

describe("categorías", () => {
  it("crear, renombrar, ordenar y ocultar una categoría", async () => {
    const ctx = ctxOf(a);
    const c = data(await createCategory(ctx, { name: "  Bebidas  " }));
    expect(c).toMatchObject({ name: "Bebidas", active: true, image_path: null });

    expect(data(await updateCategory(ctx, c.id, { name: "Bebidas frías" })).name).toBe(
      "Bebidas frías",
    );
    expect(data(await setCategoryActive(ctx, c.id, false)).active).toBe(false);
    const listed = data(await listCategories(ctx)).find((x) => x.id === c.id);
    expect(listed).toMatchObject({ name: "Bebidas frías", active: false });

    expect(await createCategory(ctx, { name: "   " })).toEqual({ ok: false, error: "invalid" });
    expect(await updateCategory(ctx, c.id, { name: "" })).toEqual({ ok: false, error: "invalid" });
    expect(await updateCategory(ctx, crypto.randomUUID(), { name: "x" })).toEqual({
      ok: false,
      error: "not_found",
    });
    // image_path no entra por el servicio: un patch solo con imagePath no cambia nada.
    const sneaky = { imagePath: `${a.orgId}/${crypto.randomUUID()}.webp` };
    expect(await updateCategory(ctx, c.id, sneaky as never)).toEqual({ ok: false, error: "invalid" });
  });

  it("image_path solo lo escribe el flujo de imagen: las acciones ignoran imagePath", async () => {
    const forged = `${a.orgId}/${crypto.randomUUID()}.webp`;
    const made = data(await createCategoryAction({ name: "Foto falsa", imagePath: forged }));
    expect(made.image_path).toBeNull();
    const upd = data(await updateCategoryAction(made.id, { name: "Foto falsa 2", imagePath: forged }));
    expect(upd).toMatchObject({ name: "Foto falsa 2", image_path: null });
    const { data: row } = await adminClient()
      .from("categories")
      .select("image_path")
      .eq("id", made.id)
      .single();
    expect(row).toEqual({ image_path: null });
    // El único escritor sigue funcionando.
    data(await setCategoryImagePath(ctxOf(a), made.id, forged));
    const { data: after } = await adminClient()
      .from("categories")
      .select("image_path")
      .eq("id", made.id)
      .single();
    expect(after).toEqual({ image_path: forged });
  });

  it("moveCategory intercambia el orden con la vecina y no sale del rango", async () => {
    const org = await createOrgWithOwner("Orden");
    orgIds.push(org.orgId);
    userIds.push(org.userId);
    const ctx = ctxOf(org);
    const [x, y, z] = [
      data(await createCategory(ctx, { name: "X" })),
      data(await createCategory(ctx, { name: "Y" })),
      data(await createCategory(ctx, { name: "Z" })),
    ];
    const names = async () => (data(await listCategories(ctx))).map((c) => c.name);
    const orders = async () => (data(await listCategories(ctx))).map((c) => c.sort_order);

    expect(await names()).toEqual(["X", "Y", "Z"]);
    data(await moveCategory(ctx, y.id, "up"));
    expect(await names()).toEqual(["Y", "X", "Z"]);
    data(await moveCategory(ctx, y.id, "up")); // ya es la primera: no pasa nada
    expect(await names()).toEqual(["Y", "X", "Z"]);
    data(await moveCategory(ctx, z.id, "down")); // ya es la última
    expect(await names()).toEqual(["Y", "X", "Z"]);
    data(await moveCategory(ctx, x.id, "down"));
    expect(await names()).toEqual(["Y", "Z", "X"]);
    expect(await orders()).toEqual([0, 1, 2]);
    expect(await moveCategory(ctx, crypto.randomUUID(), "up")).toEqual({
      ok: false,
      error: "not_found",
    });
  });

  it("moveCategory repara órdenes repetidos que vengan de antes", async () => {
    const org = await createOrgWithOwner("Repetidos");
    orgIds.push(org.orgId);
    userIds.push(org.userId);
    const { data: rows, error } = await adminClient()
      .from("categories")
      .insert([
        { org_id: org.orgId, name: "A", sort_order: 5 },
        { org_id: org.orgId, name: "B", sort_order: 5 },
        { org_id: org.orgId, name: "C", sort_order: 9 },
      ])
      .select("id, name");
    expect(error).toBeNull();
    const ctx = ctxOf(org);
    const c = rows!.find((r) => r.name === "C")!;
    data(await moveCategory(ctx, c.id, "up"));
    const after = data(await listCategories(ctx));
    expect(after.map((r) => r.sort_order)).toEqual([0, 1, 2]);
    expect(after[1].name).toBe("C");
  });
});

describe("impuestos", () => {
  it("no se puede crear un impuesto exento con tasa distinta de cero", async () => {
    const ctx = ctxOf(a);
    expect(await createTax(ctx, { name: "Exento raro", rateBps: 1600, kind: "exempt" })).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await createTax(ctx, { name: "Alto", rateBps: 10001, kind: "rate" })).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await createTax(ctx, { name: "Neg", rateBps: -1, kind: "rate" })).toEqual({
      ok: false,
      error: "invalid",
    });
    const t = data(await createTax(ctx, { name: "IEPS 8 %", rateBps: 800, kind: "rate" }));
    expect(await updateTax(ctx, t.id, { name: "IEPS", rateBps: 800, kind: "exempt" })).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(data(await updateTax(ctx, t.id, { name: "Exento", rateBps: 0, kind: "exempt" }))).toMatchObject({
      kind: "exempt",
      rate_bps: 0,
    });
    expect(data(await listTaxes(ctx)).map((x) => x.name)).toContain("Exento");
  });
});

describe("grupos de opciones", () => {
  it("un grupo con minSelect > maxSelect devuelve invalid", async () => {
    const ctx = ctxOf(a);
    expect(await createGroup(ctx, { name: "Malo", minSelect: 3, maxSelect: 2 })).toEqual({
      ok: false,
      error: "invalid",
    });
    const g = data(await createGroup(ctx, { name: "Bueno", minSelect: 1, maxSelect: 2 }));
    expect(await updateGroup(ctx, g.id, { minSelect: 5 })).toEqual({ ok: false, error: "invalid" });
    // null no es "sin cambio": es inválido.
    expect(await updateGroup(ctx, g.id, { minSelect: null as unknown as number })).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await updateGroup(ctx, g.id, { maxSelect: null as unknown as number })).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(data(await updateGroup(ctx, g.id, { maxSelect: 4, active: false }))).toMatchObject({
      min_select: 1,
      max_select: 4,
      active: false,
    });
  });

  it("una opción con sección de otro grupo devuelve invalid", async () => {
    const ctx = ctxOf(a);
    const g1 = data(await createGroup(ctx, { name: "G1", minSelect: 0, maxSelect: 1 }));
    const g2 = data(await createGroup(ctx, { name: "G2", minSelect: 0, maxSelect: 1 }));
    const s2 = data(await createSection(ctx, { groupId: g2.id, name: "Sec de G2" }));
    expect(
      await createModifier(ctx, { groupId: g1.id, sectionId: s2.id, name: "X", priceCents: 0 }),
    ).toEqual({ ok: false, error: "invalid" });
    const m = data(await createModifier(ctx, { groupId: g1.id, name: "Y", priceCents: 100 }));
    expect(await updateModifier(ctx, m.id, { sectionId: s2.id })).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(
      await createModifier(ctx, { groupId: crypto.randomUUID(), name: "Z", priceCents: 0 }),
    ).toEqual({ ok: false, error: "invalid" });
    expect(await createModifier(ctx, { groupId: g1.id, name: "Z", priceCents: -5 })).toEqual({
      ok: false,
      error: "invalid",
    });
  });

  it("el grupo Guisado de Mary Kekas: 4 secciones, una opción por sección y la crema a precio fijo", async () => {
    const org = await createOrgWithOwner("Mary Kekas");
    orgIds.push(org.orgId);
    userIds.push(org.userId);
    const ctx = ctxOf(org);
    const g = data(await createGroup(ctx, { name: "Guisado", minSelect: 1, maxSelect: 3 }));
    const names = ["Verde", "Rojo", "Negra", "Especial"];
    const sections = [];
    for (const n of names) sections.push(data(await createSection(ctx, { groupId: g.id, name: n })));
    const pollo = data(
      await createModifier(ctx, {
        groupId: g.id,
        sectionId: sections[0].id,
        name: "Tinga",
        priceCents: 0,
      }),
    );
    const crema = data(
      await createModifier(ctx, { groupId: g.id, name: "Crema", priceCents: 800 }),
    );
    expect(crema).toMatchObject({ section_id: null, price_cents: 800, active: true });

    data(await renameSection(ctx, sections[3].id, "De la casa"));
    data(await moveSection(ctx, sections[3].id, "up"));
    data(await moveModifier(ctx, crema.id, "up"));
    data(await updateModifier(ctx, crema.id, { priceCents: 900, name: "Crema extra" }));
    expect(data(await setModifierActive(ctx, pollo.id, false)).active).toBe(false);

    const [listed] = data(await listGroups(ctx));
    expect(listed.name).toBe("Guisado");
    expect(listed.sections.map((s) => s.name)).toEqual(["Verde", "Rojo", "De la casa", "Negra"]);
    expect(listed.modifiers.map((m) => m.name)).toEqual(["Crema extra", "Tinga"]);
    expect(listed.modifiers[0].price_cents).toBe(900);
  });
});

describe("aislamiento entre negocios", () => {
  it("todo lo creado por el negocio A es invisible para el B", async () => {
    const ctxA = ctxOf(a);
    const cat = data(await createCategory(ctxA, { name: "Solo de A" }));
    const tax = data(await createTax(ctxA, { name: "Solo de A %", rateBps: 500, kind: "rate" }));
    const grp = data(await createGroup(ctxA, { name: "Solo de A grupo", minSelect: 0, maxSelect: 1 }));

    const ctxB = ctxOf(b);
    expect(data(await listCategories(ctxB)).map((c) => c.id)).not.toContain(cat.id);
    expect(data(await listTaxes(ctxB)).map((t) => t.id)).not.toContain(tax.id);
    expect(data(await listGroups(ctxB)).map((g) => g.id)).not.toContain(grp.id);

    // B no puede tocar lo de A ni pasando los ids.
    expect(await updateCategory(ctxB, cat.id, { name: "Robada" })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await setCategoryActive(ctxB, cat.id, false)).toEqual({ ok: false, error: "not_found" });
    expect(await updateGroup(ctxB, grp.id, { name: "Robado" })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(
      await createSection(ctxB, { groupId: grp.id, name: "Cuela" }),
    ).toEqual({ ok: false, error: "invalid" });
    // Y un cliente de B apuntando al negocio de A choca con el RLS.
    expect(await createCategory({ db: b.client, orgId: a.orgId }, { name: "Cruce" })).toEqual({
      ok: false,
      error: "forbidden",
    });

    const { data: still } = await adminClient().from("categories").select("name").eq("id", cat.id);
    expect(still).toEqual([{ name: "Solo de A" }]);
  });
});
