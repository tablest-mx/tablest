import { describe, expect, it } from "vitest";
import {
  applySlot,
  buildGrid,
  copyPlan,
  crossesMidnight,
  dayLabel,
  nextWeekStart,
  parseSlotText,
  previousWeekStart,
  rulesFromDraft,
  rulesToDraft,
  settingsErrors,
  slotChange,
  slotLabel,
  weekDays,
  weekLoadRange,
  weekRangeLabel,
} from "@/lib/clock/schedule-view";
import { DEFAULT_ATTENDANCE_SETTINGS, type ScheduleSlot } from "@/lib/clock/attendance";
import type { StaffRow } from "@/lib/clock/service";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";

const ANA = "11111111-1111-4111-8111-111111111111";
const BETO = "22222222-2222-4222-8222-222222222222";
const CARLA = "33333333-3333-4333-8333-333333333333";

const staff = (id: string, name: string, active = true): StaffRow => ({
  id,
  name,
  role_title: null,
  membership_id: null,
  active,
});

const slot = (staff_id: string, work_date: string, starts_at: string | null, ends_at: string | null, is_rest = false): ScheduleSlot => ({
  staff_id,
  work_date,
  starts_at,
  ends_at,
  is_rest,
});

describe("weekDays y semanas", () => {
  it("siete fechas desde el lunes", () => {
    expect(weekDays("2026-11-09")).toEqual([
      "2026-11-09",
      "2026-11-10",
      "2026-11-11",
      "2026-11-12",
      "2026-11-13",
      "2026-11-14",
      "2026-11-15",
    ]);
  });

  it("cruza el fin de mes y de año", () => {
    expect(weekDays("2026-12-28").at(-1)).toBe("2027-01-03");
    expect(weekDays("2026-12-28")).toHaveLength(7);
  });

  it("semana anterior y siguiente siempre a siete días", () => {
    expect(previousWeekStart("2026-11-09")).toBe("2026-11-02");
    expect(nextWeekStart("2026-11-09")).toBe("2026-11-16");
    expect(previousWeekStart("2026-01-04")).toBe("2025-12-28");
    expect(nextWeekStart("2026-12-28")).toBe("2027-01-04");
  });

  it("el rango que se pide cubre la semana anterior y la actual (13 días, dentro del tope de 61)", () => {
    expect(weekLoadRange("2026-11-09")).toEqual({ from: "2026-11-02", to: "2026-11-15" });
  });

  it("etiquetas de día y de semana en es y en", () => {
    expect(dayLabel("2026-11-09", "es")).toMatch(/lun/i);
    expect(dayLabel("2026-11-09", "es")).toContain("9");
    expect(dayLabel("2026-11-09", "en")).toMatch(/mon/i);
    expect(weekRangeLabel("2026-11-09", "es")).toContain("15");
  });
});

describe("parseSlotText", () => {
  it("acepta horas con y sin minutos y con guion largo", () => {
    expect(parseSlotText("9:00-17:00")).toEqual({ startsAt: "09:00", endsAt: "17:00", isRest: false });
    expect(parseSlotText(" 9 - 17 ")).toEqual({ startsAt: "09:00", endsAt: "17:00", isRest: false });
    expect(parseSlotText("09:30–17:45")).toEqual({ startsAt: "09:30", endsAt: "17:45", isRest: false });
  });

  it("un turno que cruza medianoche es válido (fin <= inicio es el día siguiente)", () => {
    expect(parseSlotText("22:00-6:00")).toEqual({ startsAt: "22:00", endsAt: "06:00", isRest: false });
    expect(parseSlotText("20:00-00:00")).toEqual({ startsAt: "20:00", endsAt: "00:00", isRest: false });
  });

  it("descanso en español e inglés, sin importar mayúsculas", () => {
    expect(parseSlotText("descanso")).toEqual({ startsAt: null, endsAt: null, isRest: true });
    expect(parseSlotText("Rest")).toEqual({ startsAt: null, endsAt: null, isRest: true });
    expect(parseSlotText("  DESCANSO ")).toEqual({ startsAt: null, endsAt: null, isRest: true });
  });

  it("vacío borra el turno", () => {
    expect(parseSlotText("")).toEqual({ startsAt: null, endsAt: null, isRest: false });
    expect(parseSlotText("   ")).toEqual({ startsAt: null, endsAt: null, isRest: false });
  });

  it("rechaza horas imposibles, inicio igual a fin, segundos y basura", () => {
    expect(parseSlotText("25:00-26:00")).toBeNull();
    expect(parseSlotText("9-9")).toBeNull();
    expect(parseSlotText("9:00-9:00")).toBeNull();
    expect(parseSlotText("9:00:30-17:00")).toBeNull();
    expect(parseSlotText("9:60-17:00")).toBeNull();
    expect(parseSlotText("24:00-6:00")).toBeNull();
    expect(parseSlotText("9:00")).toBeNull();
    expect(parseSlotText("9:00-")).toBeNull();
    expect(parseSlotText("abc")).toBeNull();
    expect(parseSlotText("descanso 9-17")).toBeNull();
  });
});

