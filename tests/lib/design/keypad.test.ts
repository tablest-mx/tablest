import { describe, expect, it } from "vitest";
import { parsePesosToCents } from "@/lib/catalog/money";
import { nextText, parseAmountText, pressKey, quickAmounts } from "@/lib/design/keypad";

describe("pressKey", () => {
  it("agrega dígitos", () => expect(pressKey("12", "3", 6)).toBe("123"));
  it("respeta el máximo de caracteres", () => expect(pressKey("1234", "5", 4)).toBe("1234"));
  it("acepta un solo punto decimal", () => {
    expect(pressKey("1.5", ".", 6)).toBe("1.5");
    expect(pressKey("1", ".", 6)).toBe("1.");
  });
  it("punto al inicio da 0.", () => expect(pressKey("", ".", 6)).toBe("0."));
  it("máximo dos decimales", () => expect(pressKey("1.25", "9", 8)).toBe("1.25"));
  it("no acumula ceros a la izquierda", () => {
    expect(pressKey("0", "0", 6)).toBe("0");
    expect(pressKey("0", "5", 6)).toBe("5");
  });
  it("back borra el último y clear vacía", () => {
    expect(pressKey("", "back", 6)).toBe("");
    expect(pressKey("123", "back", 6)).toBe("12");
    expect(pressKey("123", "clear", 6)).toBe("");
  });
  it("ignora teclas desconocidas", () => expect(pressKey("12", "x", 6)).toBe("12"));
});

describe("quickAmounts", () => {
  it("incluye el exacto y los billetes siguientes sin repetir", () => {
    expect(quickAmounts(87)).toEqual([87, 100, 200, 500]);
  });
  it("empieza con el exacto aunque sea un billete", () => {
    const q = quickAmounts(500);
    expect(q[0]).toBe(500);
    expect(q).toEqual([500, 1000]);
  });
  it("máximo 4 y exacto de cero decimales conservado", () => {
    expect(quickAmounts(12.5).length).toBeLessThanOrEqual(4);
    expect(quickAmounts(12.5)[0]).toBe(12.5);
  });
  it("total 0 o negativo da lista vacía", () => expect(quickAmounts(0)).toEqual([]));
});

describe("parseAmountText (valor que recibe la acción de cobro)", () => {
  const parse = (t: string) => parseAmountText(t, parsePesosToCents);
  const type = (keys: string[]) => keys.reduce((v, k) => pressKey(v, k, 9), "");
  it("teclas → centavos exactos", () => {
    expect(parse(type(["2", "5", "8", ".", "5"]))).toBe(25850);
    expect(parse(type(["1", "2", "3", "4", "5", "6", ".", "9", "9"]))).toBe(123456_99);
  });
  it("paso intermedio '12.' vale 12 y '0.' vale 0", () => {
    expect(parse("12.")).toBe(1200);
    expect(parse("0.")).toBe(0);
  });
  it("vacío es 0 y basura es null", () => {
    expect(parse("")).toBe(0);
    expect(parse("1.2.3")).toBeNull();
    expect(parse("abc")).toBeNull();
    expect(parse(".")).toBeNull();
  });
  it("borrar y limpiar regresan al paso anterior", () => {
    expect(parse(type(["1", "2", ".", "5", "back"]))).toBe(1200);
    expect(parse(type(["1", "2", "clear"]))).toBe(0);
  });
});

describe("nextText (primera tecla reemplaza)", () => {
  it("con replace, un dígito sustituye el valor", () => expect(nextText("35.00", true, "1", 9)).toBe("1"));
  it("con replace, el punto empieza 0.", () => expect(nextText("35.00", true, ".", 9)).toBe("0."));
  it("con replace, back quita solo el último carácter", () => {
    expect(nextText("35.00", true, "back", 9)).toBe("35.0");
    expect(nextText("", true, "back", 9)).toBe("");
  });
  it("con replace, clear vacía", () => expect(nextText("35.00", true, "clear", 9)).toBe(""));
  it("con replace, una tecla desconocida no cambia nada", () => expect(nextText("35.00", true, "x", 9)).toBe("35.00"));
  it("sin replace es pressKey", () => {
    expect(nextText("12", false, "3", 9)).toBe("123");
    expect(nextText("12", false, "back", 9)).toBe("1");
    expect(nextText("1.25", false, "9", 9)).toBe("1.25");
  });
});

describe("bordes de parseAmountText y quickAmounts", () => {
  const parse = (t: string) => parseAmountText(t, parsePesosToCents);
  it("coma decimal", () => {
    expect(parse("12,5")).toBe(1250);
    expect(parse("12,")).toBe(1200);
  });
  it("espacios alrededor se ignoran, dentro no", () => {
    expect(parse("  12.5 ")).toBe(1250);
    expect(parse("   ")).toBe(0);
    expect(parse("1 2")).toBeNull();
  });
  it("puntos repetidos y más de dos decimales son null", () => {
    expect(parse("12..")).toBeNull();
    expect(parse("12.345")).toBeNull();
  });
  it("NaN y texto no numérico son null", () => {
    expect(parse("NaN")).toBeNull();
    expect(parse("-5")).toBeNull();
  });
  it("quickAmounts con NaN o negativo", () => {
    expect(quickAmounts(NaN)).toEqual([]);
    expect(quickAmounts(-3)).toEqual([]);
  });
});
