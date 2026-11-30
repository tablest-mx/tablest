import { describe, expect, it } from "vitest";
import {
  buildCostRows,
  classifyGroup,
  rowsUsingItem,
  worstAndWeighted,
  type CostRow,
} from "@/lib/inventory/costing-view";
import type { CostingData, ItemRow } from "@/lib/inventory/types";

// Valores calculados a mano (centésimas de centavo = cc; 1 g de nopales a $32/kg = 320 cc/g):
//  quesarina, sección Verde, precio 4000 (IVA 16 %): sin IVA = round(4000×10000÷11600) = 3448
//  base: queso 30 g × 250 cc/g = 7500 cc; guisado Nopales: 90 g × 320 cc/g = 28800 cc
//  total 36300 cc = 363 ¢ → margen 3448 − 363 = 3085 ¢; costo % = round(36300×100÷3448) = 1053 bps

const item = (id: string, lastCostCc: number | null): ItemRow => ({
  id,
  name: id,
  baseUnit: "g",
  purchaseLabel: "kg",
  purchaseFactor: 1000,
  kind: "raw",
  yieldBps: null,
  active: true,
  lastCostCc,
  prevCostCc: null,
  changedBps: null,
  quotedAt: null,
});

function data(over: Partial<CostingData> = {}): CostingData {
  return {
    products: [
      { id: "quesarina", name: "Quesarina", categoryId: "c", active: true, basePriceCents: 0, taxBps: 1600 },
      { id: "agua", name: "Agua", categoryId: "b", active: true, basePriceCents: 2500, taxBps: 1600 },
    ],
    groups: [
      { id: "g-guisado", name: "Guisado", minSelect: 1, maxSelect: 1, sortOrder: 0, active: true },
      { id: "g-extra", name: "Guisado extra", minSelect: 0, maxSelect: 10, sortOrder: 1, active: true },
      { id: "g-comp", name: "Complementos extra", minSelect: 0, maxSelect: 5, sortOrder: 2, active: true },
    ],
    sections: [
      { id: "s-verde", groupId: "g-guisado", name: "Verde", sortOrder: 3 },
      { id: "s-xverde", groupId: "g-extra", name: "Verde", sortOrder: 3 },
    ],
    modifiers: [
      { id: "m-nopales", groupId: "g-guisado", sectionId: "s-verde", name: "Nopales", priceCents: 0, sortOrder: 0, active: true },
      { id: "m-x-nopales", groupId: "g-extra", sectionId: "s-xverde", name: "Nopales", priceCents: 0, sortOrder: 0, active: true },
      { id: "m-aguacate", groupId: "g-comp", sectionId: null, name: "Aguacate", priceCents: 800, sortOrder: 0, active: true },
    ],
    productGroups: [
      { productId: "quesarina", groupId: "g-guisado", sortOrder: 0 },
      { productId: "quesarina", groupId: "g-extra", sortOrder: 1 },
      { productId: "quesarina", groupId: "g-comp", sortOrder: 2 },
    ],
    sectionPrices: [
      { productId: "quesarina", groupId: "g-guisado", sectionId: "s-verde", priceCents: 4000 },
      { productId: "quesarina", groupId: "g-extra", sectionId: "s-xverde", priceCents: 1000 },
    ],
    items: [item("queso", 250), item("nopales", 320), item("aguacate", 1500)],
    recipes: {
      lines: [{ productId: "quesarina", itemId: "queso", qtyMilli: 30000, appliesTo: "all" }],
      consumption: [
        { modifierId: "m-nopales", itemId: "nopales", qtyMilli: 90000 },
        { modifierId: "m-x-nopales", itemId: "nopales", qtyMilli: 90000 },
        { modifierId: "m-aguacate", itemId: "aguacate", qtyMilli: 60000 },
      ],
      portions: [{ productId: "quesarina", groupId: "g-extra", factorBps: 5000 }],
      overrides: [],
    },
    settings: { targetCostBps: 3000, riseAlertBps: 1000 },
    productTargets: [],
    ...over,
  };
}

const dish = (rows: CostRow[], name: string) => rows.find((r) => r.kind === "dish" && r.guisadoName === name)!;

