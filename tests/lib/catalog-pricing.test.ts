import { describe, expect, it } from "vitest";
import { MissingSectionPriceError, optionPrice, priceLine } from "@/lib/catalog/pricing";

describe("precio de línea", () => {
  it("quesadilla verde $40 + guisado extra $10 + crema $8 = 5800", () => {
    const pricing = { baseCents: 0, sectionPrices: { verde: 4000, extraVerde: 1000 } };
    const total = priceLine(pricing, [
      { sectionId: "verde", priceCents: 0 },
      { sectionId: "extraVerde", priceCents: 0 },
      { sectionId: null, priceCents: 800 },
    ]);
    expect(total).toBe(5800);
  });

  it("pambazo sección negra $75 = 7500", () => {
    const pricing = { baseCents: 0, sectionPrices: { negra: 7500 } };
    expect(priceLine(pricing, [{ sectionId: "negra", priceCents: 0 }])).toBe(7500);
  });

  it("bebida sin opciones = base", () => {
    expect(priceLine({ baseCents: 3500, sectionPrices: {} }, [])).toBe(3500);
  });

  it("ignora priceCents de una opción con sección", () => {
    const pricing = { baseCents: 0, sectionPrices: { verde: 4000 } };
    expect(optionPrice({ sectionId: "verde", priceCents: 999 }, pricing)).toBe(4000);
  });

  it("opción sin sección usa su propio precio", () => {
    expect(optionPrice({ sectionId: null, priceCents: 800 }, { baseCents: 0, sectionPrices: {} })).toBe(800);
  });

  it("sin precio de sección lanza MissingSectionPriceError", () => {
    const pricing = { baseCents: 0, sectionPrices: { verde: 4000 } };
    let caught: unknown;
    try {
      priceLine(pricing, [{ sectionId: "roja", priceCents: 0 }]);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(MissingSectionPriceError);
    expect((caught as MissingSectionPriceError).sectionId).toBe("roja");
  });
});

describe("precio de línea: casos límite", () => {
  it("un sectionId como 'constructor' o '__proto__' sin precio lanza MissingSectionPriceError", () => {
    for (const sectionId of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(() =>
        priceLine({ baseCents: 0, sectionPrices: {} }, [{ sectionId, priceCents: 0 }]),
      ).toThrow(MissingSectionPriceError);
    }
  });

  it("base distinta de cero más opciones: 3500 + 800 = 4300", () => {
    expect(
      priceLine({ baseCents: 3500, sectionPrices: {} }, [{ sectionId: null, priceCents: 800 }]),
    ).toBe(4300);
  });
});
