import { describe, expect, it } from "vitest";
import {
  EXTRA_COPY_BPS,
  buildGaps,
  draftToLines,
  groupRole,
  parsePercentBps,
  percentText,
  potToPortionMilli,
  buildOptionSave,
  buildOverrideSave,
  buildProductSave,
  linesToDrafts,
  scaleLines,
  type LineDraft,
} from "@/lib/inventory/recipe-view";
import type { CostingData } from "@/lib/inventory/types";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (over: Partial<LineDraft>): LineDraft => ({ key: "k", itemId: id(1), qtyText: "", appliesTo: "all", pot: null, ...over });

describe("groupRole", () => {
  it("distingue Guisado, Guisado extra y Complementos por nombre", () => {
    expect(groupRole({ name: "Guisado", minSelect: 1, maxSelect: 1 }, true)).toBe("guisado");
    expect(groupRole({ name: "Guisado extra", minSelect: 0, maxSelect: 1 }, true)).toBe("extra");
    expect(groupRole({ name: "Extra de guisado", minSelect: 0, maxSelect: 2 }, false)).toBe("extra");
    expect(groupRole({ name: "Complementos", minSelect: 0, maxSelect: 3 }, false)).toBe("complemento");
    expect(groupRole({ name: "Extras", minSelect: 0, maxSelect: 3 }, false)).toBe("complemento");
  });
  it("sin pista en el nombre decide por secciones y límites", () => {
    expect(groupRole({ name: "Elige", minSelect: 1, maxSelect: 1 }, true)).toBe("guisado");
    expect(groupRole({ name: "Elige", minSelect: 0, maxSelect: 2 }, true)).toBe("extra");
    expect(groupRole({ name: "Elige", minSelect: 0, maxSelect: 2 }, false)).toBe("complemento");
  });
  it("ignora acentos y mayúsculas", () => {
    expect(groupRole({ name: "GUISADO EXTRA", minSelect: 0, maxSelect: 1 }, false)).toBe("extra");
  });
});

describe("captura por olla", () => {
  it("2 kg ÷ 25 porciones = 80 g (80000 milésimas)", () => {
    expect(potToPortionMilli("2", "25", "g")).toBe(80000);
  });
  it("litros y piezas", () => {
    expect(potToPortionMilli("1.5", "30", "ml")).toBe(50000);
    expect(potToPortionMilli("25", "50", "pza")).toBe(500);
  });
  it("redondea una sola vez, mitades hacia arriba", () => {
    expect(potToPortionMilli("1", "3", "g")).toBe(333333);
    expect(potToPortionMilli("0.001", "2", "pza")).toBe(1);
  });
  it("rechaza cero, porciones no enteras y resultados en cero", () => {
    expect(potToPortionMilli("0", "25", "g")).toBeNull();
    expect(potToPortionMilli("2", "0", "g")).toBeNull();
    expect(potToPortionMilli("2", "2.5", "g")).toBeNull();
    expect(potToPortionMilli("2", "", "g")).toBeNull();
    expect(potToPortionMilli("0.001", "3", "pza")).toBeNull();
  });
});

describe("draftToLines", () => {
  const units = new Map([
    [id(1), "g" as const],
    [id(2), "pza" as const],
  ]);
  it("convierte texto a milésimas y por olla a lo mismo que escribirlo", () => {
    const r = draftToLines(
      [
        row({ key: "a", qtyText: "0.4" }),
        row({ key: "b", itemId: id(2), qtyText: "1.5", appliesTo: "takeout" }),
        row({ key: "c", itemId: id(1), appliesTo: "dine_in", pot: { potText: "2", portionsText: "25" } }),
      ],
      units,
    );
    expect(r).toEqual({
      ok: true,
      lines: [
        { itemId: id(1), qtyMilli: 400, appliesTo: "all" },
        { itemId: id(2), qtyMilli: 1500, appliesTo: "takeout" },
        { itemId: id(1), qtyMilli: 80000, appliesTo: "dine_in" },
      ],
    });
  });
  it("no guarda cantidades <= 0 ni vacías con insumo", () => {
    expect(draftToLines([row({ key: "a", qtyText: "0" })], units)).toEqual({ ok: false, invalid: ["a"] });
    expect(draftToLines([row({ key: "a", qtyText: "-1" })], units)).toEqual({ ok: false, invalid: ["a"] });
    expect(draftToLines([row({ key: "a", qtyText: "" })], units)).toEqual({ ok: false, invalid: ["a"] });
    expect(draftToLines([row({ key: "a", itemId: "", qtyText: "5" })], units)).toEqual({ ok: false, invalid: ["a"] });
  });
  it("las filas totalmente vacías se omiten", () => {
    expect(draftToLines([row({ itemId: "", qtyText: "" })], units)).toEqual({ ok: true, lines: [] });
  });
  it("marca duplicados (mismo insumo y applies_to)", () => {
    const r = draftToLines([row({ key: "a", qtyText: "1" }), row({ key: "b", qtyText: "2" })], units);
    expect(r).toEqual({ ok: false, invalid: ["a", "b"] });
    expect(draftToLines([row({ key: "a", qtyText: "1" }), row({ key: "b", qtyText: "2", appliesTo: "takeout" })], units).ok).toBe(true);
  });
});

