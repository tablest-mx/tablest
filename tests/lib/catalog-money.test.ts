import { describe, expect, it } from "vitest";
import { formatCents, hasCents, parsePesosToCents } from "@/lib/catalog/money";

describe("parsePesosToCents", () => {
  it.each([
    ["55", 5500],
    ["55.5", 5550],
    ["55.50", 5550],
    ["55,50", 5550],
    ["  55.5  ", 5550],
    ["0", 0],
    ["0.00", 0],
    ["0.05", 5],
    ["9999999.99", 999999999],
  ])("acepta %j", (input, cents) => {
    expect(parsePesosToCents(input)).toBe(cents);
  });

  it.each([
    "", "   ", "-5", "-0", "1e3", "55.555", "1,234.50", "1.234,50", "1,234", "abc", "55.", ".5",
    "5 5", "+5", "10000000", "9999999.991", "NaN", "Infinity",
  ])("rechaza %j", (input) => {
    expect(parsePesosToCents(input)).toBeNull();
  });
});

describe("formatCents", () => {
  it("da formato de pesos mexicanos", () => {
    expect(formatCents(5800, "es")).toBe("$58.00");
    expect(formatCents(123456, "en")).toBe("MX$1,234.56");
  });
  it("rechaza no enteros", () => {
    expect(() => formatCents(10.5, "es")).toThrow(RangeError);
    expect(() => formatCents(NaN, "en")).toThrow(RangeError);
  });
});

describe("parsePesosToCents: casos límite", () => {
  it("no tiene errores de punto flotante", () => {
    expect(parsePesosToCents("0.29")).toBe(29);
    expect(parsePesosToCents("4.35")).toBe(435);
    expect(parsePesosToCents("1.15")).toBe(115);
    expect(parsePesosToCents("19.99")).toBe(1999);
  });

  it("la coma es separador decimal", () => {
    expect(parsePesosToCents("55,5")).toBe(5550);
  });

  it("rechaza dígitos que no son ASCII (árabe-índicos)", () => {
    expect(parsePesosToCents("٣٥")).toBeNull();
  });

  it("rechaza una cadena de 400 dígitos", () => {
    expect(parsePesosToCents("9".repeat(400))).toBeNull();
  });

  it("acepta ceros a la izquierda (comportamiento documentado): '007' = 700", () => {
    expect(parsePesosToCents("007")).toBe(700);
  });
});

describe("formatCents: casos límite", () => {
  it("formatea 0 y el máximo", () => {
    expect(formatCents(0, "en")).toBe("MX$0.00");
    expect(formatCents(999_999_999, "en")).toBe("MX$9,999,999.99");
  });

  it("un valor negativo se formatea con signo (comportamiento documentado, no lanza)", () => {
    expect(formatCents(-500, "en")).toContain("5.00");
    expect(formatCents(-500, "en")).toMatch(/^-/);
  });
});

describe("hasCents", () => {
  it("0 es un importe; nulo e indefinido no (no llegan a formatCents)", () => {
    expect(hasCents(0)).toBe(true);
    expect(hasCents(2350)).toBe(true);
    expect(hasCents(null)).toBe(false);
    expect(hasCents(undefined)).toBe(false);
  });
});
