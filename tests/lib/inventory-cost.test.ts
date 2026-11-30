import { describe, expect, it } from "vitest";
import { comboCostCc, recipeCostCc, type ItemCost } from "@/lib/inventory/cost";

/** Mapa de costos: `[id, costo por unidad base en cc, rendimiento en bps | null]`. */
function costs(...entries: [string, number | null, (number | null)?][]): Map<string, ItemCost> {
  return new Map(entries.map(([id, lastCostCc, yieldBps]) => [id, { lastCostCc, yieldBps: yieldBps ?? null }]));
}

describe("recipeCostCc", () => {
  it("sal: 2 g × 80 cc/g = 160 cc (1.6 ¢), sin perder el costo por redondear por renglón", () => {
    const r = recipeCostCc([{ itemId: "sal", qtyMilli: 2000 }], costs(["sal", 80]));
    expect(r).toEqual({ totalCc: 160, missing: [] });
  });

  it("redondear cada renglón a centavos perdería el costo: 3 renglones de 0.4 ¢ suman 1.2 ¢", () => {
    const r = recipeCostCc(
      [
        { itemId: "a", qtyMilli: 1000 },
        { itemId: "b", qtyMilli: 1000 },
        { itemId: "c", qtyMilli: 1000 },
      ],
      costs(["a", 40], ["b", 40], ["c", 40]),
    );
    expect(r.totalCc).toBe(120); // 0.4 ¢ por renglón redondeado a centavos daría 0 + 0 + 0
  });

  it("suma exacta de 3 insumos y redondea una sola vez", () => {
    // masa 90 g × 320 = 28 800; queso 30 g × 1 500 = 45 000; frijol 1.234 g × 333 = 410.922
    const r = recipeCostCc(
      [
        { itemId: "masa", qtyMilli: 90000 },
        { itemId: "queso", qtyMilli: 30000 },
        { itemId: "frijol", qtyMilli: 1234 },
      ],
      costs(["masa", 320], ["queso", 1500], ["frijol", 333]),
    );
    expect(r).toEqual({ totalCc: 74211, missing: [] }); // 74 210.922 → 74 211
  });

  it("un solo redondeo final: tres renglones de 0.5 cc suman 1.5 → 2 (por renglón darían 3)", () => {
    const r = recipeCostCc(
      [
        { itemId: "a", qtyMilli: 1 },
        { itemId: "b", qtyMilli: 1 },
        { itemId: "c", qtyMilli: 1 },
      ],
      costs(["a", 500], ["b", 500], ["c", 500]),
    );
    expect(r.totalCc).toBe(2);
  });

  it("mitades hacia arriba", () => {
    expect(recipeCostCc([{ itemId: "a", qtyMilli: 1 }], costs(["a", 500])).totalCc).toBe(1); // 0.5
    expect(recipeCostCc([{ itemId: "a", qtyMilli: 1 }], costs(["a", 499])).totalCc).toBe(0); // 0.499
  });

  it("un insumo sin costo queda en missing y el total excluye ese renglón", () => {
    const r = recipeCostCc(
      [
        { itemId: "masa", qtyMilli: 90000 },
        { itemId: "aguacate", qtyMilli: 30000 },
      ],
      costs(["masa", 320]),
    );
    expect(r).toEqual({ totalCc: 28800, missing: ["aguacate"] });
  });

  it("costo nulo, cero o negativo cuenta como sin costo (nunca como costo 0)", () => {
    const r = recipeCostCc(
      [
        { itemId: "nulo", qtyMilli: 1000 },
        { itemId: "cero", qtyMilli: 1000 },
        { itemId: "neg", qtyMilli: 1000 },
        { itemId: "ok", qtyMilli: 1000 },
      ],
      costs(["nulo", null], ["cero", 0], ["neg", -5], ["ok", 100]),
    );
    expect(r).toEqual({ totalCc: 100, missing: ["nulo", "cero", "neg"] });
  });

  it("un insumo repetido se suma y se lista una sola vez en missing", () => {
    const r = recipeCostCc(
      [
        { itemId: "x", qtyMilli: 1000 },
        { itemId: "x", qtyMilli: 1000 },
        { itemId: "y", qtyMilli: 2000 },
        { itemId: "y", qtyMilli: 1000 },
      ],
      costs(["x", 100]),
    );
    expect(r).toEqual({ totalCc: 200, missing: ["y"] });
    expect(recipeCostCc([{ itemId: "x", qtyMilli: 1000 }, { itemId: "x", qtyMilli: 1500 }], costs(["x", 100])).totalCc).toBe(250);
  });

  it("receta vacía: total 0 y nada faltante (los huecos de receta los detecta quien llama)", () => {
    expect(recipeCostCc([], costs())).toEqual({ totalCc: 0, missing: [] });
  });

  it("rendimiento 8000 (sale 80 % útil) sube el costo 25 %", () => {
    const r = recipeCostCc([{ itemId: "n", qtyMilli: 100000 }], costs(["n", 100, 8000]));
    expect(r.totalCc).toBe(12500); // 100 g × 100 cc = 10 000 cc → ÷ 0.8
    expect(recipeCostCc([{ itemId: "n", qtyMilli: 100000 }], costs(["n", 100, 10000])).totalCc).toBe(10000);
    expect(recipeCostCc([{ itemId: "n", qtyMilli: 100000 }], costs(["n", 100, null])).totalCc).toBe(10000);
  });

  it("rendimientos distintos se suman de forma exacta (denominador común), con un solo redondeo", () => {
    // 1 g × 100 cc ÷ (3/10000) = 333 333.33…; 1 g × 100 cc ÷ (7/10000) = 142 857.14…
    const r = recipeCostCc(
      [
        { itemId: "a", qtyMilli: 1000 },
        { itemId: "b", qtyMilli: 1000 },
      ],
      costs(["a", 100, 3], ["b", 100, 7]),
    );
    expect(r.totalCc).toBe(476190); // 476 190.476…
  });

  it("rendimiento en los límites 1 y 100000 es válido", () => {
    expect(recipeCostCc([{ itemId: "a", qtyMilli: 1000 }], costs(["a", 100, 100000])).totalCc).toBe(10); // ÷ 10
    expect(recipeCostCc([{ itemId: "a", qtyMilli: 1000 }], costs(["a", 100, 1])).totalCc).toBe(1_000_000); // × 10 000
  });

  it("rendimiento inválido (0, > 100000, negativo, no entero) = sin costo utilizable, nunca división entre cero", () => {
    for (const y of [0, 100001, -8000, 8000.5, Number.NaN]) {
      const r = recipeCostCc([{ itemId: "a", qtyMilli: 1000 }], costs(["a", 100, y]));
      expect(r).toEqual({ totalCc: 0, missing: ["a"] });
    }
  });

  it("es exacto con productos intermedios mayores a 2^53", () => {
    // qty 999 999 999 999 milésimas × 999 999 cc = 999 998 999 999 000 001 (> 2^53) ÷ 1000
    const r = recipeCostCc([{ itemId: "a", qtyMilli: 999_999_999_999 }], costs(["a", 999_999]));
    expect(r.totalCc).toBe(999_998_999_999_000);
  });

  it("lanza RangeError si el total no cabe en un entero seguro", () => {
    expect(() =>
      recipeCostCc([{ itemId: "a", qtyMilli: Number.MAX_SAFE_INTEGER }], costs(["a", Number.MAX_SAFE_INTEGER])),
    ).toThrow(RangeError);
  });

  it("lanza RangeError con cantidades negativas o no enteras", () => {
    expect(() => recipeCostCc([{ itemId: "a", qtyMilli: -1 }], costs(["a", 100]))).toThrow(RangeError);
    expect(() => recipeCostCc([{ itemId: "a", qtyMilli: 1.5 }], costs(["a", 100]))).toThrow(RangeError);
    expect(() => recipeCostCc([{ itemId: "a", qtyMilli: Number.NaN }], costs(["a", 100]))).toThrow(RangeError);
  });
});

