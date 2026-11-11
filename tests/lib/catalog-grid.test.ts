import { describe, expect, it } from "vitest";
import {
  buildPriceGrid,
  filterProducts,
  gridToPayload,
  groupByCategory,
  priceLabel,
} from "@/lib/catalog/product-ui";

const sections = [
  { id: "s2", group_id: "g", name: "Rojo", sort_order: 2 },
  { id: "s1", group_id: "g", name: "Verde", sort_order: 1 },
  { id: "s3", group_id: "g", name: "Mole", sort_order: 3 },
];

describe("buildPriceGrid", () => {
  it("ordena por sort_order, null/vacío si falta precio", () => {
    const rows = buildPriceGrid(sections, [{ section_id: "s2", price_cents: 4050 }]);
    expect(rows.map((r) => r.sectionId)).toEqual(["s1", "s2", "s3"]);
    expect(rows.map((r) => r.cents)).toEqual([null, 4050, null]);
    expect(rows.map((r) => r.text)).toEqual(["", "40.50", ""]);
  });
});

describe("gridToPayload", () => {
  const rows = (texts: string[]) =>
    buildPriceGrid(sections, []).map((r, i) => ({ ...r, text: texts[i] }));
  it("acepta 55, 55.5 y 55,50; omite vacías", () => {
    const r = gridToPayload(rows(["55", "55.5", ""]));
    expect(r).toEqual({
      ok: true,
      prices: [
        { groupId: "g", sectionId: "s1", priceCents: 5500 },
        { groupId: "g", sectionId: "s2", priceCents: 5550 },
      ],
    });
    expect(gridToPayload(rows(["55,50", "", ""]))).toMatchObject({ ok: true });
  });
  it("rechaza celdas inválidas y dice cuáles", () => {
    expect(gridToPayload(rows(["-5", "1e3", "10"]))).toEqual({ ok: false, invalid: ["s1", "s2"] });
    expect(gridToPayload(rows(["abc", "", ""]))).toEqual({ ok: false, invalid: ["s1"] });
  });
});

describe("lista de productos", () => {
  const ps = [
    { name: "Quesadilla", categoryId: "c2" },
    { name: "Café", categoryId: "c1" },
    { name: "Cafetera", categoryId: "c2" },
  ];
  it("filtra sin importar mayúsculas ni acentos", () => {
    expect(filterProducts(ps, "CAFE").map((p) => p.name)).toEqual(["Café", "Cafetera"]);
    expect(filterProducts(ps, "  ")).toHaveLength(3);
    expect(filterProducts(ps, "zzz")).toEqual([]);
  });
  it("agrupa por categoría en su orden y omite las vacías", () => {
    const g = groupByCategory(ps, [{ id: "c1" }, { id: "c0" }, { id: "c2" }]);
    expect(g.map((x) => [x.category.id, x.products.length])).toEqual([["c1", 1], ["c2", 2]]);
  });
  it("etiqueta de precio: base, único, rango o nada", () => {
    expect(priceLabel(5000, [100])).toEqual({ kind: "fixed", cents: 5000 });
    expect(priceLabel(0, [4000, 4000])).toEqual({ kind: "fixed", cents: 4000 });
    expect(priceLabel(0, [5000, 4000])).toEqual({ kind: "range", min: 4000, max: 5000 });
    expect(priceLabel(0, [])).toEqual({ kind: "none" });
  });
});

import { fetchAllPages, groupsNotice, missingOf, sectionLabels } from "@/lib/catalog/product-ui";

describe("helpers de la corrección 1", () => {
  it("groupsNotice avisa cuando se desactivó", () => {
    expect(groupsNotice({ groupIds: ["a"], deactivated: true })).toBe("deactivated");
    expect(groupsNotice({ groupIds: [], deactivated: false })).toBe("saved");
  });
  it("missingOf extrae solo ids de texto", () => {
    expect(missingOf({ ok: false, missing: ["a", 3, "b"] })).toEqual(["a", "b"]);
    expect(missingOf({ ok: false })).toEqual([]);
    expect(missingOf({ missing: "x" })).toEqual([]);
  });
  it("sectionLabels nunca deja un id crudo", () => {
    expect(sectionLabels(["s1", "zz"], { s1: "Verde" }, "?")).toEqual(["Verde", "?"]);
  });
  it("fetchAllPages recorre páginas hasta una incompleta y propaga el error", async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => i);
    const calls: number[] = [];
    const page = async (from: number, to: number) => {
      calls.push(from);
      return { data: rows.slice(from, to + 1), error: null };
    };
    const r = await fetchAllPages(page, 1000);
    expect(r.ok && r.data.length).toBe(2500);
    expect(calls).toEqual([0, 1000, 2000]);
    const bad = await fetchAllPages(async () => ({ data: null, error: { message: "x" } }), 1000);
    expect(bad.ok).toBe(false);
  });
});
