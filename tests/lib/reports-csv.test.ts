import { describe, expect, it } from "vitest";
import { centsToMoney, csvText, toCsv, type CsvColumn } from "@/lib/reports/csv";

type Row = { name: string | null; cents: number | null; qty: number };
const cols: CsvColumn<Row>[] = [
  { header: "Producto", value: (r) => r.name },
  { header: "Importe", value: (r) => r.cents, money: true },
  { header: "Cantidad", value: (r) => r.qty },
];

describe("centsToMoney", () => {
  it("dos decimales siempre", () => {
    expect(centsToMoney(123450)).toBe("1234.50");
    expect(centsToMoney(0)).toBe("0.00");
    expect(centsToMoney(5)).toBe("0.05");
    expect(centsToMoney(100)).toBe("1.00");
    expect(centsToMoney(-1250)).toBe("-12.50");
    expect(centsToMoney(-5)).toBe("-0.05");
  });
  it("lo que no es entero lanza (nunca redondea)", () => {
    expect(() => centsToMoney(1.5)).toThrow();
    expect(() => centsToMoney(Number.NaN)).toThrow();
    expect(() => centsToMoney(Infinity)).toThrow();
  });
});

describe("toCsv", () => {
  it("BOM, CRLF, encabezado entre comillas, importes sin comillas", () => {
    const out = toCsv(cols, [{ name: "Quesadilla", cents: 5800, qty: 2 }]);
    expect(out.startsWith("﻿")).toBe(true);
    expect(out).toBe('﻿"Producto","Importe","Cantidad"\r\n"Quesadilla",58.00,2');
  });

  it("comas, comillas y saltos de línea quedan dentro de la celda", () => {
    const out = toCsv(cols, [{ name: 'Taco "grande", con\nsalsa', cents: 100, qty: 1 }]);
    expect(out).toContain('"Taco ""grande"", con\nsalsa",1.00,1');
    expect(out.split("\r\n")).toHaveLength(2);
  });

  it("fórmulas llevan apóstrofo: = + - @ tabulador y retorno", () => {
    for (const bad of ['=HYPERLINK("http://x","y")', "+1+1", "-2+3", "@SUM(A1)", "\tcmd", "\rcmd"]) {
      const cell = csvText(bad);
      expect(cell.startsWith(`"'`), bad).toBe(true);
    }
    expect(csvText("=1+1")).toBe(`"'=1+1"`);
    expect(csvText("normal = bien")).toBe('"normal = bien"');
  });

  it("fórmula con espacios delante también lleva apóstrofo", () => {
    expect(csvText(" =1+1")).toBe(`"' =1+1"`);
    expect(csvText("   @SUM(A1)")).toBe(`"'   @SUM(A1)"`);
    expect(csvText(" hola")).toBe('" hola"');
  });

  it("texto libre que Excel volvería fecha o número lleva apóstrofo (mesa '1-2', cliente '3/4')", () => {
    type T = { mesa: string | null; fecha: string; cents: number };
    const c: CsvColumn<T>[] = [
      { header: "Mesa", value: (r) => r.mesa, freeText: true },
      { header: "Fecha", value: (r) => r.fecha },
      { header: "Importe", value: (r) => r.cents, money: true },
    ];
    for (const [input, out] of [
      ["1-2", `"'1-2"`],
      ["3/4", `"'3/4"`],
      ["1/2/2026", `"'1/2/2026"`],
      ["12:30", `"'12:30"`],
      ["007", `"'007"`],
      ["1.10", `"'1.10"`],
      ["1E5", `"'1E5"`],
      [" 3-4 ", `"' 3-4 "`],
      ["Mesa 1-2", '"Mesa 1-2"'],
      ["Terraza", '"Terraza"'],
    ] as const) {
      const line = toCsv(c, [{ mesa: input, fecha: "2026-11-04", cents: -1500 }]).split("\r\n")[1];
      expect(line, input).toBe(`${out},"2026-11-04",-15.00`);
    }
    // Las columnas que no son texto libre (fechas del sistema) y los importes no se tocan.
    expect(toCsv(c, [{ mesa: null, fecha: "2026-11-04", cents: 123450 }])).toContain(',"2026-11-04",1234.50');
  });

  it("producto con fórmula no se ejecuta en el archivo", () => {
    const out = toCsv(cols, [{ name: '=HYPERLINK("http://evil","clic")', cents: 100, qty: 1 }]);
    expect(out).toContain(`"'=HYPERLINK(""http://evil"",""clic"")"`);
    expect(out).not.toMatch(/\r\n=/);
  });

  it("importe negativo (reembolso) va como número, no como texto con apóstrofo", () => {
    const out = toCsv(cols, [{ name: "Reembolso", cents: -1500, qty: 1 }]);
    expect(out).toContain(",-15.00,");
    expect(out).not.toContain("'-15");
  });

  it("vacío: solo encabezado; null es celda vacía; acentos intactos", () => {
    expect(toCsv(cols, [])).toBe('﻿"Producto","Importe","Cantidad"');
    expect(toCsv(cols, [{ name: null, cents: null, qty: 0 }])).toContain("\r\n,,0");
    expect(toCsv(cols, [{ name: "Piña colada ñandú", cents: 0, qty: 1 }])).toContain('"Piña colada ñandú",0.00,1');
  });

  it("dinero con texto o número no finito: lanza o vacía", () => {
    expect(() => toCsv([{ header: "x", value: () => "12", money: true }], [{}])).toThrow();
    expect(() => toCsv([{ header: "x", value: () => 1.5, money: true }], [{}])).toThrow();
    expect(toCsv([{ header: "x", value: () => Number.NaN }], [{}])).toContain("\r\n");
  });
});
