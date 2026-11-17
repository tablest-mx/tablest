import { describe, expect, it } from "vitest";
import { pressKey, quickAmounts } from "@/lib/design/keypad";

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
