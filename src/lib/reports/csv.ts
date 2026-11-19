// CSV de los reportes de ventas: módulo puro. Pensado para abrirse en Excel y en las hojas de
// contabilidad: BOM UTF-8 (acentos y "ñ"), renglones separados por CRLF, todo texto entre comillas
// con las comillas duplicadas y protección contra inyección de fórmulas (un texto que empieza con
// `=`, `+`, `-`, `@`, tabulador o retorno de carro, aun tras espacios, lleva un apóstrofo delante);
// el texto libre que la hoja volvería fecha o número ("1-2", "3/4") también lleva apóstrofo. Los importes salen
// de centavos enteros ("1234.50", negativos "-12.50") sin comillas ni apóstrofo, para que la hoja
// los lea como número.
import { centsToMoney } from "./format";

export { centsToMoney } from "./format";

export type CsvValue = string | number | null;

/**
 * Columna: encabezado y cómo sacar la celda de un renglón. `money: true` espera centavos enteros
 * (o null = vacío) y los escribe con dos decimales; sin `money`, un número sale tal cual y un texto
 * entre comillas.
 */
export type CsvColumn<T> = {
  header: string;
  value: (row: T) => CsvValue;
  money?: boolean;
  /**
   * Texto que escribió una persona (mesa, cliente, nombres, motivo, producto): si parece fecha,
   * hora o número ("1-2", "3/4", "12:30", "007", "1E5"), lleva apóstrofo para que la hoja no lo
   * convierta. Las columnas del sistema (fechas "YYYY-MM-DD") no lo llevan.
   */
  freeText?: boolean;
};

// Los de OWASP (= + - @ tab retorno) más salto de línea y las variantes de ancho completo. Se
// mira el texto SIN los espacios del inicio: " =1+1" también es fórmula para algunas hojas.
const FORMULA_START = /^[=+\-@\t\r\n＝＋－＠]/;

/** Texto que una hoja convertiría en fecha, hora o número (pierde ceros, guiones o diagonales). */
const SHEET_COERCIBLE =
  /^\s*(?:\d{1,4}\s*[-/.:]\s*\d{1,4}(?:\s*[-/.:]\s*\d{1,4})?|[+-]?\d+(?:[.,]\d+)?(?:[eE][+-]?\d+)?)\s*$/;

const quote = (text: string) => `"${text.replace(/"/g, '""')}"`;

/** Texto como celda segura: a salvo de fórmulas, entre comillas y con las comillas duplicadas. */
export function csvText(text: string): string {
  return quote(FORMULA_START.test(text) || FORMULA_START.test(text.trimStart()) ? `'${text}` : text);
}

/** Texto libre: además de fórmulas, protegido de la conversión a fecha o número de la hoja. */
export function csvFreeText(text: string): string {
  return SHEET_COERCIBLE.test(text) && !FORMULA_START.test(text.trimStart()) ? quote(`'${text}`) : csvText(text);
}

function cell<T>(col: CsvColumn<T>, row: T): string {
  const v = col.value(row);
  if (v === null) return "";
  if (col.money) {
    if (typeof v !== "number") throw new TypeError("importe en columna de dinero debe ser número");
    return centsToMoney(v);
  }
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  return col.freeText ? csvFreeText(v) : csvText(v);
}

/** Archivo CSV: BOM al inicio, CRLF entre renglones (encabezado incluido), sin salto final. */
export function toCsv<T>(columns: CsvColumn<T>[], rows: T[]): string {
  const lines = [columns.map((c) => csvText(c.header)).join(",")];
  for (const r of rows) lines.push(columns.map((c) => cell(c, r)).join(","));
  return `﻿${lines.join("\r\n")}`;
}
