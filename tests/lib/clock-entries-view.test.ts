import { describe, expect, it } from "vitest";
import {
  KIND_CODE,
  canCorrectEntry,
  correctionDraftProblem,
  correctionFingerprint,
  correctionScope,
  correctionTargetGone,
  dayRows,
  localInputToIso,
  nextCorrectionRequest,
  receiptMatches,
  todayLocal,
} from "@/lib/clock/entries-view";
import { DEFAULT_ATTENDANCE_SETTINGS } from "@/lib/clock/attendance";
import type { AttendanceData, AttendanceEntry } from "@/lib/clock/service";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";

const TZ = "America/Cancun"; // UTC-5 todo el año
const STAFF = "11111111-1111-4111-8111-111111111111";
const ENTRY = "22222222-2222-4222-8222-222222222222";

const entry = (over: Partial<AttendanceEntry> & { id: string }): AttendanceEntry => ({
  staff_id: STAFF,
  kind: "in",
  occurred_at: "2026-11-13T14:12:00Z", // 9:12 locales
  source: "pin",
  corrects_entry_id: null,
  recorded_at: "2026-11-13T14:12:01Z",
  photo_status: "none",
  has_photo: false,
  reason: null,
  corrected_by_name: null,
  authorized_by_name: null,
  ...over,
});

const data = (entries: AttendanceEntry[], over: Partial<AttendanceData> = {}): AttendanceData => ({
  timezone: TZ,
  settings: DEFAULT_ATTENDANCE_SETTINGS,
  staff: [
    { id: STAFF, name: "Ana", role_title: null, membership_id: null, active: true },
    { id: "33333333-3333-4333-8333-333333333333", name: "Beto", role_title: null, membership_id: null, active: true },
    { id: "44444444-4444-4444-8444-444444444444", name: "Carla", role_title: null, membership_id: null, active: false },
  ],
  entries,
  slots: [],
  ...over,
});

describe("correctionScope", () => {
  const at = "2026-11-13T22:30:00.000Z"; // 17:30 locales
  const minute = Date.parse(at) / 60000;

  it("una salida a las 17:30 locales da versión 2 e importe = minuto Unix", () => {
    const s = correctionScope({ staffId: STAFF, entryId: ENTRY, kind: "out", atIso: at, reason: "  Olvidó checar  " });
    expect(s).toEqual({ subject: ENTRY, version: 2, reason: "Olvidó checar", amount: minute });
    expect(KIND_CODE).toEqual({ in: 1, out: 2, void: 3 });
  });

  it("agregar (sin entryId) ata a la persona; reemplazar, a la checada", () => {
    const add = correctionScope({ staffId: STAFF, entryId: null, kind: "in", atIso: at, reason: "x" });
    expect(add?.subject).toBe(STAFF);
    expect(add?.version).toBe(1);
    const rep = correctionScope({ staffId: STAFF, entryId: ENTRY, kind: "in", atIso: at, reason: "x" });
    expect(rep?.subject).toBe(ENTRY);
  });

  it("void ata a la checada, versión 3 e importe null; sin entryId es null", () => {
    expect(correctionScope({ staffId: STAFF, entryId: ENTRY, kind: "void", atIso: null, reason: "duplicada" })).toEqual({
      subject: ENTRY,
      version: 3,
      reason: "duplicada",
      amount: null,
    });
    // la hora que traiga el borrador no cuenta en una anulación
    expect(correctionScope({ staffId: STAFF, entryId: ENTRY, kind: "void", atIso: at, reason: "d" })?.amount).toBeNull();
    expect(correctionScope({ staffId: STAFF, entryId: null, kind: "void", atIso: null, reason: "d" })).toBeNull();
  });

  it("motivo vacío, de más de 200 o con control: null", () => {
    const base = { staffId: STAFF, entryId: ENTRY, kind: "out" as const, atIso: at };
    expect(correctionScope({ ...base, reason: "   " })).toBeNull();
    expect(correctionScope({ ...base, reason: "a".repeat(201) })).toBeNull();
    expect(correctionScope({ ...base, reason: "a".repeat(200) })).not.toBeNull();
    expect(correctionScope({ ...base, reason: "a\nb" })).toBeNull();
  });

  it("hora con segundos, inválida o ausente (en in/out): null", () => {
    const base = { staffId: STAFF, entryId: ENTRY, kind: "in" as const, reason: "x" };
    expect(correctionScope({ ...base, atIso: "2026-11-13T22:30:15.000Z" })).toBeNull();
    expect(correctionScope({ ...base, atIso: "no es fecha" })).toBeNull();
    expect(correctionScope({ ...base, atIso: null })).toBeNull();
  });
});

