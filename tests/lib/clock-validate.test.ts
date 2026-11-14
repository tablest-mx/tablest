import { describe, expect, it } from "vitest";
import { DEFAULT_ATTENDANCE_SETTINGS } from "@/lib/clock/attendance";
import {
  parseCorrectionInput,
  parseDate,
  parseMinuteIso,
  parsePin,
  parseRange,
  parseReason,
  parseSettings,
  parseSlotInput,
  parseStaffInput,
} from "@/lib/clock/service";

/**
 * Bloque 4, Tarea 5: validadores puros de la capa del reloj. Las acciones los usan ANTES de
 * pedir el contexto; la base vuelve a validar todo.
 */

const STAFF = "11111111-1111-4111-8111-111111111111";
const ENTRY = "22222222-2222-4222-8222-222222222222";
const REQ = "33333333-3333-4333-8333-333333333333";
const AUTH = "44444444-4444-4444-8444-444444444444";
const MEMBER = "55555555-5555-4555-8555-555555555555";

const correction = (over: Record<string, unknown> = {}) => ({
  staffId: STAFF,
  entryId: ENTRY,
  kind: "in",
  at: "2026-11-13T15:05:00.000Z",
  reason: "Olvidó checar",
  requestId: REQ,
  authorizationId: AUTH,
  ...over,
});

describe("PIN de checada", () => {
  it("acepta de 4 a 6 dígitos ASCII", () => {
    for (const pin of ["1234", "12345", "123456"]) expect(parsePin(pin)).toBe(pin);
  });

  it("'12a4', de 3 o de 7 dígitos, con espacios, dígitos no ASCII o no texto: invalid", () => {
    for (const pin of ["12a4", "123", "1234567", " 1234", "１２３４", 1234, null, undefined]) {
      expect(parsePin(pin), String(pin)).toBeNull();
    }
  });
});

describe("motivo", () => {
  it("se recorta y acepta de 1 a 200 caracteres", () => {
    expect(parseReason("  Olvidó checar  ")).toBe("Olvidó checar");
    expect(parseReason("x".repeat(200))).toBe("x".repeat(200));
  });

  it("vacío, de 201, con salto de línea, tabulador u otro control: invalid", () => {
    for (const r of ["", "   ", "x".repeat(201), "a\nb", "a\tb", "a\u0000b", "a\u0085b", 5, null]) {
      expect(parseReason(r), JSON.stringify(r)).toBeNull();
    }
  });
});

describe("hora de la corrección", () => {
  it("instante ISO en minuto exacto", () => {
    expect(parseMinuteIso("2026-11-13T15:05:00.000Z")).toBe("2026-11-13T15:05:00.000Z");
    expect(parseMinuteIso("2026-11-13T09:05:00-06:00")).toBe("2026-11-13T15:05:00.000Z");
  });

  it("con segundos o milisegundos, sin zona, mal formada o no texto: invalid", () => {
    for (const v of [
      "2026-11-13T15:05:30.000Z",
      "2026-11-13T15:05:00.500Z",
      "2026-11-13T15:05",
      "2026-11-13",
      "ayer",
      "2026-13-40T99:99:00Z",
      1_700_000_000_000,
      null,
    ]) {
      expect(parseMinuteIso(v), String(v)).toBeNull();
    }
  });
});

describe("corrección", () => {
  it("reemplazo, agregado y anulación bien formados", () => {
    expect(parseCorrectionInput(correction())).toEqual({
      staffId: STAFF,
      entryId: ENTRY,
      kind: "in",
      at: "2026-11-13T15:05:00.000Z",
      reason: "Olvidó checar",
      requestId: REQ,
      authorizationId: AUTH,
    });
    expect(parseCorrectionInput(correction({ entryId: null, kind: "out" }))?.entryId).toBeNull();
    expect(parseCorrectionInput(correction({ kind: "void", at: null }))?.kind).toBe("void");
  });

  it("motivo con control, hora con segundos y tipo desconocido: invalid", () => {
    expect(parseCorrectionInput(correction({ reason: "a\nb" }))).toBeNull();
    expect(parseCorrectionInput(correction({ at: "2026-11-13T15:05:01.000Z" }))).toBeNull();
    for (const kind of ["entrada", "IN", "", null]) {
      expect(parseCorrectionInput(correction({ kind })), String(kind)).toBeNull();
    }
  });

  it("void sin checada o con hora; agregar void; agregar o reemplazar sin hora: invalid", () => {
    expect(parseCorrectionInput(correction({ kind: "void", entryId: null, at: null }))).toBeNull();
    expect(parseCorrectionInput(correction({ kind: "void" }))).toBeNull();
    expect(parseCorrectionInput(correction({ at: null }))).toBeNull();
  });

  it("ids que no son uuid (persona, checada, request_id, comprobante): invalid", () => {
    for (const key of ["staffId", "entryId", "requestId", "authorizationId"]) {
      expect(parseCorrectionInput(correction({ [key]: "x" })), key).toBeNull();
    }
    expect(parseCorrectionInput(null)).toBeNull();
    expect(parseCorrectionInput("x")).toBeNull();
  });
});