describe("slotLabel y crossesMidnight", () => {
  it("nulo es vacío; turno en HH:MM; descanso con la palabra pedida", () => {
    expect(slotLabel(null)).toBe("");
    expect(slotLabel(slot(ANA, "2026-11-09", "09:00", "17:00"))).toBe("09:00-17:00");
    expect(slotLabel(slot(ANA, "2026-11-09", "09:00:00", "17:00:00"))).toBe("09:00-17:00");
    expect(slotLabel(slot(ANA, "2026-11-09", null, null, true))).toBe("descanso");
    expect(slotLabel(slot(ANA, "2026-11-09", null, null, true), "rest")).toBe("rest");
  });

  it("lo que se muestra se vuelve a leer igual", () => {
    for (const s of [slot(ANA, "2026-11-09", "22:00", "06:00"), slot(ANA, "2026-11-09", null, null, true)]) {
      const p = parseSlotText(slotLabel(s));
      expect(p).toEqual({ startsAt: s.starts_at, endsAt: s.ends_at, isRest: s.is_rest });
    }
  });

  it("detecta el turno que termina al día siguiente", () => {
    expect(crossesMidnight(slot(ANA, "2026-11-09", "22:00", "06:00"))).toBe(true);
    expect(crossesMidnight(slot(ANA, "2026-11-09", "20:00", "00:00"))).toBe(true);
    expect(crossesMidnight(slot(ANA, "2026-11-09", "09:00", "17:00"))).toBe(false);
    expect(crossesMidnight(slot(ANA, "2026-11-09", null, null, true))).toBe(false);
    expect(crossesMidnight(null)).toBe(false);
  });
});

describe("buildGrid", () => {
  const WEEK = "2026-11-09";
  const people = [staff(BETO, "Beto"), staff(ANA, "Ana"), staff(CARLA, "Carla", false)];

  it("ofrece solo a las personas activas, por nombre, con siete celdas", () => {
    const g = buildGrid(people, [], WEEK);
    expect(g.days).toHaveLength(7);
    expect(g.rows.map((r) => r.staff.name)).toEqual(["Ana", "Beto"]);
    expect(g.rows.every((r) => r.editable && r.cells.length === 7)).toBe(true);
  });

  it("una persona inactiva con turnos esa semana sale de solo lectura", () => {
    const g = buildGrid(people, [slot(CARLA, "2026-11-10", "09:00", "17:00")], WEEK);
    const carla = g.rows.find((r) => r.staff.id === CARLA);
    expect(carla?.editable).toBe(false);
    expect(carla?.cells[1].slot?.starts_at).toBe("09:00");
    expect(g.rows.at(-1)?.staff.id).toBe(CARLA);
  });

  it("una inactiva sin turnos esa semana no aparece", () => {
    const g = buildGrid(people, [slot(CARLA, "2026-11-20", "09:00", "17:00")], WEEK);
    expect(g.rows.some((r) => r.staff.id === CARLA)).toBe(false);
  });

  it("coloca cada turno en su día y deja vacío lo demás; ignora turnos de otras semanas", () => {
    const g = buildGrid(
      people,
      [
        slot(ANA, "2026-11-09", "09:00", "17:00"),
        slot(ANA, "2026-11-15", null, null, true),
        slot(ANA, "2026-11-08", "09:00", "17:00"),
        slot(ANA, "2026-11-16", "09:00", "17:00"),
      ],
      WEEK,
    );
    const ana = g.rows.find((r) => r.staff.id === ANA)!;
    expect(ana.cells.map((c) => c.date)).toEqual(weekDays(WEEK));
    expect(ana.cells[0].slot?.ends_at).toBe("17:00");
    expect(ana.cells[6].slot?.is_rest).toBe(true);
    expect(ana.cells.slice(1, 6).every((c) => c.slot === null)).toBe(true);
  });

  it("un turno que cruza medianoche queda en el día en que empieza", () => {
    const g = buildGrid(people, [slot(ANA, "2026-11-15", "22:00", "06:00")], WEEK);
    const ana = g.rows.find((r) => r.staff.id === ANA)!;
    expect(ana.cells[6].slot?.ends_at).toBe("06:00");
  });
});