describe("localInputToIso", () => {
  it("17:30 en Cancún es 22:30Z", () => {
    expect(localInputToIso("2026-11-13", "17:30", TZ)).toBe("2026-11-13T22:30:00.000Z");
  });
  it("entrada inválida: cadena vacía", () => {
    expect(localInputToIso("2026-11-13", "", TZ)).toBe("");
    expect(localInputToIso("", "09:00", TZ)).toBe("");
    expect(localInputToIso("2026-11-13", "25:00", TZ)).toBe("");
  });
});

describe("todayLocal", () => {
  it("usa la zona de la sucursal, no la del servidor", () => {
    expect(todayLocal(new Date("2026-11-13T04:30:00Z"), TZ)).toBe("2026-11-12");
    expect(todayLocal(new Date("2026-11-13T05:30:00Z"), TZ)).toBe("2026-11-13");
  });
});

describe("dayRows", () => {
  it("muestra la original tachada y la corrección con autor y autorizador", () => {
    const original = entry({ id: "e-orig", occurred_at: "2026-11-13T14:12:00Z" });
    const fix = entry({
      id: "e-fix",
      occurred_at: "2026-11-13T14:05:00Z",
      source: "correction",
      corrects_entry_id: "e-orig",
      reason: "llegó antes",
      corrected_by_name: "Gina",
      authorized_by_name: "Mario",
    });
    const rows = dayRows(data([original, fix]), "2026-11-13", new Date("2026-11-13T20:00:00Z"));
    const ana = rows.find((r) => r.staff.name === "Ana");
    expect(ana?.entries.map((e) => [e.id, e.superseded])).toEqual([
      ["e-fix", false],
      ["e-orig", true],
    ]);
    expect(ana?.entries[1].correctedBy).toBe("Gina");
    expect(ana?.entries[0].authorized_by_name).toBe("Mario");
    expect(ana?.entries[0].reason).toBe("llegó antes");
  });

  it("una anulación se muestra y la anulada queda tachada; nada desaparece", () => {
    const original = entry({ id: "e1" });
    const dup = entry({ id: "e2", occurred_at: "2026-11-13T14:12:30Z" });
    const voided = entry({
      id: "e3",
      kind: "void",
      source: "correction",
      corrects_entry_id: "e2",
      occurred_at: "2026-11-13T14:12:30Z",
      corrected_by_name: "Gina",
      authorized_by_name: "Mario",
      reason: "doble toque",
    });
    const rows = dayRows(data([original, dup, voided]), "2026-11-13", new Date("2026-11-13T20:00:00Z"));
    const ana = rows.find((r) => r.staff.name === "Ana")!;
    expect(ana.entries).toHaveLength(3);
    expect(ana.entries.find((e) => e.id === "e2")?.superseded).toBe(true);
    expect(ana.entries.find((e) => e.id === "e3")?.kind).toBe("void");
    expect(ana.entries.find((e) => e.id === "e1")?.superseded).toBe(false);
  });

  it("filtra por fecha LOCAL de la sucursal", () => {
    // 04:30Z del 13 = 23:30 del día 12 en Cancún
    const late = entry({ id: "e1", occurred_at: "2026-11-13T04:30:00Z" });
    const d12 = dayRows(data([late]), "2026-11-12", new Date("2026-11-13T20:00:00Z"));
    const d13 = dayRows(data([late]), "2026-11-13", new Date("2026-11-13T20:00:00Z"));
    expect(d12.find((r) => r.staff.name === "Ana")?.entries).toHaveLength(1);
    expect(d13.find((r) => r.staff.name === "Ana")?.entries).toHaveLength(0);
  });

  it("incluye activas siempre e inactivas solo si tienen checadas ese día; por nombre", () => {
    const carla = entry({ id: "c1", staff_id: "44444444-4444-4444-8444-444444444444" });
    const names = (d: AttendanceData) =>
      dayRows(d, "2026-11-13", new Date("2026-11-13T20:00:00Z")).map((r) => r.staff.name);
    expect(names(data([]))).toEqual(["Ana", "Beto"]);
    expect(names(data([carla]))).toEqual(["Ana", "Beto", "Carla"]);
  });

  it("trae el cálculo del día (horas y retardo) cuando hay turno", () => {
    const slot = { staff_id: STAFF, work_date: "2026-11-13", starts_at: "09:00", ends_at: "17:00", is_rest: false };
    const inn = entry({ id: "i", occurred_at: "2026-11-13T14:12:00Z" });
    const out = entry({ id: "o", kind: "out", occurred_at: "2026-11-13T22:30:00Z" });
    const rows = dayRows(data([inn, out], { slots: [slot] }), "2026-11-13", new Date("2026-11-14T12:00:00Z"));
    const day = rows.find((r) => r.staff.name === "Ana")?.day;
    expect(day?.workedMin).toBe(498);
    expect(day?.lateMin).toBe(12);
    expect(day?.status).toBe("complete");
  });
});

