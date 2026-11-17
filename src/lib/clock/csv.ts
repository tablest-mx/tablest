// CSV de asistencia (resumen semanal y checadas): módulo puro, sin servidor ni React.
// Pensado para abrirse en Excel: BOM UTF-8 (acentos y "ñ"), CRLF entre renglones, todo texto entre
// comillas con las comillas duplicadas y escape de fórmulas (un texto que empieza con `=`, `+`,
// `-`, `@`, tabulador, retorno de carro, salto de línea o sus variantes de ancho completo lleva un apóstrofo delante para que no se ejecute).
// Las columnas son explícitas: nunca salen fotos, PIN, hashes ni identificadores.

import type { WeekRow } from "./attendance";
import type { AttendanceData, StaffRow } from "./service";
import { localDate, localTime } from "./time";

export type CsvValue = string | number | null;

// Los de OWASP más salto de línea y las variantes de ancho completo (＝ ＋ － ＠), que algunas
// hojas de cálculo también interpretan.
const FORMULA_START = /^[=+\-@\t\r\n＝＋－＠]/;

/** Una celda: null vacío, número tal cual (finito), texto siempre entre comillas y a salvo de fórmulas. */
export function csvCell(v: CsvValue): string {
  if (v === null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  const safe = FORMULA_START.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Archivo CSV: BOM al inicio y CRLF entre renglones (encabezado incluido). */
export function toCsv(header: string[], rows: CsvValue[][]): string {
  for (const r of rows) {
    if (r.length !== header.length) throw new Error("renglón con distinto ancho que el encabezado");
  }
  return `﻿${[header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n")}`;
}

/** Minutos enteros a "H:MM" (498 → "8:18"). Lo inválido o negativo es "0:00". */
export function minutesToHhmm(min: number): string {
  const m = Number.isFinite(min) && min > 0 ? Math.floor(min) : 0;
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

// ------------------------------------------------------------------ resumen

/** Llaves de etiqueta del encabezado del resumen, en el orden de las columnas. */
export const SUMMARY_LABEL_KEYS = [
  "name",
  "role",
  "week",
  "worked",
  "lateMin",
  "lateDays",
  "overtime",
  "absences",
  "incomplete",
] as const;

const label = (labels: Record<string, string>, key: string) => labels[key] ?? key;

/** Un renglón por persona de la semana: horas (H:MM), retardos, extras, faltas y días incompletos. */
export function summaryCsv(rows: WeekRow[], staff: StaffRow[], labels: Record<string, string>): string {
  const byId = new Map(staff.map((s) => [s.id, s]));
  return toCsv(
    SUMMARY_LABEL_KEYS.map((k) => label(labels, k)),
    rows.map((r) => {
      const s = byId.get(r.staffId);
      return [
        s?.name ?? "",
        s?.role_title ?? "",
        r.weekStart,
        minutesToHhmm(r.workedMin),
        r.lateMin,
        r.lateDays,
        minutesToHhmm(r.overtimeMin),
        r.absences,
        r.incompleteDays,
      ];
    }),
  );
}

// ------------------------------------------------------------------ checadas

/**
 * Llaves de etiqueta de las checadas: las nueve primeras son las columnas (en orden); las demás
 * son los valores de tipo, origen y estado.
 */
export const ENTRIES_LABEL_KEYS = [
  "datetime",
  "name",
  "role",
  "kind",
  "source",
  "reason",
  "correctedBy",
  "authorizedBy",
  "state",
  "kindIn",
  "kindOut",
  "kindVoid",
  "sourcePin",
  "sourceCorrection",
  "stateActive",
  "stateSuperseded",
  "stateVoid",
] as const;

const COLUMN_COUNT = 9;

const KIND_KEY = { in: "kindIn", out: "kindOut", void: "kindVoid" } as const;
const SOURCE_KEY = { pin: "sourcePin", correction: "sourceCorrection" } as const;

/**
 * Checadas cuyo día local (en la zona de la sucursal) cae en `range`, por hora. Salen las
 * vigentes, las sustituidas (marcadas) y las anulaciones: nada se oculta. Hora local
 * `YYYY-MM-DD HH:MM`; sin foto, PIN ni identificadores.
 */
export function entriesCsv(
  data: AttendanceData,
  labels: Record<string, string>,
  range: { from: string; to: string },
): string {
  const byId = new Map(data.staff.map((s) => [s.id, s]));
  const replaced = new Set<string>();
  for (const e of data.entries) if (e.corrects_entry_id) replaced.add(e.corrects_entry_id);

  const inRange = data.entries
    .filter((e) => {
      const d = localDate(e.occurred_at, data.timezone);
      return d >= range.from && d <= range.to;
    })
    .sort(
      (a, b) =>
        Date.parse(a.occurred_at) - Date.parse(b.occurred_at) ||
        Date.parse(a.recorded_at) - Date.parse(b.recorded_at) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );

  return toCsv(
    ENTRIES_LABEL_KEYS.slice(0, COLUMN_COUNT).map((k) => label(labels, k)),
    inRange.map((e) => {
      const s = byId.get(e.staff_id);
      const state = e.kind === "void" ? "stateVoid" : replaced.has(e.id) ? "stateSuperseded" : "stateActive";
      return [
        `${localDate(e.occurred_at, data.timezone)} ${localTime(e.occurred_at, data.timezone)}`,
        s?.name ?? "",
        s?.role_title ?? "",
        label(labels, KIND_KEY[e.kind]),
        label(labels, SOURCE_KEY[e.source]),
        e.reason ?? "",
        e.corrected_by_name ?? "",
        e.authorized_by_name ?? "",
        label(labels, state),
      ];
    }),
  );
}

// ------------------------------------------------------------------ nombres de archivo

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function safeDate(d: string): string {
  if (!DATE.test(d)) throw new Error("fecha inválida para el nombre de archivo");
  return d;
}

/** `asistencia-resumen-AAAA-MM-DD.csv`: solo fechas validadas, nada del usuario. */
export const summaryFilename = (weekStart: string): string => `asistencia-resumen-${safeDate(weekStart)}.csv`;

/** `asistencia-checadas-AAAA-MM-DD_AAAA-MM-DD.csv`. */
export const entriesFilename = (from: string, to: string): string =>
  `asistencia-checadas-${safeDate(from)}_${safeDate(to)}.csv`;
