import { describe, expect, it } from "vitest";
import { DEFAULT_ATTENDANCE_SETTINGS } from "@/lib/clock/attendance";
import { buildSummary, isAlignedWeek, summaryRange } from "@/lib/clock/summary-view";
import type { AttendanceData, AttendanceEntry, StaffRow } from "@/lib/clock/service";

const staff = (id: string, name: string, active = true): StaffRow => ({
  id,
  name,
  role_title: null,
  membership_id: null,
  active,
});

let seq = 0;
const entry = (staffId: string, kind: "in" | "out", at: string, over: Partial<AttendanceEntry> = {}): AttendanceEntry => ({
  id: `e${++seq}`,
  staff_id: staffId,
  kind,
  occurred_at: at,
  recorded_at: at,
  source: "pin",
  corrects_entry_id: null,
  photo_status: "none",
  has_photo: false,
  reason: null,
  corrected_by_name: null,
  authorized_by_name: null,
  ...over,
});

const slot = (staffId: string, date: string, from = "09:00", to = "17:00") => ({
  staff_id: staffId,
  work_date: date,
  starts_at: from,
  ends_at: to,
  is_rest: false,
});

const base = (over: Partial<AttendanceData>): AttendanceData => ({
  timezone: "America/Cancun",
  settings: DEFAULT_ATTENDANCE_SETTINGS,
  staff: [],
  entries: [],
  slots: [],
  ...over,
});

const WEEK = "2026-11-09"; // lunes
const NOW = new Date("2026-11-14T18:00:00Z"); // sábado: la semana ya pasó casi toda

describe("buildSummary", () => {
  it("caso §0: 9:12 a 17:30 con turno 9-17 da 498 min, retardo 12 y extra 18", () => {
    const data = base({
      staff: [staff("a", "Ana")],
      slots: [slot("a", "2026-11-09")],
      entries: [entry("a", "in", "2026-11-09T14:12:00Z"), entry("a", "out", "2026-11-09T22:30:00Z")],
    });
    const s = buildSummary(data, WEEK, NOW);
    expect(s.weekStart).toBe(WEEK);
    expect(s.weekEnd).toBe("2026-11-15");
    expect(s.people).toHaveLength(1);
    expect(s.people[0].week).toMatchObject({
      workedMin: 498,
      lateMin: 12,
      lateDays: 1,
      overtimeMin: 18,
      absences: 0,
      incompleteDays: 0,
    });
    expect(s.people[0].days).toHaveLength(1);
    expect(s.people[0].flagged).toBe(0);
  });

  it("falta: turno pasado sin checadas cuenta como falta", () => {
    const data = base({ staff: [staff("a", "Ana")], slots: [slot("a", "2026-11-10")] });
    expect(buildSummary(data, WEEK, NOW).people[0].week.absences).toBe(1);
  });

  it("sin turnos ni checadas: la persona activa aparece con ceros", () => {
    const s = buildSummary(base({ staff: [staff("a", "Ana")] }), WEEK, NOW);
    expect(s.people).toHaveLength(1);
    expect(s.people[0].week).toMatchObject({ staffId: "a", weekStart: WEEK, workedMin: 0, absences: 0 });
    expect(s.people[0].days).toEqual([]);
  });

  it("día sin salida (entrada vieja): se marca no_clock_out, no se adivina la salida ni se suman horas", () => {
    const data = base({
      staff: [staff("b", "Beto")],
      slots: [slot("b", "2026-11-10")],
      entries: [entry("b", "in", "2026-11-10T14:00:00Z")],
    });
    const s = buildSummary(data, WEEK, NOW);
    expect(s.people[0].week.workedMin).toBe(0);
    expect(s.people[0].week.incompleteDays).toBe(1);
    expect(s.people[0].flagged).toBe(1);
    expect(s.people[0].days[0].status).toBe("no_clock_out");
    expect(s.noClockOut).toEqual([{ staffId: "b", name: "Beto", date: "2026-11-10" }]);
  });

  it("entrada reciente sin salida es incompleto (puede seguir dentro) y no entra a la lista de sin salida", () => {
    const now = new Date("2026-11-10T20:00:00Z");
    const data = base({
      staff: [staff("b", "Beto")],
      slots: [slot("b", "2026-11-10")],
      entries: [entry("b", "in", "2026-11-10T14:00:00Z")],
    });
    const s = buildSummary(data, WEEK, now);
    expect(s.people[0].days[0].status).toBe("incomplete");
    expect(s.people[0].flagged).toBe(1);
    expect(s.noClockOut).toEqual([]);
  });

  it("desactivada sin actividad no sale; desactivada con horas esa semana sí, marcada", () => {
    const data = base({
      staff: [staff("c", "Carla", false), staff("d", "Dana", false)],
      entries: [entry("d", "in", "2026-11-11T14:00:00Z"), entry("d", "out", "2026-11-11T20:00:00Z")],
    });
    const s = buildSummary(data, WEEK, NOW);
    expect(s.people.map((p) => p.staff.name)).toEqual(["Dana"]);
    expect(s.people[0].week.workedMin).toBe(360);
  });

  it("ordena por nombre y solo cuenta los días de la semana pedida", () => {
    const data = base({
      staff: [staff("z", "Zoe"), staff("a", "Ana")],
      slots: [slot("a", "2026-11-08"), slot("a", "2026-11-09"), slot("a", "2026-11-16")],
      entries: [],
    });
    const s = buildSummary(data, WEEK, NOW);
    expect(s.people.map((p) => p.staff.name)).toEqual(["Ana", "Zoe"]);
    expect(s.people[0].days.map((d) => d.date)).toEqual(["2026-11-09"]);
  });

  it("una semana que empieza en domingo respeta week_starts_on", () => {
    const data = base({
      settings: { ...DEFAULT_ATTENDANCE_SETTINGS, week_starts_on: 7 },
      staff: [staff("a", "Ana")],
      slots: [slot("a", "2026-11-08"), slot("a", "2026-11-14")],
    });
    const s = buildSummary(data, "2026-11-08", NOW);
    expect(s.weekEnd).toBe("2026-11-14");
    expect(s.people[0].days.map((d) => d.date)).toEqual(["2026-11-08", "2026-11-14"]);
  });

  it("el turno nocturno suma al día de inicio aunque la salida caiga en la semana siguiente", () => {
    const data = base({
      staff: [staff("a", "Ana")],
      slots: [slot("a", "2026-11-15", "22:00", "06:00")],
      entries: [entry("a", "in", "2026-11-16T03:00:00Z"), entry("a", "out", "2026-11-16T11:00:00Z")],
    });
    const s = buildSummary(data, WEEK, new Date("2026-11-20T00:00:00Z"));
    expect(s.people[0].week.workedMin).toBe(480);
    expect(s.people[0].days[0].date).toBe("2026-11-15");
  });
});

describe("isAlignedWeek y summaryRange", () => {
  it("el inicio de semana debe ser el de las reglas", () => {
    expect(isAlignedWeek("2026-11-09", DEFAULT_ATTENDANCE_SETTINGS)).toBe(true);
    expect(isAlignedWeek("2026-11-10", DEFAULT_ATTENDANCE_SETTINGS)).toBe(false);
    expect(isAlignedWeek("2026-11-08", { ...DEFAULT_ATTENDANCE_SETTINGS, week_starts_on: 7 })).toBe(true);
  });

  it("el rango pedido a la base son los siete días de la semana", () => {
    expect(summaryRange("2026-11-09")).toEqual({ from: "2026-11-09", to: "2026-11-15" });
  });
});
