import { describe, expect, it } from "vitest";
import { twoCol, wrapText } from "@/lib/print/wrap";

describe("wrapText", () => {
  it("texto vacío o en blanco da una lista vacía", () => {
    expect(wrapText("", 32)).toEqual([]);
    expect(wrapText("   ", 32)).toEqual([]);
  });
  it("un texto corto queda en una línea", () => {
    expect(wrapText("Taco al pastor", 32)).toEqual(["Taco al pastor"]);
  });
  it("parte por palabras sin cortarlas si caben", () => {
    const out = wrapText("Hamburguesa especial con queso extra y tocino", 32);
    expect(out).toEqual(["Hamburguesa especial con queso", "extra y tocino"]);
  });
  it("en 48 columnas cabe más por línea", () => {
    expect(wrapText("Hamburguesa especial con queso extra y tocino", 48)).toEqual([
      "Hamburguesa especial con queso extra y tocino",
    ]);
  });
  it("una palabra más larga que cols se corta en cols", () => {
    expect(wrapText("Supercalifragilisticoespialidosisimo", 10)).toEqual([
      "Supercalif",
      "ragilistic",
      "oespialido",
      "sisimo",
    ]);
  });
  it("una palabra que cabe sola pasa a la línea siguiente en vez de cortarse", () => {
    expect(wrapText("ab cdefghij", 10)).toEqual(["ab", "cdefghij"]);
    expect(wrapText("ab Quesadilla", 8)).toEqual(["ab", "Quesadil", "la"]);
  });
  it("acentos y eñes cuentan como un carácter", () => {
    const out = wrapText("Piña colada con azúcar y canción", 12);
    for (const l of out) expect([...l].length).toBeLessThanOrEqual(12);
    expect(out.join(" ")).toBe("Piña colada con azúcar y canción");
  });
  it("colapsa espacios y saltos de línea", () => {
    expect(wrapText("uno   dos\n tres", 32)).toEqual(["uno dos tres"]);
  });
});

describe("twoCol", () => {
  it("izquierda y derecha en una línea, derecha pegada al margen", () => {
    const [l] = twoCol("Total", "$1,234.50", 32);
    expect(l).toHaveLength(32);
    expect(l.startsWith("Total")).toBe(true);
    expect(l.endsWith("$1,234.50")).toBe(true);
  });
  it("izquierda larga se ajusta; la derecha va en la primera línea", () => {
    const out = twoCol("2x Hamburguesa especial con queso extra", "$1,234.50", 32);
    expect(out.length).toBeGreaterThan(1);
    expect(out[0]).toHaveLength(32);
    expect(out[0].endsWith("$1,234.50")).toBe(true);
    for (const l of out) expect(l.length).toBeLessThanOrEqual(32);
    expect(out.join(" ").replace(/\s+/g, " ")).toContain("queso extra");
  });
  it("derecha enorme: izquierda arriba y derecha sola al margen", () => {
    const out = twoCol("Total", "$99,999,999.99 MXN extra largo", 32);
    for (const l of out) expect(l.length).toBeLessThanOrEqual(32);
    expect(out[out.length - 1].endsWith("extra largo")).toBe(true);
  });
  it("izquierda vacía deja solo la derecha al margen", () => {
    expect(twoCol("", "$5.00", 32)).toEqual([" ".repeat(27) + "$5.00"]);
  });
  it("en 48 columnas", () => {
    expect(twoCol("Subtotal", "$10.00", 48)[0]).toHaveLength(48);
  });
});