describe("comboCostCc", () => {
  const C = costs(["masa", 40], ["nopales", 320], ["crema", 150], ["aguacate", 400]);
  const masa = [{ itemId: "masa", qtyMilli: 50000 }]; //          50 g × 40  =  2 000
  const nopales = [{ itemId: "nopales", qtyMilli: 90000 }]; //     90 g × 320 = 28 800
  const extra = [{ itemId: "nopales", qtyMilli: 45000 }]; //       45 g × 320 = 14 400
  const crema = [{ itemId: "crema", qtyMilli: 20000 }]; //         20 g × 150 =  3 000
  const aguacate = [{ itemId: "aguacate", qtyMilli: 30000 }]; //   30 g × 400 = 12 000

  const base = {
    base: masa,
    guisado: nopales,
    extras: [extra],
    complementos: [crema, aguacate],
  };

  it("porción normal (10000) = suma simple de todo", () => {
    const r = comboCostCc({ ...base, portion: { guisadoBps: 10000, extraBps: 10000 } }, C);
    expect(r).toEqual({ totalCc: 2000 + 28800 + 14400 + 3000 + 12000, missing: [] });
  });

  it("porción 15000 escala SOLO guisado y extras; base, crema y aguacate quedan igual", () => {
    const r = comboCostCc({ ...base, portion: { guisadoBps: 15000, extraBps: 15000 } }, C);
    // 2 000 + 28 800×1.5 + 14 400×1.5 + 3 000 + 12 000
    expect(r.totalCc).toBe(2000 + 43200 + 21600 + 3000 + 12000);
    expect(r.totalCc).toBe(81800);
  });

  it("guisado y extra tienen factor propio (pambazo 1.5×, extra media porción)", () => {
    const r = comboCostCc({ ...base, portion: { guisadoBps: 15000, extraBps: 5000 } }, C);
    expect(r.totalCc).toBe(2000 + 43200 + 7200 + 3000 + 12000); // 67 400
  });

  it("cada extra elegido se escala; sin extras ni complementos solo cuenta base y guisado", () => {
    const dos = comboCostCc({ ...base, extras: [extra, extra], portion: { guisadoBps: 10000, extraBps: 5000 } }, C);
    expect(dos.totalCc).toBe(2000 + 28800 + 7200 + 7200 + 3000 + 12000);
    const solo = comboCostCc({ base: masa, guisado: nopales, extras: [], complementos: [], portion: { guisadoBps: 10000, extraBps: 10000 } }, C);
    expect(solo.totalCc).toBe(30800);
  });

  it("el factor no cambia el resultado de lo que no escala (cambiar extraBps no mueve el guisado)", () => {
    const a = comboCostCc({ ...base, extras: [], portion: { guisadoBps: 10000, extraBps: 15000 } }, C);
    const b = comboCostCc({ ...base, extras: [], portion: { guisadoBps: 10000, extraBps: 5000 } }, C);
    expect(a.totalCc).toBe(b.totalCc);
  });

  it("un solo redondeo final aunque cada parte quede fraccionaria", () => {
    const x = costs(["x", 500]);
    const r = comboCostCc(
      {
        base: [],
        guisado: [{ itemId: "x", qtyMilli: 1 }], //  0.5 cc
        extras: [[{ itemId: "x", qtyMilli: 1 }], [{ itemId: "x", qtyMilli: 1 }]], // 0.5 + 0.5
        complementos: [],
        portion: { guisadoBps: 10000, extraBps: 10000 },
      },
      x,
    );
    expect(r.totalCc).toBe(2); // 1.5 → 2 (redondeando cada parte serían 3)
  });

  it("junta los insumos sin costo de todas las secciones, sin repetir", () => {
    const r = comboCostCc(
      {
        base: [{ itemId: "desechable", qtyMilli: 1000 }],
        guisado: nopales,
        extras: [[{ itemId: "queso", qtyMilli: 1000 }]],
        complementos: [[{ itemId: "desechable", qtyMilli: 1000 }], aguacate],
        portion: { guisadoBps: 15000, extraBps: 5000 },
      },
      C,
    );
    expect(r.missing).toEqual(["desechable", "queso"]);
    expect(r.totalCc).toBe(43200 + 12000); // lo costeable: guisado ×1.5 y aguacate
  });

  it("usa el rendimiento de cada insumo, también en lo escalado", () => {
    const r = comboCostCc(
      { base: [], guisado: [{ itemId: "n", qtyMilli: 100000 }], extras: [], complementos: [], portion: { guisadoBps: 15000, extraBps: 10000 } },
      costs(["n", 100, 8000]),
    );
    expect(r.totalCc).toBe(18750); // 10 000 ÷ 0.8 × 1.5
  });

  it("es exacto con productos intermedios mayores a 2^53", () => {
    const r = comboCostCc(
      {
        base: [],
        guisado: [{ itemId: "a", qtyMilli: 999_999_999_999 }],
        extras: [],
        complementos: [],
        portion: { guisadoBps: 10000, extraBps: 10000 },
      },
      costs(["a", 999_999]),
    );
    expect(r.totalCc).toBe(999_998_999_999_000);
  });

  it.each([
    ["negativo", { guisadoBps: -1, extraBps: 10000 }],
    ["no entero", { guisadoBps: 10000.5, extraBps: 10000 }],
    ["NaN", { guisadoBps: 10000, extraBps: Number.NaN }],
  ])("lanza RangeError con factor de porción %s", (_name, portion) => {
    expect(() => comboCostCc({ ...base, portion }, C)).toThrow(RangeError);
  });
});
