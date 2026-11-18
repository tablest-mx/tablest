import { describe, expect, it } from "vitest";
import { displayWidth, hang, rule, twoCol, wrapText } from "@/lib/print/wrap";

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

describe("displayWidth: celdas que ocupa un texto", () => {
  it("ASCII y acentos (NFC o NFD) valen una celda por letra", () => {
    expect(displayWidth("abc")).toBe(3);
    expect(displayWidth("café")).toBe(4);
    expect(displayWidth("café")).toBe(4);
    expect(displayWidth("Jalapeño")).toBe(8);
    expect(displayWidth("q̇")).toBe(1);
  });
  it("emoji, CJK, hangul y ancho completo valen dos celdas", () => {
    expect(displayWidth("🍔")).toBe(2);
    expect(displayWidth("日本")).toBe(4);
    expect(displayWidth("ラーメン")).toBe(8);
    expect(displayWidth("한")).toBe(2);
    expect(displayWidth("Ａ")).toBe(2);
    expect(displayWidth("❤️")).toBe(2);
    expect(displayWidth("🇲🇽")).toBe(2);
    expect(displayWidth("👍🏽")).toBe(2);
    expect(displayWidth("👨‍👩‍👧")).toBe(2);
  });
  it("de ancho cero: unión, selectores de variación y espacios invisibles", () => {
    expect(displayWidth("‍")).toBe(0);
    expect(displayWidth("️")).toBe(0);
    expect(displayWidth("​")).toBe(0);
    expect(displayWidth("")).toBe(0);
    expect(displayWidth("❤")).toBe(1);
  });
});

describe("ningún renglón pasa de cols celdas", () => {
  const fits = (lines: string[], cols: number) => {
    for (const l of lines) expect(displayWidth(l), l).toBeLessThanOrEqual(cols);
  };
  it("wrapText corta palabras largas de emoji y CJK por celdas, sin partir grafemas", () => {
    expect(wrapText("🍔🍔🍔🍔🍔", 4)).toEqual(["🍔🍔", "🍔🍔", "🍔"]);
    const cjk = wrapText("日本語のメニュー名前がとても長い", 8);
    fits(cjk, 8);
    expect(cjk.join("")).toBe("日本語のメニュー名前がとても長い");
    expect(wrapText("q̇q̇q̇q̇", 2)).toEqual(["q̇q̇", "q̇q̇"]);
    const fam = wrapText("👨‍👩‍👧👨‍👩‍👧👨‍👩‍👧", 4);
    expect(fam).toEqual(["👨‍👩‍👧👨‍👩‍👧", "👨‍👩‍👧"]);
  });
  it("wrapText acomoda por celdas y entrega NFC", () => {
    expect(wrapText("Jalapeño", 8)).toEqual(["Jalapeño"]);
    const out = wrapText("Ramen 🍜 especial 🌶️🌶️ con 日本 extra", 10);
    fits(out, 10);
    expect(out.join(" ")).toBe("Ramen 🍜 especial 🌶️🌶️ con 日本 extra");
  });
  it("twoCol pega el importe al margen contando celdas", () => {
    const out = twoCol("🍔🍔 Hamburguesa doble con queso y tocino", "$120.00", 32);
    fits(out, 32);
    expect(displayWidth(out[0])).toBe(32);
    expect(out[0].endsWith("$120.00")).toBe(true);
    const cjk = twoCol("ラーメンラーメンラーメンラーメン", "$9.00", 32);
    fits(cjk, 32);
  });
  it("hang alinea la sangría por celdas", () => {
    const out = hang("  * Nota: ", "sin 🌶️ por favor, la clienta es alérgica al 唐辛子 picante", 32, "    ");
    fits(out, 32);
    const pre = hang("日本日本日本日本日本日本日本: ", "texto", 32);
    fits(pre, 32);
  });
  it("nombres largos con todo mezclado nunca pasan de 32 ni de 48", () => {
    const name = "Súper Combo Familiar 👨‍👩‍👧 con Ｐｉｚｚａ grande 🍕🍕🍕 y refresco 日本茶 café helado";
    for (const cols of [16, 32, 48]) {
      fits(wrapText(name, cols), cols);
      fits(twoCol(`2x ${name}`, "$1,234.50", cols), cols);
      fits(hang("  + ", name, cols, "    "), cols);
    }
    expect(displayWidth(rule(32))).toBe(32);
  });
});
