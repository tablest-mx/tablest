import { describe, expect, it } from "vitest";
import { stockStatus, suggestedBuyMilli, valueCc, weightedAvgCc, WASTE_REASONS } from "@/lib/inventory/stock";
import { shoppingListText, totalValueCc } from "@/lib/inventory/stock-view";

describe("weightedAvgCc", () => {
  it("promedio ponderado half-up: 2000 milli a 300 cc + compra de 1000 milli por 400 cc = 333", () => {
    expect(weightedAvgCc(2000, 300, 1000, 400)).toBe(333);
  });
  it("mitades hacia arriba", () => {
    // (1000*1 + 1000*2) / 2000 = 1.5 -> 2 (compra: 1000 milli, total 2 cc)
    expect(weightedAvgCc(1000, 1, 1000, 2)).toBe(2);
  });
  it("existencia <= 0 o promedio nulo: el costo de la compra", () => {
    expect(weightedAvgCc(0, 300, 1000, 400)).toBe(400);
    expect(weightedAvgCc(-500, 300, 1000, 400)).toBe(400);
    expect(weightedAvgCc(2000, null, 1000, 400)).toBe(400);
    expect(weightedAvgCc(2000, null, 2000, 700)).toBe(350);
  });
  it("enteros grandes sin perder exactitud", () => {
    expect(weightedAvgCc(900_000_000_000, 1_000_000, 1000, 1_000_000)).toBe(1_000_000);
  });
  it("compra de cantidad no positiva lanza", () => {
    expect(() => weightedAvgCc(1, 1, 0, 1)).toThrow(RangeError);
  });
});

describe("stockStatus", () => {
  it("negativo, bajo y normal", () => {
    expect(stockStatus(-1, 100)).toBe("negative");
    expect(stockStatus(-1, null)).toBe("negative");
    expect(stockStatus(99, 100)).toBe("low"); // estricto: igual que la base (qty < mínimo)
    expect(stockStatus(100, 100)).toBe("ok");
    expect(stockStatus(0, 100)).toBe("low");
    expect(stockStatus(101, 100)).toBe("ok");
    expect(stockStatus(0, null)).toBe("ok");
  });
});

describe("suggestedBuyMilli", () => {
  it("par menos existencia si está bajo el mínimo", () => {
    expect(suggestedBuyMilli(500, 1000, 3000)).toBe(2500);
  });
  it("0 si no está bajo mínimo, sin mínimo o sin par", () => {
    expect(suggestedBuyMilli(1500, 1000, 3000)).toBe(0);
    expect(suggestedBuyMilli(500, null, 3000)).toBe(0);
    expect(suggestedBuyMilli(500, 1000, null)).toBe(0);
    expect(suggestedBuyMilli(500, 1000, 400)).toBe(0);
  });
  it("existencia negativa pide par + faltante", () => {
    expect(suggestedBuyMilli(-200, 1000, 3000)).toBe(3200);
  });
});

describe("valueCc", () => {
  it("existencia x promedio / 1000 half-up; null sin promedio", () => {
    expect(valueCc(2500, 300)).toBe(750);
    expect(valueCc(1, 500)).toBe(1);
    expect(valueCc(1, 499)).toBe(0);
    expect(valueCc(2000, null)).toBeNull();
  });
  it("existencia negativa vale 0 (no resta valor)", () => {
    expect(valueCc(-2000, 300)).toBe(0);
  });
});

describe("motivos de merma", () => {
  it("son los cinco de cocina", () => {
    expect([...WASTE_REASONS]).toEqual(["se_quemo", "se_cayo", "caduco", "sobro_guisado", "error"]);
  });
});

describe("stock-view", () => {
  const rows = [
    { itemId: "a", name: "Nopales", unit: "g" as const, qtyMilli: 500, minMilli: 1000, parMilli: 3000, valueCc: 150 },
    { itemId: "b", name: "Queso", unit: "g" as const, qtyMilli: 5000, minMilli: 1000, parMilli: 3000, valueCc: 850 },
    { itemId: "c", name: "Sin costo", unit: "pza" as const, qtyMilli: 5000, minMilli: null, parMilli: null, valueCc: null },
  ];
  it("valor total ignora los nulos", () => {
    expect(totalValueCc(rows)).toBe(1000);
  });
  it("lista de compras en texto para WhatsApp", () => {
    expect(shoppingListText([{ itemId: "a", name: "Nopales", buyMilli: 2500, unitLabel: "g" }])).toBe("Lista de compras\n- Nopales: 2.5 g");
    expect(shoppingListText([])).toBe("");
  });
});
