import { describe, expect, it } from "vitest";
import { changeBps, isRise } from "@/lib/inventory/price-change";

describe("changeBps", () => {
  it("320 → 378 cc sube 18.13 % (1813 bps, mitad hacia arriba de 1812.5)", () => {
    expect(changeBps(320, 378)).toBe(1813);
  });

  it("null si no hay precio previo (o es 0: no se divide entre cero)", () => {
    expect(changeBps(null, 378)).toBeNull();
    expect(changeBps(0, 378)).toBeNull();
    expect(changeBps(-5, 378)).toBeNull();
  });

  it("sin cambio es 0; el doble es 10000", () => {
    expect(changeBps(320, 320)).toBe(0);
    expect(changeBps(100, 200)).toBe(10000);
    expect(changeBps(100, 150)).toBe(5000);
  });

  it("una baja es negativa", () => {
    expect(changeBps(378, 320)).toBe(-1534); // -1534.39
    expect(changeBps(100, 50)).toBe(-5000);
  });

  it("mitades hacia arriba (hacia +∞), igual que _inventory_change_bps en la base", () => {
    expect(changeBps(20_000, 20_001)).toBe(1); // 0.5
    expect(changeBps(20_000, 19_999)).toBe(0); // -0.5 → 0 (y no -0)
    expect(changeBps(320, 262)).toBe(-1812); // -1812.5 → -1812, no -1813
    expect(changeBps(3, 4)).toBe(3333); // 3333.33
    expect(changeBps(3, 5)).toBe(6667); // 6666.67
  });

  it("es exacto con costos enormes (producto intermedio mayor a 2^53)", () => {
    // (next − prev) × 10000 = 9e15 × 1e4 = 9e19 no cabe en un entero seguro
    expect(changeBps(9_000_000_000_000_000, 9_000_000_000_000_001)).toBe(0);
    expect(changeBps(1_000_000_000_000_000, 2_000_000_000_000_000)).toBe(10000);
  });

  it("lanza RangeError con costos que no son enteros", () => {
    expect(() => changeBps(320.5, 378)).toThrow(RangeError);
    expect(() => changeBps(320, Number.NaN)).toThrow(RangeError);
    expect(() => changeBps(320, 378.2)).toThrow(RangeError);
  });
});

describe("isRise", () => {
  it("1813 bps con umbral de 10 % es alza", () => {
    expect(isRise(1813, 1000)).toBe(true);
  });

  it("el umbral es inclusivo: justo 10 % con umbral de 10 % avisa", () => {
    expect(isRise(1000, 1000)).toBe(true);
    expect(isRise(999, 1000)).toBe(false);
  });

  it("sin variación, baja o sin precio previo no es alza", () => {
    expect(isRise(null, 1000)).toBe(false);
    expect(isRise(0, 1000)).toBe(false);
    expect(isRise(-1534, 1000)).toBe(false);
  });

  it("una variación nula no es alza ni con umbral 0 (alza = estrictamente positiva)", () => {
    expect(isRise(0, 0)).toBe(false);
    expect(isRise(1, 0)).toBe(true);
  });

  it("valores que no son números nunca son alza", () => {
    expect(isRise(Number.NaN, 1000)).toBe(false);
    expect(isRise(1813, Number.NaN)).toBe(false);
  });
});
