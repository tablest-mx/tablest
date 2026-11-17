import { describe, expect, it } from "vitest";
import {
  csvCell,
  ENTRIES_LABEL_KEYS,
  entriesCsv,
  entriesFilename,
  minutesToHhmm,
  SUMMARY_LABEL_KEYS,
  summaryCsv,
  summaryFilename,
  toCsv,
} from "@/lib/clock/csv";
import { DEFAULT_ATTENDANCE_SETTINGS, type WeekRow } from "@/lib/clock/attendance";
import type { AttendanceData, AttendanceEntry, StaffRow } from "@/lib/clock/service";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";

describe("csvCell", () => {
  it("null es vacío y el número va tal cual, sin comillas", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(12)).toBe("12");
    expect(csvCell(0)).toBe("0");
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(Number.NaN)).toBe("");
    expect(csvCell(Number.POSITIVE_INFINITY)).toBe("");
  });

  it("todo texto va entre comillas", () => {
    expect(csvCell("Ana")).toBe('"Ana"');
    expect(csvCell("")).toBe('""');
  });

  it("escapa fórmulas de Excel con apóstrofo al inicio", () => {
    expect(csvCell("=SUMA(A1)")).toBe(`"'=SUMA(A1)"`);
    expect(csvCell("+52 998 1234567")).toBe(`"'+52 998 1234567"`);
    expect(csvCell("-Ana")).toBe(`"'-Ana"`);
    expect(csvCell("@x")).toBe(`"'@x"`);
    expect(csvCell("\t=1+1")).toBe(`"'\t=1+1"`);
    expect(csvCell("\r=1+1")).toBe(`"'\r=1+1"`);
    // También salto de línea inicial y las variantes de ancho completo (revisión final, M8).
    expect(csvCell("\n=1+1")).toBe(`"'\n=1+1"`);
    expect(csvCell("＝1+1")).toBe(`"'＝1+1"`);
    expect(csvCell("＋1")).toBe(`"'＋1"`);
    expect(csvCell("－1")).toBe(`"'－1"`);
    expect(csvCell("＠SUM(A1)")).toBe(`"'＠SUM(A1)"`);
  });

  it("una fórmula con comillas se escapa y se duplican las comillas", () => {
    expect(csvCell('=HYPERLINK("http://x","clic")')).toBe(`"'=HYPERLINK(""http://x"",""clic"")"`);
  });

  it("solo el inicio dispara la fórmula: un signo en medio queda igual", () => {
    expect(csvCell("Ana=Luz")).toBe('"Ana=Luz"');
    expect(csvCell("A-B")).toBe('"A-B"');
  });

  it("comillas, comas y saltos de línea no rompen las columnas", () => {
    expect(csvCell('Peña, "La Güera"')).toBe('"Peña, ""La Güera"""');
    expect(csvCell("a\nb")).toBe('"a\nb"');
    expect(csvCell("a\r\nb")).toBe('"a\r\nb"');
  });
});

describe("toCsv", () => {
  it("empieza con BOM UTF-8 y separa renglones con CRLF", () => {
    const out = toCsv(["a", "b"], [["x", 1], [null, "y"]]);
    expect(out.startsWith("﻿")).toBe(true);
    expect(out).toBe('﻿"a","b"\r\n"x",1\r\n,"y"');
    expect(out.split("\r\n")).toHaveLength(3);
  });

  it("la BOM se codifica como EF BB BF y los acentos como UTF-8", () => {
    const bytes = new TextEncoder().encode(toCsv(["Nombre"], [["Peña Güera"]]));
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes.slice(3))).toContain("Peña Güera");
  });

  it("el encabezado también se escapa", () => {
    expect(toCsv(["=x"], [])).toBe(`﻿"'=x"`);
  });

  it("un renglón de otro ancho que el encabezado es un error de programa", () => {
    expect(() => toCsv(["a", "b"], [["x"]])).toThrow();
  });
});