describe("classifyGroup", () => {
  const sec = (groupId: string) => [{ id: "s", groupId, name: "Verde", sortOrder: 0 }];
  const g = (name: string, minSelect: number, maxSelect: number) => ({ id: "g", name, minSelect, maxSelect, sortOrder: 0, active: true });
  it("por nombre: 'Complementos extra' es complemento aunque diga extra", () => {
    expect(classifyGroup(g("Guisado", 1, 1), sec("g"))).toBe("guisado");
    expect(classifyGroup(g("Guisado extra", 0, 10), sec("g"))).toBe("extra");
    expect(classifyGroup(g("Complementos extra", 0, 5), [])).toBe("complement");
    expect(classifyGroup(g("GUISADÓ  EXTRA", 0, 3), [])).toBe("extra");
  });
  it("sin pista en el nombre: por secciones y máximo de selección", () => {
    expect(classifyGroup(g("Relleno", 1, 1), sec("g"))).toBe("guisado");
    expect(classifyGroup(g("Más", 0, 4), sec("g"))).toBe("extra");
    expect(classifyGroup(g("Salsas", 0, 2), [])).toBe("complement");
  });
});

describe("buildCostRows", () => {
  it("quesarina Verde 4000 + Nopales 90 g × 320 cc/g + receta base: costo y margen a mano", () => {
    const row = dish(buildCostRows(data()), "Nopales");
    expect(row).toMatchObject({
      productId: "quesarina",
      sectionId: "s-verde",
      sectionName: "Verde",
      priceCents: 4000,
      costCc: 36300,
      incomplete: false,
      marginCents: 3085,
      costPctBps: 1053,
      light: "green",
    });
    expect([...row.itemIds].sort()).toEqual(["nopales", "queso"]);
  });

  it("el factor de porción del guisado escala solo el guisado (1.5×: 28800 → 43200)", () => {
    const d = data();
    d.recipes.portions.push({ productId: "quesarina", groupId: "g-guisado", factorBps: 15000 });
    expect(dish(buildCostRows(d), "Nopales").costCc).toBe(7500 + 43200);
  });

  it("un reemplazo (override) sustituye el consumo de la opción y no lleva factor", () => {
    const d = data();
    d.recipes.portions.push({ productId: "quesarina", groupId: "g-guisado", factorBps: 15000 });
    d.recipes.overrides.push({ productId: "quesarina", modifierId: "m-nopales", itemId: "nopales", qtyMilli: 50000 });
    expect(dish(buildCostRows(d), "Nopales").costCc).toBe(7500 + 16000);
  });

  it("insumo sin costo ⇒ incomplete, sin costo ni margen y sin semáforo", () => {
    const d = data({ items: [item("queso", 250), item("nopales", null), item("aguacate", 1500)] });
    const row = dish(buildCostRows(d), "Nopales");
    expect(row).toMatchObject({ incomplete: true, costCc: null, marginCents: null, costPctBps: null, light: "none" });
    expect(row.missingItemIds).toEqual(["nopales"]);
  });

  it("opción sin consumo ni override ⇒ incompleta (hueco de receta), nunca un costo falso", () => {
    const d = data();
    d.recipes.consumption = d.recipes.consumption.filter((c) => c.modifierId !== "m-nopales");
    expect(dish(buildCostRows(d), "Nopales")).toMatchObject({ incomplete: true, noRecipe: true, light: "none" });
  });

  it("sin meta ⇒ light none aunque haya margen; la meta del producto gana a la general", () => {
    expect(dish(buildCostRows(data({ settings: { targetCostBps: null, riseAlertBps: 1000 } })), "Nopales")).toMatchObject({
      light: "none",
      marginCents: 3085,
      targetBps: null,
    });
    // costo 1053 bps: meta 1000 ⇒ ámbar (≤ +500); meta 500 ⇒ rojo
    expect(dish(buildCostRows(data({ productTargets: [{ productId: "quesarina", targetCostBps: 1000 }] })), "Nopales").light).toBe("amber");
    expect(dish(buildCostRows(data({ productTargets: [{ productId: "quesarina", targetCostBps: 500 }] })), "Nopales").light).toBe("red");
  });

  it("el precio base 0 nunca se usa: sin precio de sección no hay precio ni margen", () => {
    const d = data({ sectionPrices: [] });
    const row = dish(buildCostRows(d), "Nopales");
    expect(row).toMatchObject({ priceCents: 0, marginCents: null, costPctBps: null, light: "none", costCc: 36300 });
  });

  it("extra: fila aparte con costo al factor del extra (90 g × 320 × 0.5 = 14400 cc) y su precio", () => {
    const row = buildCostRows(data()).find((r) => r.kind === "extra")!;
    // 1000 ¢ con IVA ⇒ sin IVA 862; costo 144 ¢ ⇒ margen 718
    expect(row).toMatchObject({ guisadoName: "Nopales", priceCents: 1000, costCc: 14400, marginCents: 718 });
  });

  it("complemento: precio propio, sin escalar; puede salir margen negativo", () => {
    const row = buildCostRows(data()).find((r) => r.kind === "complement")!;
    // aguacate 60 g × 1500 = 90000 cc = 900 ¢; precio 800 ⇒ sin IVA 690 ⇒ margen −210
    expect(row).toMatchObject({ guisadoName: "Aguacate", priceCents: 800, costCc: 90000, marginCents: -210, light: "red" });
  });

  it("producto sin opciones (bebida): una fila con su precio base y su receta", () => {
    const d = data();
    d.recipes.lines.push({ productId: "agua", itemId: "queso", qtyMilli: 10000, appliesTo: "all" });
    const rows = buildCostRows(d).filter((r) => r.productId === "agua");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "dish", guisadoId: null, priceCents: 2500, costCc: 2500 });
  });

  it("producto sin receta ⇒ incompleto; productos inactivos no aparecen", () => {
    const d = data();
    d.products[1] = { ...d.products[1], active: false };
    expect(buildCostRows(d).some((r) => r.productId === "agua")).toBe(false);
    expect(buildCostRows(data()).find((r) => r.productId === "agua")).toMatchObject({ incomplete: true, noRecipe: true });
  });

  it("las líneas 'para llevar' o 'comer aquí' no entran al costo base (solo 'all')", () => {
    const d = data();
    d.recipes.lines.push({ productId: "quesarina", itemId: "queso", qtyMilli: 99000, appliesTo: "takeout" });
    expect(dish(buildCostRows(d), "Nopales").costCc).toBe(36300);
  });

  it("rowsUsingItem lista los platillos que usan un insumo", () => {
    const rows = buildCostRows(data());
    expect(rowsUsingItem(rows, "queso").map((r) => r.kind)).toEqual(["dish"]);
    expect(rowsUsingItem(rows, "nopales").map((r) => r.kind).sort()).toEqual(["dish", "extra"]);
  });
});