describe("scaleLines (ayudante guisado → extra)", () => {
  it("copia al 50 % y no altera el original", () => {
    const original = [
      { itemId: id(1), qtyMilli: 90000 },
      { itemId: id(2), qtyMilli: 1001 },
    ];
    const snapshot = JSON.parse(JSON.stringify(original));
    const copy = scaleLines(original, EXTRA_COPY_BPS);
    expect(EXTRA_COPY_BPS).toBe(5000);
    expect(copy).toEqual([
      { itemId: id(1), qtyMilli: 45000 },
      { itemId: id(2), qtyMilli: 501 },
    ]);
    expect(original).toEqual(snapshot);
    expect(copy).not.toBe(original);
  });
  it("nunca deja una cantidad en cero", () => {
    expect(scaleLines([{ itemId: id(1), qtyMilli: 1 }], 5000)).toEqual([{ itemId: id(1), qtyMilli: 1 }]);
  });
});

describe("porcentaje", () => {
  it("lee % y guarda bps", () => {
    expect(parsePercentBps("150")).toBe(15000);
    expect(parsePercentBps("50,5")).toBe(5050);
    expect(parsePercentBps("100")).toBe(10000);
    expect(parsePercentBps("5")).toBeNull();
    expect(parsePercentBps("1001")).toBeNull();
    expect(parsePercentBps("abc")).toBeNull();
    expect(parsePercentBps("-50")).toBeNull();
  });
  it("muestra bps como %", () => {
    expect(percentText(15000)).toBe("150");
    expect(percentText(7550)).toBe("75.5");
  });
});

describe("buildGaps", () => {
  const base = (): Pick<CostingData, "products" | "groups" | "sections" | "modifiers" | "productGroups" | "recipes"> => ({
    products: [
      { id: id(10), name: "Quesarina", categoryId: id(99), active: true, basePriceCents: 0, taxBps: 0 },
      { id: id(11), name: "Agua", categoryId: id(99), active: true, basePriceCents: 2000, taxBps: 0 },
      { id: id(12), name: "Viejo", categoryId: id(99), active: false, basePriceCents: 100, taxBps: 0 },
    ],
    groups: [
      { id: id(20), name: "Guisado", minSelect: 1, maxSelect: 1, sortOrder: 0, active: true },
      { id: id(21), name: "Complementos", minSelect: 0, maxSelect: 2, sortOrder: 1, active: true },
      { id: id(22), name: "Sin usar", minSelect: 0, maxSelect: 1, sortOrder: 2, active: true },
    ],
    sections: [{ id: id(30), groupId: id(20), name: "Verde", sortOrder: 0 }],
    modifiers: [
      { id: id(40), groupId: id(20), sectionId: id(30), name: "Nopales", priceCents: 0, sortOrder: 0, active: true },
      { id: id(41), groupId: id(20), sectionId: id(30), name: "Rajas", priceCents: 0, sortOrder: 1, active: true },
      { id: id(42), groupId: id(21), sectionId: null, name: "Aguacate", priceCents: 1500, sortOrder: 0, active: true },
      { id: id(43), groupId: id(20), sectionId: id(30), name: "Descontinuado", priceCents: 0, sortOrder: 2, active: false },
      { id: id(44), groupId: id(22), sectionId: null, name: "Huérfana", priceCents: 0, sortOrder: 0, active: true },
    ],
    productGroups: [
      { productId: id(10), groupId: id(20), sortOrder: 0 },
      { productId: id(10), groupId: id(21), sortOrder: 1 },
    ],
    recipes: {
      lines: [{ productId: id(10), itemId: id(1), qtyMilli: 1000, appliesTo: "all" }],
      consumption: [{ modifierId: id(40), itemId: id(1), qtyMilli: 90000 }],
      portions: [],
      overrides: [],
    },
  });
  it("lista productos activos sin receta y opciones activas sin consumo", () => {
    const g = buildGaps(base());
    expect(g.products.map((p) => p.name)).toEqual(["Agua"]);
    expect(g.options.map((o) => [o.name, o.role])).toEqual([
      ["Rajas", "guisado"],
      ["Aguacate", "complemento"],
    ]);
  });
  it("sin huecos devuelve listas vacías", () => {
    const d = base();
    d.recipes.lines.push({ productId: id(11), itemId: id(1), qtyMilli: 1, appliesTo: "all" });
    d.recipes.consumption.push({ modifierId: id(41), itemId: id(1), qtyMilli: 1 }, { modifierId: id(42), itemId: id(1), qtyMilli: 1 });
    expect(buildGaps(d)).toEqual({ products: [], options: [] });
  });
});