describe("persona", () => {
  const base = { id: null, name: "Ana", roleTitle: "Cocina", membershipId: null, pin: "4321" };

  it("alta con PIN; edición sin PIN; puesto vacío a null; nombre recortado", () => {
    expect(parseStaffInput(base)).toEqual({ ...base, unlink: false });
    expect(parseStaffInput({ ...base, id: STAFF, pin: null, roleTitle: "  ", name: " Ana " })).toEqual({
      id: STAFF,
      name: "Ana",
      roleTitle: null,
      membershipId: null,
      pin: null,
      unlink: false,
    });
    expect(parseStaffInput({ ...base, membershipId: MEMBER })?.membershipId).toBe(MEMBER);
  });

  it("alta sin PIN o con PIN '12a4'; edición con PIN; nombre vacío, largo o con control: invalid", () => {
    expect(parseStaffInput({ ...base, pin: null })).toBeNull();
    expect(parseStaffInput({ ...base, pin: "12a4" })).toBeNull();
    expect(parseStaffInput({ ...base, pin: "1234567" })).toBeNull();
    expect(parseStaffInput({ ...base, id: STAFF })).toBeNull();
    for (const name of ["", "  ", "x".repeat(81), "A\nna"]) {
      expect(parseStaffInput({ ...base, name }), name).toBeNull();
    }
    expect(parseStaffInput({ ...base, roleTitle: "x".repeat(61) })).toBeNull();
  });

  it("quitar el enlace es explícito: solo al editar y sin membresía a la vez", () => {
    expect(parseStaffInput({ ...base, id: STAFF, pin: null, unlink: true })?.unlink).toBe(true);
    expect(parseStaffInput({ ...base, id: STAFF, pin: null, unlink: true, membershipId: MEMBER })).toBeNull();
    expect(parseStaffInput({ ...base, unlink: true })).toBeNull();
    expect(parseStaffInput({ ...base, id: STAFF, pin: null, unlink: "si" })).toBeNull();
  });
});

describe("fechas, rango y turno", () => {
  it("parseDate acepta fechas reales YYYY-MM-DD", () => {
    expect(parseDate("2026-11-13")).toBe("2026-11-13");
    for (const d of ["2026-02-30", "2026-11-13T00:00", "13/11/2026", "", null]) {
      expect(parseDate(d), String(d)).toBeNull();
    }
  });

  it("parseRange: de 0 a 61 días", () => {
    expect(parseRange("2026-11-01", "2026-11-01")).toEqual({ from: "2026-11-01", to: "2026-11-01" });
    expect(parseRange("2026-11-01", "2027-01-01")).toEqual({ from: "2026-11-01", to: "2027-01-01" });
    expect(parseRange("2026-11-01", "2027-01-02")).toBeNull();
    expect(parseRange("2026-11-02", "2026-11-01")).toBeNull();
  });

  it("parseSlotInput: turno, nocturno, descanso y borrar; horas con segundos o iguales: invalid", () => {
    const slot = { staffId: STAFF, workDate: "2026-11-16", startsAt: "09:00", endsAt: "17:00", isRest: false };
    expect(parseSlotInput(slot)).toEqual(slot);
    expect(parseSlotInput({ ...slot, startsAt: "22:00", endsAt: "06:00" })).not.toBeNull();
    expect(parseSlotInput({ ...slot, startsAt: null, endsAt: null, isRest: true })).not.toBeNull();
    expect(parseSlotInput({ ...slot, startsAt: null, endsAt: null })).not.toBeNull();
    for (const over of [
      { startsAt: "09:00:00" },
      { startsAt: "9:00" },
      { startsAt: "24:00" },
      { endsAt: "09:00" },
      { endsAt: null },
      { isRest: true },
      { isRest: "no" },
      { workDate: "2026-02-30" },
    ]) {
      expect(parseSlotInput({ ...slot, ...over }), JSON.stringify(over)).toBeNull();
    }
  });
});

describe("reglas de asistencia", () => {
  it("los valores por omisión son válidos", () => {
    expect(parseSettings(DEFAULT_ATTENDANCE_SETTINGS)).toEqual(DEFAULT_ATTENDANCE_SETTINGS);
  });

  it("tolerancia 121, semana 0, decimales, texto, llave de más o de menos: invalid", () => {
    const d = DEFAULT_ATTENDANCE_SETTINGS;
    for (const s of [
      { ...d, late_tolerance_min: 121 },
      { ...d, week_starts_on: 0 },
      { ...d, daily_hours_limit: 8.5 },
      { ...d, stale_open_hours: "16" },
      { ...d, overtime_outside_shift: 1 },
      { ...d, extra: 1 },
    ]) {
      expect(parseSettings(s), JSON.stringify(s)).toBeNull();
    }
    const { early_clock_in_min: _drop, ...missing } = d;
    void _drop;
    expect(parseSettings(missing)).toBeNull();
  });
});