describe("worstAndWeighted", () => {
  const two = () => {
    const d = data();
    d.modifiers.push({ id: "m-bistec", groupId: "g-guisado", sectionId: "s-verde", name: "Bistec", priceCents: 0, sortOrder: 1, active: true });
    d.items.push(item("res", 1200));
    d.recipes.consumption.push({ modifierId: "m-bistec", itemId: "res", qtyMilli: 100000 }); // 120000 cc
    return d;
  };

  it("guisado más caro, promedio ponderado por ventas y precio sugerido al peso", () => {
    const rows = buildCostRows(two()); // nopales 36300, bistec 7500 + 120000 = 127500
    const [s] = worstAndWeighted(rows, new Map([["m-nopales", 90], ["m-bistec", 10]]));
    expect(s).toMatchObject({ sectionKey: "quesarina:s-verde", worstCostCc: 127500, worstGuisadoName: "Bistec" });
    // (36300×90 + 127500×10) ÷ 100 = 45420
    expect(s.weightedCostCc).toBe(45420);
    expect(s.usesSimpleAverage).toBe(false);
    // meta 30 %: ≥ 127500 × 11600 ÷ (3000 × 100) = 4930 ¢ ⇒ 5000 al peso; ponderado: 1756 ¢ ⇒ 1800
    expect(s.suggestedPriceCents).toBe(5000);
    expect(s.suggestedWeightedCents).toBe(1800);
    // con el precio de hoy (4000) el bistec ya no cabe en la meta; los nopales sí
    expect(s.notFitting).toEqual(["Bistec"]);
  });

  it("sin ventas ⇒ promedio simple (y se avisa)", () => {
    const [s] = worstAndWeighted(buildCostRows(two()), new Map());
    expect(s.weightedCostCc).toBe(81900); // (36300 + 127500) ÷ 2
    expect(s.usesSimpleAverage).toBe(true);
  });

  it("sin meta no hay precio sugerido; los incompletos no cuentan pero se anotan", () => {
    const d = two();
    d.settings.targetCostBps = null;
    d.items.find((i) => i.id === "res")!.lastCostCc = null;
    const [s] = worstAndWeighted(buildCostRows(d), new Map());
    expect(s).toMatchObject({ worstCostCc: 36300, incompleteCount: 1, suggestedPriceCents: null, suggestedWeightedCents: null });
  });
});