describe("armado de lo que se guarda", () => {
  const units = new Map([[id(1), "g" as const]]);
  const pot = row({ key: "p", pot: { potText: "2", portionsText: "25" } });
  it("opción por olla: 80000 milésimas, sin appliesTo", () => {
    expect(buildOptionSave(id(40), [pot], units)).toEqual({
      ok: true,
      input: { scope: "option", modifierId: id(40), lines: [{ itemId: id(1), qtyMilli: 80000 }] },
    });
  });
  it("una opción no admite el mismo insumo dos veces", () => {
    const r = buildOptionSave(id(40), [row({ key: "a", qtyText: "1" }), row({ key: "b", qtyText: "2", appliesTo: "takeout" })], units);
    expect(r).toEqual({ ok: false, invalidLines: ["a", "b"], invalidPortions: [] });
  });
  it("reemplazo por (producto, opción)", () => {
    expect(buildOverrideSave(id(10), id(40), [row({ qtyText: "30" })], units)).toEqual({
      ok: true,
      input: { scope: "override", productId: id(10), modifierId: id(40), lines: [{ itemId: id(1), qtyMilli: 30000 }] },
    });
  });
  it("producto: líneas con appliesTo y factores en bps; 100 % no se guarda y los grupos ajenos se conservan", () => {
    const r = buildProductSave({
      productId: id(10),
      drafts: [row({ key: "a", qtyText: "1", appliesTo: "takeout" })],
      units,
      portionTexts: [
        { groupId: id(20), text: "150" },
        { groupId: id(21), text: "100" },
      ],
      keep: [{ productId: id(10), groupId: id(77), factorBps: 12000 }],
    });
    expect(r).toEqual({
      ok: true,
      input: {
        scope: "product",
        productId: id(10),
        lines: [{ itemId: id(1), qtyMilli: 1000, appliesTo: "takeout" }],
        portions: [
          { groupId: id(77), factorBps: 12000 },
          { groupId: id(20), factorBps: 15000 },
        ],
      },
    });
  });
  it("devuelve qué filas y qué porciones están mal", () => {
    expect(
      buildProductSave({ productId: id(10), drafts: [row({ key: "a", qtyText: "0" })], units, portionTexts: [{ groupId: id(20), text: "x" }], keep: [] }),
    ).toEqual({ ok: false, invalidLines: ["a"], invalidPortions: [id(20)] });
  });
  it("lo armado pasa el validador del servidor", async () => {
    const { parseRecipeInput } = await import("@/lib/inventory/validate");
    const r = buildProductSave({ productId: id(10), drafts: [row({ qtyText: "1" })], units, portionTexts: [{ groupId: id(20), text: "150" }], keep: [] });
    expect(r.ok && parseRecipeInput(r.input)).toBeTruthy();
  });
  it("linesToDrafts muestra g/ml/pza normales", () => {
    expect(linesToDrafts([{ itemId: id(1), qtyMilli: 400, appliesTo: "dine_in" }])).toEqual([
      { key: `${id(1)}|dine_in`, itemId: id(1), qtyText: "0.4", appliesTo: "dine_in", pot: null },
    ]);
  });
});