describe("canCorrectEntry y correctionTargetGone", () => {
  const orig = entry({ id: "a" });
  const fix = entry({ id: "b", source: "correction", corrects_entry_id: "a", kind: "in" });
  const voided = entry({ id: "v", source: "correction", kind: "void", corrects_entry_id: "zz" });

  it("no se corrige una anulación ni una ya corregida", () => {
    const d = data([orig, fix, voided]);
    expect(canCorrectEntry(d, "a")).toBe(false); // ya corregida
    expect(canCorrectEntry(d, "b")).toBe(true);
    expect(canCorrectEntry(d, "v")).toBe(false); // void
    expect(canCorrectEntry(d, "no-existe")).toBe(false);
  });

  it("correctionTargetGone: agregar nunca; reemplazar cuando la checada ya no es corregible", () => {
    const d = data([orig, fix]);
    expect(correctionTargetGone(d, null)).toBe(false);
    expect(correctionTargetGone(d, "a")).toBe(true);
    expect(correctionTargetGone(d, "b")).toBe(false);
  });
});

describe("correctionDraftProblem", () => {
  const now = Date.parse("2026-11-13T20:00:00Z"); // 15:00 locales
  const base = { kind: "out" as const, date: "2026-11-13", time: "14:30", reason: "olvidó", tz: TZ, nowMs: now };

  it("un borrador correcto no tiene problema", () => {
    expect(correctionDraftProblem({ ...base, originalIso: null })).toBeNull();
  });
  it("motivo vacío", () => {
    expect(correctionDraftProblem({ ...base, reason: " ", originalIso: null })).toBe("reason");
  });
  it("hora vacía o inválida", () => {
    expect(correctionDraftProblem({ ...base, time: "", originalIso: null })).toBe("time");
  });
  it("hora futura", () => {
    expect(correctionDraftProblem({ ...base, time: "15:01", originalIso: null })).toBe("future");
    expect(correctionDraftProblem({ ...base, time: "15:00", originalIso: null })).toBeNull();
  });
  it("a más de 24 h de la original", () => {
    expect(
      correctionDraftProblem({ ...base, date: "2026-11-11", time: "09:00", originalIso: "2026-11-13T14:12:00Z" }),
    ).toBe("range");
  });
  it("void solo necesita motivo", () => {
    expect(correctionDraftProblem({ ...base, kind: "void", time: "", date: "", originalIso: null })).toBeNull();
    expect(correctionDraftProblem({ ...base, kind: "void", reason: "", time: "", date: "", originalIso: null })).toBe(
      "reason",
    );
  });
});

