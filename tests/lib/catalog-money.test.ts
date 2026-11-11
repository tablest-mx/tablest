import { describe, expect, it } from "vitest";
import { formatCents, parsePesosToCents } from "@/lib/catalog/money";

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
