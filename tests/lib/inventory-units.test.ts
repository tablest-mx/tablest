import { describe, expect, it } from "vitest";
import { MILLI, costPerBaseCc, costPerBaseCcFromMilli, formatQty, parseQty } from "@/lib/inventory/units";

describe("MILLI", () => {
  it("1 unidad base = 1000 milésimas", () => {
    expect(MILLI).toBe(1000);
  });
});

describe("parseQty", () => {
  it.each([
    ["1.5", 1500],
    ["0.4", 400],
    ["1", 1000],
    ["80", 80000],
    ["0.001", 1],
    ["12.345", 12345],
    ["  2  ", 2000],
    ["007", 7000],
    ["0,5", 500], // la coma es separador decimal con 1 o 2 decimales, como en los precios
    ["1,25", 1250],
    ["999999999.999", 999999999999], // tope: 9 dígitos enteros
  ])("acepta %j como %i milésimas", (input, milli) => {
    expect(parseQty(input)).toBe(milli);
  });

  it.each([
    "", "   ", "0", "0.0", "0.000", "0,00",
    "1.0005", // más de 3 decimales
    "0.0001",
    "-1", "-0.5", "+1", "1e3", "NaN", "Infinity", "abc",
    ".5", "5.", "1.2.3", "1 000", "1,234", // "1,234" es ambiguo: no se adivina
    "1000000000", // 10 dígitos enteros: fuera del tope
  ])("rechaza %j", (input) => {
    expect(parseQty(input)).toBeNull();
  });
});

describe("formatQty", () => {
  it.each([
    [1500, "1.5"],
    [400, "0.4"],
    [1000, "1"],
    [80000, "80"],
    [1, "0.001"],
    [12345, "12.345"],
    [1010, "1.01"],
    [0, "0"],
    [-1500, "-1.5"],
  ])("%i milésimas se muestra como %j", (milli, text) => {
    expect(formatQty(milli)).toBe(text);
  });

  it("es el inverso de parseQty", () => {
    for (const milli of [1, 9, 10, 99, 100, 400, 999, 1000, 1500, 80000, 123456, 999999999999]) {
      expect(parseQty(formatQty(milli))).toBe(milli);
    }
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])("rechaza %s (no es un entero seguro)", (milli) => {
    expect(() => formatQty(milli)).toThrow(RangeError);
  });
});

describe("costPerBaseCc", () => {
  it("1 kg de nopales a $32 = 320 cc por gramo", () => {
    expect(costPerBaseCc(3200, 1, 1000)).toBe(320);
  });

  it("la cantidad de presentaciones divide el costo total", () => {
    expect(costPerBaseCc(6400, 2, 1000)).toBe(320);
    expect(costPerBaseCc(4800, 1.5, 1000)).toBe(320); // 1.5 kg a $48
  });

  it("no pierde exactitud con decimales binarios (1.1 × 1000 ≠ 1100 en flotante)", () => {
    expect(costPerBaseCc(3520, 1.1, 1000)).toBe(320);
    expect(costPerBaseCc(2310, 2.1, 1000)).toBe(110);
  });

  it("redondea mitades hacia arriba, una sola vez", () => {
    expect(costPerBaseCc(1, 1, 8)).toBe(13); // 12.5
    expect(costPerBaseCc(3, 1, 8)).toBe(38); // 37.5
    expect(costPerBaseCc(1, 1, 3)).toBe(33); // 33.33
    expect(costPerBaseCc(2, 1, 3)).toBe(67); // 66.67
  });

  it("caja de 24 piezas a $96 = 400 cc por pieza", () => {
    expect(costPerBaseCc(9600, 1, 24)).toBe(40000);
  });

  it("un costo menor a media centésima de centavo sale 0 (el que llama debe rechazarlo)", () => {
    expect(costPerBaseCc(1, 1, 1_000_000)).toBe(0); // 0.0001 cc
    expect(costPerBaseCc(1, 1, 201)).toBe(0); // 0.4975 cc
    expect(costPerBaseCc(1, 1, 200)).toBe(1); // 0.5 cc, mitad hacia arriba
  });

  it("es exacto con productos intermedios mayores a 2^53", () => {
    // 9e12 centavos × 100 × 1000 = 9e17 > 2^53: en flotante ya perdería dígitos; el resultado
    // (9e14) sí cabe en un entero seguro.
    expect(costPerBaseCc(9_000_000_000_001, 1, 1)).toBe(900_000_000_000_100);
  });

  it.each([
    ["costo negativo", () => costPerBaseCc(-1, 1, 1000)],
    ["costo no entero", () => costPerBaseCc(32.5, 1, 1000)],
    ["cantidad cero", () => costPerBaseCc(3200, 0, 1000)],
    ["cantidad negativa", () => costPerBaseCc(3200, -1, 1000)],
    ["cantidad con más de 3 decimales", () => costPerBaseCc(3200, 1.0005, 1000)],
    ["cantidad no finita", () => costPerBaseCc(3200, Number.NaN, 1000)],
    ["factor cero (división entre cero)", () => costPerBaseCc(3200, 1, 0)],
    ["factor negativo", () => costPerBaseCc(3200, 1, -1000)],
    ["factor no entero", () => costPerBaseCc(3200, 1, 1000.5)],
    ["resultado fuera de Number.MAX_SAFE_INTEGER", () => costPerBaseCc(Number.MAX_SAFE_INTEGER, 1, 1)],
  ])("lanza RangeError con %s", (_name, call) => {
    expect(call).toThrow(RangeError);
  });
});

describe("costPerBaseCcFromMilli (núcleo entero)", () => {
  it("1 kg (1000 milésimas de presentación) a $32 = 320 cc", () => {
    expect(costPerBaseCcFromMilli(3200, 1000, 1000)).toBe(320);
  });

  it("1.5 presentaciones = 1500 milésimas", () => {
    expect(costPerBaseCcFromMilli(4800, 1500, 1000)).toBe(320);
    expect(costPerBaseCcFromMilli(3520, 1100, 1000)).toBe(320);
  });

  it("coincide con costPerBaseCc", () => {
    expect(costPerBaseCcFromMilli(1, 1000, 8)).toBe(costPerBaseCc(1, 1, 8));
  });

  it.each([
    ["milésimas cero", () => costPerBaseCcFromMilli(3200, 0, 1000)],
    ["milésimas no enteras", () => costPerBaseCcFromMilli(3200, 1000.5, 1000)],
    ["factor cero", () => costPerBaseCcFromMilli(3200, 1000, 0)],
    ["costo negativo", () => costPerBaseCcFromMilli(-1, 1000, 1000)],
  ])("lanza RangeError con %s", (_name, call) => {
    expect(call).toThrow(RangeError);
  });
});