describe("minutesToHhmm", () => {
  it("minutos enteros a H:MM", () => {
    expect(minutesToHhmm(498)).toBe("8:18");
    expect(minutesToHhmm(18)).toBe("0:18");
    expect(minutesToHhmm(0)).toBe("0:00");
    expect(minutesToHhmm(60)).toBe("1:00");
    expect(minutesToHhmm(6000)).toBe("100:00");
  });

  it("lo inválido o negativo es 0:00", () => {
    expect(minutesToHhmm(-5)).toBe("0:00");
    expect(minutesToHhmm(Number.NaN)).toBe("0:00");
    expect(minutesToHhmm(59.9)).toBe("0:59");
  });
});

const labelsOf = (keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, `L:${k}`]));

const staff: StaffRow[] = [
  { id: "s1", name: "Ana", role_title: "Mesera", membership_id: null, active: true },
  { id: "s2", name: "=CMD|' /C calc'!A0", role_title: "+52 99", membership_id: null, active: true },
];

describe("summaryCsv", () => {
  const rows: WeekRow[] = [
    { staffId: "s1", weekStart: "2026-11-09", workedMin: 498, lateMin: 12, lateDays: 1, overtimeMin: 18, absences: 0, incompleteDays: 0 },
    { staffId: "s2", weekStart: "2026-11-09", workedMin: 0, lateMin: 0, lateDays: 0, overtimeMin: 0, absences: 2, incompleteDays: 1 },
  ];

  it("el caso §0 trae 8:18, 12 y 0:18", () => {
    const csv = summaryCsv(rows, staff, labelsOf(SUMMARY_LABEL_KEYS));
    const [header, ana] = csv.replace("﻿", "").split("\r\n");
    expect(header).toBe(SUMMARY_LABEL_KEYS.map((k) => `"L:${k}"`).join(","));
    expect(ana).toBe('"Ana","Mesera","2026-11-09","8:18",12,1,"0:18",0,0');
  });

  it("nombre y puesto con fórmula van escapados y sin ejecutar", () => {
    const csv = summaryCsv(rows, staff, labelsOf(SUMMARY_LABEL_KEYS));
    expect(csv).toContain(`"'=CMD|' /C calc'!A0","'+52 99"`);
    expect(csv).not.toMatch(/(^|,)"=/m);
  });

  it("un renglón sin persona sale con nombre vacío (no se pierde)", () => {
    const csv = summaryCsv([{ ...rows[0], staffId: "zz" }], staff, labelsOf(SUMMARY_LABEL_KEYS));
    expect(csv.split("\r\n")[1].startsWith('"","",')).toBe(true);
  });

  it("columnas explícitas: sin identificadores, fotos ni PIN", () => {
    expect(SUMMARY_LABEL_KEYS).toEqual([
      "name", "role", "week", "worked", "lateMin", "lateDays", "overtime", "absences", "incomplete",
    ]);
  });
});

const entry = (over: Partial<AttendanceEntry>): AttendanceEntry => ({
  id: "e1",
  staff_id: "s1",
  kind: "in",
  occurred_at: "2026-11-09T14:12:00Z", // 09:12 Cancún
  recorded_at: "2026-11-09T14:12:05Z",
  source: "pin",
  corrects_entry_id: null,
  photo_status: "taken",
  has_photo: true,
  reason: null,
  corrected_by_name: null,
  authorized_by_name: null,
  ...over,
});

const data = (entries: AttendanceEntry[]): AttendanceData => ({
  timezone: "America/Cancun",
  settings: DEFAULT_ATTENDANCE_SETTINGS,
  staff,
  entries,
  slots: [],
});

const COLUMNS = ["datetime", "name", "role", "kind", "source", "reason", "correctedBy", "authorizedBy", "state"];

describe("entriesCsv", () => {
  const labels = labelsOf(ENTRIES_LABEL_KEYS);
  const range = { from: "2026-11-09", to: "2026-11-15" };
  const body = (csv: string) => csv.replace("﻿", "").split("\r\n");

  it("fecha y hora locales de la sucursal, tipo, origen y estado", () => {
    const [header, row] = body(entriesCsv(data([entry({})]), labels, range));
    expect(header).toBe(COLUMNS.map((k) => `"L:${k}"`).join(","));
    expect(row).toBe('"2026-11-09 09:12","Ana","Mesera","L:kindIn","L:sourcePin","","","","L:stateActive"');
  });

  it("no lleva fotos, estado de foto, PIN ni identificadores", () => {
    const csv = entriesCsv(data([entry({ id: "entrada-secreta" })]), labels, range);
    expect(csv).not.toContain("entrada-secreta");
    expect(csv).not.toContain("taken");
    expect(csv).not.toMatch(/photo|pin_hash/i);
    expect(ENTRIES_LABEL_KEYS.slice(0, 9)).toEqual(COLUMNS);
  });

  it("la sustituida sale marcada; la corrección con motivo, quién corrigió y quién autorizó", () => {
    const original = entry({ id: "e1" });
    const fix = entry({
      id: "e2",
      source: "correction",
      corrects_entry_id: "e1",
      occurred_at: "2026-11-09T14:05:00Z",
      reason: "Checó tarde, la fila",
      corrected_by_name: "Dueño, Luis",
      authorized_by_name: "Gerente",
    });
    const rows = body(entriesCsv(data([original, fix]), labels, range)).slice(1);
    expect(rows).toHaveLength(2);
    // Ordenadas por la hora: la corrección (09:05) antes que la original (09:12).
    expect(rows[0]).toContain('"L:sourceCorrection","Checó tarde, la fila","Dueño, Luis","Gerente","L:stateActive"');
    expect(rows[1]).toContain("L:stateSuperseded");
  });

  it("la anulación sale como su propia fila y marca la sustituida", () => {
    const csv = entriesCsv(
      data([entry({ id: "e1" }), entry({ id: "e2", kind: "void", source: "correction", corrects_entry_id: "e1", reason: "Error" })]),
      labels,
      range,
    );
    expect(csv).toContain("L:kindVoid");
    expect(csv).toContain("L:stateVoid");
    expect(csv).toContain("L:stateSuperseded");
  });

  it("solo las del rango por fecha local (no por UTC) y en orden", () => {
    const late = entry({ id: "e3", occurred_at: "2026-11-16T03:30:00Z" }); // 22:30 del 15 en Cancún: dentro
    const outside = entry({ id: "e4", occurred_at: "2026-11-16T05:30:00Z" }); // 00:30 del 16: fuera
    const before = entry({ id: "e5", occurred_at: "2026-11-09T04:30:00Z" }); // 23:30 del 8: fuera
    const lines = body(entriesCsv(data([outside, late, before, entry({})]), labels, range)).slice(1);
    expect(lines.map((l) => l.slice(0, 18))).toEqual(['"2026-11-09 09:12"', '"2026-11-15 22:30"']);
  });

  it("nombre, puesto y motivo con fórmulas van escapados", () => {
    const csv = entriesCsv(
      data([entry({ staff_id: "s2", reason: "=1+1", corrected_by_name: "@yo", authorized_by_name: "-x" })]),
      labels,
      range,
    );
    expect(csv).toContain(`"'=CMD|' /C calc'!A0","'+52 99"`);
    expect(csv).toContain(`"'=1+1","'@yo","'-x"`);
  });
});

describe("nombres de archivo", () => {
  it("solo con fechas válidas: nada del usuario entra al nombre", () => {
    expect(summaryFilename("2026-11-09")).toBe("asistencia-resumen-2026-11-09.csv");
    expect(entriesFilename("2026-11-09", "2026-11-15")).toBe("asistencia-checadas-2026-11-09_2026-11-15.csv");
  });
});

describe("textos del CSV (es y en)", () => {
  const get = (m: unknown, path: string) =>
    path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], m);

  it("cada etiqueta existe en es y en", () => {
    for (const k of SUMMARY_LABEL_KEYS) {
      expect(typeof get(es, `equipo.resumen.csv.summary.${k}`), k).toBe("string");
      expect(typeof get(en, `equipo.resumen.csv.summary.${k}`), k).toBe("string");
    }
    for (const k of ENTRIES_LABEL_KEYS) {
      expect(typeof get(es, `equipo.resumen.csv.entries.${k}`), k).toBe("string");
      expect(typeof get(en, `equipo.resumen.csv.entries.${k}`), k).toBe("string");
    }
  });
});