describe("slotChange", () => {
  const cur = slot(ANA, "2026-11-09", "09:00", "17:00");

  it("el mismo texto no guarda nada", () => {
    expect(slotChange(cur, "9-17", ANA, "2026-11-09")).toEqual({ status: "same" });
    expect(slotChange(null, "", ANA, "2026-11-09")).toEqual({ status: "same" });
    expect(slotChange(slot(ANA, "2026-11-09", null, null, true), "Descanso", ANA, "2026-11-09")).toEqual({ status: "same" });
  });

  it("un horario nuevo se guarda", () => {
    expect(slotChange(cur, "10:00-18:00", ANA, "2026-11-09")).toEqual({
      status: "save",
      input: { staffId: ANA, workDate: "2026-11-09", startsAt: "10:00", endsAt: "18:00", isRest: false },
    });
  });

  it("vaciar borra el turno: horas nulas sin descanso", () => {
    expect(slotChange(cur, "", ANA, "2026-11-09")).toEqual({
      status: "save",
      input: { staffId: ANA, workDate: "2026-11-09", startsAt: null, endsAt: null, isRest: false },
    });
  });

  it("descanso se guarda sin horas", () => {
    expect(slotChange(cur, "descanso", ANA, "2026-11-09")).toEqual({
      status: "save",
      input: { staffId: ANA, workDate: "2026-11-09", startsAt: null, endsAt: null, isRest: true },
    });
  });

  it("de descanso a turno y de turno a otro que cruza medianoche", () => {
    const rest = slot(ANA, "2026-11-09", null, null, true);
    expect(slotChange(rest, "22:00-6:00", ANA, "2026-11-09")).toMatchObject({
      status: "save",
      input: { startsAt: "22:00", endsAt: "06:00", isRest: false },
    });
  });

  it("texto inválido no guarda", () => {
    expect(slotChange(cur, "9-9", ANA, "2026-11-09")).toEqual({ status: "invalid" });
    expect(slotChange(null, "25:00-26:00", ANA, "2026-11-09")).toEqual({ status: "invalid" });
  });
});

describe("applySlot", () => {
  const base = [slot(ANA, "2026-11-09", "09:00", "17:00"), slot(BETO, "2026-11-09", "10:00", "18:00")];

  it("reemplaza el turno de esa persona y día sin tocar los demás", () => {
    const next = applySlot(base, ANA, "2026-11-09", slot(ANA, "2026-11-09", "11:00", "19:00"));
    expect(next).toHaveLength(2);
    expect(next.find((s) => s.staff_id === ANA)?.starts_at).toBe("11:00");
    expect(next.find((s) => s.staff_id === BETO)?.starts_at).toBe("10:00");
    expect(base[0].starts_at).toBe("09:00");
  });

  it("agrega si no había y quita si el servidor devolvió nulo (borrado)", () => {
    expect(applySlot([], ANA, "2026-11-10", slot(ANA, "2026-11-10", "09:00", "17:00"))).toHaveLength(1);
    expect(applySlot(base, ANA, "2026-11-09", null).map((s) => s.staff_id)).toEqual([BETO]);
  });
});

