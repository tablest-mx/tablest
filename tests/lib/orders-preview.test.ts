import { describe, expect, it } from "vitest";
import { MissingSectionPriceError } from "@/lib/catalog/pricing";
import { previewLine } from "@/lib/orders/preview";

// Quesadilla 4000 + guisado de la sección "Res" (1000) + complemento sin sección (800) = 5800.
const pricing = { baseCents: 4000, sectionPrices: { res: 1000 } };
const options = [
  { sectionId: "res", priceCents: 999 }, // su precio propio se ignora: manda el de la sección
  { sectionId: null, priceCents: 800 },
];

describe("previewLine", () => {
  it("la quesadilla del ejemplo cuesta 5800", () => {
    expect(previewLine(pricing, options, 1)).toBe(5800);
  });

  it("multiplica por la cantidad", () => {
    expect(previewLine(pricing, options, 2)).toBe(11600);
  });

  it("sin opciones es el precio base por la cantidad", () => {
    expect(previewLine(pricing, [], 3)).toBe(12000);
  });

  it("falta el precio de una sección: lanza MissingSectionPriceError", () => {
    expect(() => previewLine(pricing, [{ sectionId: "cerdo", priceCents: 0 }], 1)).toThrow(
      MissingSectionPriceError,
    );
  });
});
