import { describe, expect, it } from "vitest";
import { bpsToPercent, percentToBps } from "@/lib/catalog/tax-rate";
import { catalogSetupSteps, setupComplete } from "@/lib/catalog/setup-steps";
import { catalogTabs } from "@/lib/catalog/tabs";

describe("percentToBps / bpsToPercent", () => {
  it("convierte sin decimales flotantes", () => {
    expect(percentToBps("16")).toBe(1600);
    expect(percentToBps("8.25")).toBe(825);
    expect(percentToBps("8,5")).toBe(850);
    expect(percentToBps(" 0 ")).toBe(0);
    expect(percentToBps("100")).toBe(10000);
    expect(percentToBps("0.07")).toBe(7);
  });
  it("rechaza lo inválido", () => {
    for (const bad of ["", "abc", "-1", "100.01", "101", "1.234", "1e2", "16%", ".5", "1.", "1,2,3"]) {
      expect(percentToBps(bad), bad).toBeNull();
    }
    expect(percentToBps(16 as unknown as string)).toBeNull();
  });
  it("ida y vuelta", () => {
    expect(bpsToPercent(1600)).toBe("16");
    expect(bpsToPercent(825)).toBe("8.25");
    expect(bpsToPercent(850)).toBe("8.5");
    expect(bpsToPercent(0)).toBe("0");
    expect(bpsToPercent(7)).toBe("0.07");
    for (let b = 0; b <= 10000; b += 1) expect(percentToBps(bpsToPercent(b))).toBe(b);
  });
});

describe("catalogSetupSteps", () => {
  it("catálogo vacío: nada hecho", () => {
    const s = catalogSetupSteps({ categories: 0, groups: 0, products: 0, promotions: 0 });
    expect(s.map((x) => [x.key, x.done])).toEqual([
      ["categories", false],
      ["options", false],
      ["products", false],
      ["promotions", false],
    ]);
    expect(setupComplete(s)).toBe(false);
  });
  it("hecho según conteos; opcionales no bloquean", () => {
    const s = catalogSetupSteps({ categories: 2, groups: 0, products: 5, promotions: 0 });
    expect(s.find((x) => x.key === "categories")!.done).toBe(true);
    expect(s.find((x) => x.key === "options")!.optional).toBe(true);
    expect(setupComplete(s)).toBe(true);
  });
  it("marca listas solo las rutas con pantalla", () => {
    const s = catalogSetupSteps({ categories: 0, groups: 0, products: 0, promotions: 0 }, ["/catalog/categories"]);
    expect(s.map((x) => x.ready)).toEqual([true, false, false, false]);
  });
});

describe("catalogTabs", () => {
  it("seis pestañas en orden; todas tienen pantalla", () => {
    const t = catalogTabs();
    expect(t.map((x) => x.key)).toEqual(["products", "categories", "options", "taxes", "promotions", "tables"]);
    expect(t.filter((x) => x.ready).map((x) => x.key)).toEqual(["products", "categories", "options", "taxes", "promotions", "tables"]);
  });
});
