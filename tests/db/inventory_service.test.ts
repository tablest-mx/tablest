import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  adminClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";
import { inventoryCtxFrom } from "@/lib/inventory/context";
import {
  listItems,
  loadCostingData,
  loadRecipes,
  loadSettings,
  priceHistory,
  quotePrice,
  saveItem,
  saveRecipe,
  saveTargets,
  setItemActive,
} from "@/lib/inventory/service";
import type { InvCtx } from "@/lib/inventory/types";

/**
 * Inventario, Etapa 1, Tarea 4: servicio y contexto contra la base real (0053). Lo que la base
 * falsa de `tests/lib/inventory-service.test.ts` no puede probar: nombres de columnas, privilegios
 * por columna, RLS por permiso y correo, y la RPC de cotización.
 */

const admin = adminClient();
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let cat: KitchenCatalog;
let ctx: InvCtx;
let nopales = "";
let sal = "";

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Inventario svc A ${run}`);
  b = await createOrgWithOwner(`Inventario svc B ${run}`);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  cat = await seedKitchenCatalog(a.orgId);
  ctx = { db: a.client, orgId: a.orgId, branchId: a.branchId };
}, 90_000);

afterAll(async () => {
  await cleanup([a.orgId, b.orgId], [a.userId, b.userId, manager.userId, cashier.userId]);
});

describe("contexto", () => {
  it("dueño y gerente lo obtienen; con la única sucursal del negocio por omisión", async () => {
    for (const client of [a.client, manager.client]) {
      for (const write of [false, true]) {
        const r = await inventoryCtxFrom(client, null, { write });
        expect(r.ok).toBe(true);
        expect(r.ok && r.data.branchId).toBe(a.branchId);
        expect(r.ok && r.data.orgId).toBe(a.orgId);
      }
    }
  });

  it("el cajero y quien no es del negocio no lo obtienen", async () => {
    expect(await inventoryCtxFrom(cashier.client, null, { write: false })).toEqual({ ok: false, error: "forbidden" });
    expect(await inventoryCtxFrom(a.client, null, { orgId: b.orgId, write: false })).toEqual({
      ok: false,
      error: "unauthenticated",
    });
  });

  it("una sucursal de otro negocio es forbidden; mal formada, invalid", async () => {
    expect(await inventoryCtxFrom(a.client, null, { branchId: b.branchId, write: false })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(await inventoryCtxFrom(a.client, null, { branchId: "x", write: false })).toEqual({ ok: false, error: "invalid" });
  });

  it("con más de una sucursal y sin elegir: sin sucursal, no error", async () => {
    const second = await admin.from("branches").insert({ org_id: a.orgId, name: "Segunda" }).select("id").single<{ id: string }>();
    expect(second.error).toBeNull();
    const r = await inventoryCtxFrom(a.client, null, { write: false });
    expect(r.ok && r.data.branchId).toBeNull();
    const chosen = await inventoryCtxFrom(a.client, null, { branchId: second.data!.id, write: false });
    expect(chosen.ok && chosen.data.branchId).toBe(second.data!.id);
    await admin.from("branches").delete().eq("id", second.data!.id);
  });
});

describe("insumos y cotización", () => {
  it("alta, edición y lista; el cajero no puede escribir ni leer", async () => {
    const created = await saveItem(ctx, { name: "Nopales", baseUnit: "g", purchaseLabel: "kg", purchaseFactor: 1000, yieldBps: 8000 });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    nopales = created.data.id;
    const s = await saveItem(ctx, { name: "Sal", baseUnit: "g", purchaseLabel: "bolsa de 1 kg", purchaseFactor: 1000 });
    sal = s.ok ? s.data.id : "";
    expect(sal).not.toBe("");

    const edited = await saveItem(ctx, { id: nopales, name: "Nopales limpios", baseUnit: "g", purchaseLabel: "kg", purchaseFactor: 1000, yieldBps: 8500 });
    expect(edited).toEqual({ ok: true, data: { id: nopales } });
    // doble clic con el mismo id del cliente: actualiza, no duplica
    const own = randomUUID();
    const input = { id: own, name: "Aceite", baseUnit: "ml" as const, purchaseLabel: "litro", purchaseFactor: 1000 };
    expect(await saveItem(ctx, input)).toEqual({ ok: true, data: { id: own } });
    expect(await saveItem(ctx, input)).toEqual({ ok: true, data: { id: own } });

    const list = await listItems(ctx);
    expect(list.ok && list.data.map((i) => i.name)).toEqual(["Aceite", "Nopales limpios", "Sal"]);
    expect(list.ok && list.data.find((i) => i.id === nopales)).toMatchObject({ yieldBps: 8500, lastCostCc: null, kind: "raw", active: true });

    const asCashier: InvCtx = { ...ctx, db: cashier.client };
    const seen = await listItems(asCashier);
    expect(seen.ok && seen.data).toEqual([]); // el RLS no le deja ver costos ni insumos
    expect(await saveItem(asCashier, { name: "Robo", baseUnit: "g", purchaseLabel: "kg", purchaseFactor: 1000 })).toEqual({
      ok: false,
      error: "forbidden",
    });
    const other: InvCtx = { db: b.client, orgId: b.orgId, branchId: b.branchId };
    const none = await listItems(other);
    expect(none.ok && none.data).toEqual([]);
  });

  it("cotizar: 320 → 378 es +1813 bps; repetir el request_id no duplica; el historial y la lista lo reflejan", async () => {
    const req1 = randomUUID();
    const first = await quotePrice(ctx, { itemId: nopales, purchaseCostCents: 3200, purchaseQty: "1", source: "quote", requestId: req1 });
    expect(first).toEqual({ ok: true, data: { costCc: 320, prevCostCc: null, changedBps: null } });
    const again = await quotePrice(ctx, { itemId: nopales, purchaseCostCents: 3200, purchaseQty: "1", source: "quote", requestId: req1 });
    expect(again).toEqual(first);

    const req2 = randomUUID();
    const second = await quotePrice(ctx, { itemId: nopales, purchaseCostCents: 3780, purchaseQty: "1", source: "purchase", note: "mercado", requestId: req2 });
    expect(second).toEqual({ ok: true, data: { costCc: 378, prevCostCc: 320, changedBps: 1813 } });

    // mismo request_id con otros datos: conflict
    const clash = await quotePrice(ctx, { itemId: nopales, purchaseCostCents: 4000, purchaseQty: "1", source: "quote", requestId: req2 });
    expect(clash).toEqual({ ok: false, error: "conflict" });

    const list = await listItems(ctx);
    expect(list.ok && list.data.find((i) => i.id === nopales)).toMatchObject({ lastCostCc: 378, prevCostCc: 320, changedBps: 1813 });
    const hist = await priceHistory(ctx, nopales);
    expect(hist.ok && hist.data.map((h) => [h.costCc, h.prevCostCc, h.source, h.note, h.createdByName])).toEqual([
      [378, 320, "purchase", "mercado", expect.stringContaining("Dueño")],
      [320, null, "quote", null, expect.stringContaining("Dueño")],
    ]);
  });

  it("sal: 2 g a 80 cc/g; 1.5 kg a $48.00 es 320 cc por gramo (un solo redondeo, enteros)", async () => {
    const q = await quotePrice(ctx, { itemId: sal, purchaseCostCents: 4800, purchaseQty: "1.5", source: "quote", requestId: randomUUID() });
    expect(q).toEqual({ ok: true, data: { costCc: 320, prevCostCc: null, changedBps: null } });
  });

  it("rechazos: cantidad mala, insumo ajeno, cajero y unidad base con costo", async () => {
    const base = { itemId: nopales, purchaseCostCents: 3200, purchaseQty: "1", source: "quote" as const };
    expect(await quotePrice(ctx, { ...base, purchaseQty: "0", requestId: randomUUID() })).toEqual({ ok: false, error: "invalid" });
    const foreign: InvCtx = { db: b.client, orgId: b.orgId, branchId: b.branchId };
    expect(await quotePrice(foreign, { ...base, requestId: randomUUID() })).toEqual({ ok: false, error: "not_found" });
    const asCashier: InvCtx = { ...ctx, db: cashier.client };
    expect(await quotePrice(asCashier, { ...base, requestId: randomUUID() })).toEqual({ ok: false, error: "not_found" });
    expect(await saveItem(ctx, { id: nopales, name: "Nopales", baseUnit: "ml", purchaseLabel: "kg", purchaseFactor: 1000 })).toEqual({
      ok: false,
      error: "conflict",
    });
    expect(await setItemActive(ctx, nopales, false)).toEqual({ ok: true, data: null });
    expect(await setItemActive(ctx, randomUUID(), false)).toEqual({ ok: false, error: "not_found" });
    expect(await setItemActive(ctx, nopales, true)).toEqual({ ok: true, data: null });
  });

  it("el gerente con correo también cotiza", async () => {
    const asManager: InvCtx = { ...ctx, db: manager.client };
    const q = await quotePrice(asManager, { itemId: sal, purchaseCostCents: 4800, purchaseQty: "1.5", source: "quote", requestId: randomUUID() });
    expect(q).toMatchObject({ ok: true, data: { costCc: 320, prevCostCc: 320, changedBps: 0 } });
  });
});

describe("recetas", () => {
  it("receta del producto con factor de porción, consumo de opción y reemplazo; reemplazo completo sin perder nada", async () => {
    const group = (await admin.from("modifier_groups").select("id").eq("org_id", a.orgId).eq("name", "Guisado").single<{ id: string }>()).data!.id;

    const product = await saveRecipe(ctx, {
      scope: "product",
      productId: cat.quesadilla,
      lines: [
        { itemId: nopales, qtyMilli: 80000, appliesTo: "all" },
        { itemId: sal, qtyMilli: 2000, appliesTo: "all" },
        { itemId: sal, qtyMilli: 500, appliesTo: "takeout" },
      ],
      portions: [{ groupId: group, factorBps: 15000 }],
    });
    expect(product).toEqual({ ok: true, data: null });
    const option = await saveRecipe(ctx, {
      scope: "option",
      modifierId: cat.rajas,
      lines: [{ itemId: nopales, qtyMilli: 90000 }],
    });
    expect(option).toEqual({ ok: true, data: null });
    const over = await saveRecipe(ctx, {
      scope: "override",
      productId: cat.quesadilla,
      modifierId: cat.rajas,
      lines: [{ itemId: nopales, qtyMilli: 120000 }],
    });
    expect(over).toEqual({ ok: true, data: null });

    let r = await loadRecipes(ctx);
    expect(r.ok && r.data).toEqual({
      lines: expect.arrayContaining([
        { productId: cat.quesadilla, itemId: nopales, qtyMilli: 80000, appliesTo: "all" },
        { productId: cat.quesadilla, itemId: sal, qtyMilli: 2000, appliesTo: "all" },
        { productId: cat.quesadilla, itemId: sal, qtyMilli: 500, appliesTo: "takeout" },
      ]),
      consumption: [{ modifierId: cat.rajas, itemId: nopales, qtyMilli: 90000 }],
      portions: [{ productId: cat.quesadilla, groupId: group, factorBps: 15000 }],
      overrides: [{ productId: cat.quesadilla, modifierId: cat.rajas, itemId: nopales, qtyMilli: 120000 }],
    });
    expect(r.ok && r.data.lines).toHaveLength(3);

    // reemplazo: cambia una cantidad, quita una fila, agrega otra; los factores quedan si no se mandan
    const replaced = await saveRecipe(ctx, {
      scope: "product",
      productId: cat.quesadilla,
      lines: [
        { itemId: nopales, qtyMilli: 100000, appliesTo: "all" },
        { itemId: sal, qtyMilli: 500, appliesTo: "takeout" },
        { itemId: sal, qtyMilli: 700, appliesTo: "dine_in" },
      ],
    });
    expect(replaced).toEqual({ ok: true, data: null });
    r = await loadRecipes(ctx);
    expect(r.ok && r.data.lines.map((l) => `${l.itemId === nopales ? "n" : "s"}/${l.appliesTo}/${l.qtyMilli}`).sort()).toEqual(
      ["n/all/100000", "s/dine_in/700", "s/takeout/500"].sort(),
    );
    expect(r.ok && r.data.portions).toHaveLength(1);

    // quitar los factores y vaciar la receta
    expect(await saveRecipe(ctx, { scope: "product", productId: cat.quesadilla, lines: [], portions: [] })).toEqual({ ok: true, data: null });
    r = await loadRecipes(ctx);
    expect(r.ok && r.data.lines).toEqual([]);
    expect(r.ok && r.data.portions).toEqual([]);
  });

  it("un insumo o un producto de otro negocio no entra; lo viejo queda entero", async () => {
    await saveRecipe(ctx, { scope: "option", modifierId: cat.rajas, lines: [{ itemId: nopales, qtyMilli: 90000 }] });
    const foreignItem = (await saveItem({ db: b.client, orgId: b.orgId, branchId: b.branchId }, { name: "Ajeno", baseUnit: "g", purchaseLabel: "kg", purchaseFactor: 1000 }));
    const foreignId = foreignItem.ok ? foreignItem.data.id : "";
    const bad = await saveRecipe(ctx, { scope: "option", modifierId: cat.rajas, lines: [{ itemId: foreignId, qtyMilli: 1000 }] });
    expect(bad).toEqual({ ok: false, error: "invalid" });
    const r = await loadRecipes(ctx);
    expect(r.ok && r.data.consumption).toEqual([{ modifierId: cat.rajas, itemId: nopales, qtyMilli: 90000 }]);
    expect(await saveRecipe(ctx, { scope: "product", productId: randomUUID(), lines: [] })).toEqual({ ok: false, error: "not_found" });
    expect(await saveRecipe({ db: b.client, orgId: b.orgId, branchId: b.branchId }, { scope: "product", productId: cat.quesadilla, lines: [] })).toEqual({
      ok: false,
      error: "not_found",
    });
  });

  it("el cajero no escribe recetas", async () => {
    const asCashier: InvCtx = { ...ctx, db: cashier.client };
    const r = await saveRecipe(asCashier, { scope: "option", modifierId: cat.rajas, lines: [{ itemId: nopales, qtyMilli: 1000 }] });
    expect(r.ok).toBe(false);
  });
});

describe("metas y datos del costeo", () => {
  it("meta general, umbral y metas por producto: crea, cambia y quita", async () => {
    expect(await loadSettings(ctx)).toEqual({ ok: true, data: { targetCostBps: null, riseAlertBps: 1000 } });
    expect(await saveTargets(ctx, { generalBps: 3500, riseAlertBps: 1000, byProduct: { [cat.quesadilla]: 3000 } })).toEqual({ ok: true, data: null });
    expect(await loadSettings(ctx)).toEqual({ ok: true, data: { targetCostBps: 3500, riseAlertBps: 1000 } });
    expect(await saveTargets(ctx, { generalBps: null, riseAlertBps: 500, byProduct: { [cat.quesadilla]: 2500, [cat.bebida]: 4000 } })).toEqual({ ok: true, data: null });
    expect(await loadSettings(ctx)).toEqual({ ok: true, data: { targetCostBps: null, riseAlertBps: 500 } });
    let data = await loadCostingData(ctx);
    expect(data.ok && data.data.productTargets.map((t) => `${t.productId === cat.quesadilla ? "q" : "b"}:${t.targetCostBps}`).sort()).toEqual(["b:4000", "q:2500"]);
    expect(await saveTargets(ctx, { generalBps: null, riseAlertBps: 500, byProduct: { [cat.bebida]: null } })).toEqual({ ok: true, data: null });
    data = await loadCostingData(ctx);
    expect(data.ok && data.data.productTargets).toEqual([{ productId: cat.quesadilla, targetCostBps: 2500 }]);
    // un producto de otro negocio no entra
    expect(await saveTargets(ctx, { generalBps: null, riseAlertBps: 500, byProduct: { [randomUUID()]: 3000 } })).toEqual({ ok: false, error: "invalid" });
    const asCashier: InvCtx = { ...ctx, db: cashier.client };
    expect((await saveTargets(asCashier, { generalBps: 1, riseAlertBps: 1, byProduct: {} })).ok).toBe(false);
  });

  it("loadCostingData trae productos con IVA, opciones, precios, insumos con costo y recetas", async () => {
    await saveRecipe(ctx, { scope: "product", productId: cat.quesadilla, lines: [{ itemId: nopales, qtyMilli: 80000, appliesTo: "all" }] });
    const r = await loadCostingData(ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const quesadilla = r.data.products.find((p) => p.id === cat.quesadilla);
    expect(quesadilla).toMatchObject({ name: "Quesadilla", basePriceCents: 4500, taxBps: 1600, active: true });
    expect(r.data.groups.map((g) => g.name).sort()).toEqual(["Complementos", "Guisado"]);
    expect(r.data.modifiers.map((m) => m.name).sort()).toEqual(["Aguacate", "Crema", "Quesillo", "Rajas con crema"]);
    expect(r.data.productGroups.filter((l) => l.productId === cat.quesadilla)).toHaveLength(2);
    expect(r.data.items.find((i) => i.id === nopales)).toMatchObject({ lastCostCc: 378, prevCostCc: 320, changedBps: 1813, yieldBps: 8500 });
    expect(r.data.recipes.lines).toEqual([{ productId: cat.quesadilla, itemId: nopales, qtyMilli: 80000, appliesTo: "all" }]);
    expect(r.data.settings).toEqual({ targetCostBps: null, riseAlertBps: 500 });
  });

  it("sin sucursal elegible los costos salen vacíos y lo demás sale", async () => {
    const r = await loadCostingData({ ...ctx, branchId: null });
    expect(r.ok && r.data.items.every((i) => i.lastCostCc === null)).toBe(true);
    expect(r.ok && r.data.products.length).toBeGreaterThan(0);
  });
});