describe("copyPlan", () => {
  const WEEK = "2026-11-09";
  const prev = "2026-11-02";
  const people = [staff(ANA, "Ana"), staff(BETO, "Beto", false)];

  it("cuenta los turnos de la semana anterior (solo personas activas) y los de esta", () => {
    const plan = copyPlan(
      people,
      [
        slot(ANA, "2026-11-02", "09:00", "17:00"),
        slot(ANA, "2026-11-03", null, null, true),
        slot(BETO, "2026-11-04", "09:00", "17:00"),
      ],
      WEEK,
    );
    expect(plan).toEqual({ fromWeekStart: prev, toWeekStart: WEEK, sourceCount: 2, targetCount: 0, canCopy: true });
  });

  it("no se puede copiar sin origen o con la semana ya llena", () => {
    expect(copyPlan(people, [], WEEK).canCopy).toBe(false);
    const full = copyPlan(
      people,
      [slot(ANA, "2026-11-02", "09:00", "17:00"), slot(ANA, "2026-11-09", "09:00", "17:00")],
      WEEK,
    );
    expect(full).toMatchObject({ sourceCount: 1, targetCount: 1, canCopy: false });
  });

  it("los turnos de una persona inactiva en esta semana también cuentan como semana con turnos", () => {
    expect(copyPlan(people, [slot(ANA, "2026-11-02", "09:00", "17:00"), slot(BETO, "2026-11-10", "09:00", "17:00")], WEEK).targetCount).toBe(1);
  });
});

describe("reglas de asistencia", () => {
  const ok = DEFAULT_ATTENDANCE_SETTINGS;

  it("los valores por omisión no tienen errores", () => {
    expect(settingsErrors(ok)).toEqual([]);
  });

  it("marca tolerancia 121 y semana 0 (y los demás límites)", () => {
    expect(settingsErrors({ ...ok, late_tolerance_min: 121 })).toEqual(["late_tolerance_min"]);
    expect(settingsErrors({ ...ok, week_starts_on: 0 })).toEqual(["week_starts_on"]);
    expect(settingsErrors({ ...ok, week_starts_on: 8 })).toEqual(["week_starts_on"]);
    expect(settingsErrors({ ...ok, daily_hours_limit: 0 })).toEqual(["daily_hours_limit"]);
    expect(settingsErrors({ ...ok, daily_hours_limit: 25 })).toEqual(["daily_hours_limit"]);
    expect(settingsErrors({ ...ok, weekly_hours_limit: 169 })).toEqual(["weekly_hours_limit"]);
    expect(settingsErrors({ ...ok, early_clock_in_min: 241 })).toEqual(["early_clock_in_min"]);
    expect(settingsErrors({ ...ok, stale_open_hours: 49 })).toEqual(["stale_open_hours"]);
    expect(settingsErrors({ ...ok, stale_open_hours: 0 })).toEqual(["stale_open_hours"]);
  });

  it("los límites exactos valen y lo no entero o no numérico no", () => {
    expect(settingsErrors({ ...ok, late_tolerance_min: 0, daily_hours_limit: 24, weekly_hours_limit: 168, early_clock_in_min: 240, stale_open_hours: 48, week_starts_on: 7 })).toEqual([]);
    expect(settingsErrors({ ...ok, late_tolerance_min: 1.5 })).toEqual(["late_tolerance_min"]);
    expect(settingsErrors({ ...ok, late_tolerance_min: Number.NaN })).toEqual(["late_tolerance_min"]);
  });

  it("el borrador de texto vuelve a las reglas y marca lo que no es un entero", () => {
    const d = rulesToDraft(ok);
    expect(d.late_tolerance_min).toBe("10");
    expect(d.overtime_outside_shift).toBe(false);
    expect(rulesFromDraft(d)).toEqual({ settings: ok, errors: [] });
    const bad = rulesFromDraft({ ...d, late_tolerance_min: "10.5", daily_hours_limit: "", weekly_hours_limit: "abc" });
    expect(bad.settings).toBeNull();
    expect(bad.errors).toEqual(["daily_hours_limit", "weekly_hours_limit", "late_tolerance_min"].sort((a, b) => order(a) - order(b)));
    const out = rulesFromDraft({ ...d, late_tolerance_min: "121" });
    expect(out.settings).toBeNull();
    expect(out.errors).toEqual(["late_tolerance_min"]);
  });
});

function order(k: string): number {
  return [
    "late_tolerance_min",
    "daily_hours_limit",
    "weekly_hours_limit",
    "early_clock_in_min",
    "stale_open_hours",
    "week_starts_on",
  ].indexOf(k);
}

describe("textos de Horarios", () => {
  const flat = (o: Record<string, unknown>, p = ""): string[] =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? flat(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`]));
  it("equipo.horarios tiene las mismas llaves en es y en", () => {
    const a = flat(es.equipo.horarios as Record<string, unknown>).sort();
    expect(a.length).toBeGreaterThan(20);
    expect(a).toEqual(flat(en.equipo.horarios as Record<string, unknown>).sort());
  });
});