describe("request_id del borrador", () => {
  const f = (over = {}) =>
    correctionFingerprint({ staffId: STAFF, entryId: ENTRY, kind: "out", atIso: "2026-11-13T22:30:00.000Z", reason: "x", ...over });

  it("la huella cambia con cualquier dato del borrador y no con espacios del motivo", () => {
    expect(f()).toBe(f({ reason: "  x " }));
    expect(f()).not.toBe(f({ reason: "y" }));
    expect(f()).not.toBe(f({ atIso: "2026-11-13T22:31:00.000Z" }));
    expect(f()).not.toBe(f({ kind: "in" }));
    expect(f()).not.toBe(f({ entryId: null }));
    expect(f()).not.toBe(f({ staffId: "otro" }));
  });

  it("primer envío conserva el id; mismo borrador lo conserva; otro borrador da uno nuevo", () => {
    let n = 0;
    const make = () => `nuevo-${++n}`;
    let s = { requestId: "id-0", bodyKey: null as string | null };
    s = nextCorrectionRequest(s, "A", make);
    expect(s).toEqual({ requestId: "id-0", bodyKey: "A" });
    s = nextCorrectionRequest(s, "A", make);
    expect(s.requestId).toBe("id-0");
    s = nextCorrectionRequest(s, "B", make);
    expect(s).toEqual({ requestId: "nuevo-1", bodyKey: "B" });
  });
});

describe("receiptMatches", () => {
  const scope = { subject: ENTRY, version: 2, reason: "x", amount: 100 };
  it("sirve solo para el mismo sujeto, versión, motivo e importe", () => {
    const r = { ...scope, id: "auth" };
    expect(receiptMatches(r, scope)).toBe(true);
    expect(receiptMatches(r, { ...scope, amount: 101 })).toBe(false);
    expect(receiptMatches(r, { ...scope, subject: STAFF })).toBe(false);
    expect(receiptMatches(r, { ...scope, version: 1 })).toBe(false);
    expect(receiptMatches(r, { ...scope, reason: "y" })).toBe(false);
    expect(receiptMatches(r, null)).toBe(false);
    expect(receiptMatches(null, scope)).toBe(false);
  });
});

describe("textos de Checadas", () => {
  const flat = (o: Record<string, unknown>, p = ""): string[] =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? flat(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`]));
  it("equipo.checadas tiene las mismas llaves en es y en", () => {
    const a = flat(es.equipo.checadas as Record<string, unknown>).sort();
    expect(a.length).toBeGreaterThan(10);
    expect(a).toEqual(flat(en.equipo.checadas as Record<string, unknown>).sort());
  });
});

describe("correctionFailurePlan", () => {
  it("conflict regenera el id y relee; failed conserva el id y relee; forbidden no relee", async () => {
    const { correctionFailurePlan } = await import("@/lib/clock/entries-view");
    expect(correctionFailurePlan("conflict")).toEqual({ reload: true, freshId: true });
    expect(correctionFailurePlan("stale")).toEqual({ reload: true, freshId: true });
    expect(correctionFailurePlan("failed")).toEqual({ reload: true, freshId: false });
    expect(correctionFailurePlan("forbidden")).toEqual({ reload: false, freshId: false });
    expect(correctionFailurePlan("invalid")).toEqual({ reload: false, freshId: false });
  });
});

describe("formatDuration y slotText", () => {
  it("formatea minutos", async () => {
    const { formatDuration, slotText } = await import("@/lib/clock/entries-view");
    expect(formatDuration(498)).toBe("8 h 18 min");
    expect(formatDuration(60)).toBe("1 h");
    expect(formatDuration(45)).toBe("45 min");
    expect(formatDuration(0)).toBe("0 min");
    expect(formatDuration(-5)).toBe("0 min");
    // Las unidades vienen de los textos (es/en), no del código.
    expect(formatDuration(498, { h: "hr", min: "m" })).toBe("8 hr 18 m");
    expect(formatDuration(60, { h: "hr", min: "m" })).toBe("1 hr");
    expect(formatDuration(45, { h: "hr", min: "m" })).toBe("45 m");
    expect(es.equipo.units).toEqual({ h: expect.any(String), min: expect.any(String) });
    expect(Object.keys(en.equipo.units)).toEqual(Object.keys(es.equipo.units));
    expect(slotText({ starts_at: "09:00:00", ends_at: "17:00", is_rest: false })).toBe("09:00–17:00");
    expect(slotText({ starts_at: null, ends_at: null, is_rest: true })).toBeNull();
    expect(slotText(null)).toBeNull();
  });
});
