import { describe, expect, it } from "vitest";
import {
  computeAttendance,
  DEFAULT_ATTENDANCE_SETTINGS,
  effectiveEntries,
  weeklySummary,
  type AttendanceSettings,
  type ClockEntry,
  type DayAttendance,
  type ScheduleSlot,
} from "@/lib/clock/attendance";
import { zonedToUtc } from "@/lib/clock/time";

const CANCUN = "America/Cancun";
const NEW_YORK = "America/New_York";

// 2026-11-09 es lunes; 2026-11-13, viernes.
const LATER = new Date("2026-12-01T00:00:00Z");

let seq = 0;
function entry(
  kind: ClockEntry["kind"],
  date: string,
  time: string,
  extra: Partial<ClockEntry> & { tz?: string } = {},
): ClockEntry {
  const { tz = CANCUN, ...rest } = extra;
  seq += 1;
  return {
    id: `e${String(seq).padStart(4, "0")}`,
    staff_id: "ana",
    kind,
    occurred_at: zonedToUtc(date, time, tz).toISOString(),
    source: "pin",
    corrects_entry_id: null,
    ...rest,
  };
}

const slot = (date: string, startsAt: string, endsAt: string, staffId = "ana"): ScheduleSlot => ({
  staff_id: staffId,
  work_date: date,
  starts_at: startsAt,
  ends_at: endsAt,
  is_rest: false,
});

const restDay = (date: string, staffId = "ana"): ScheduleSlot => ({
  staff_id: staffId,
  work_date: date,
  starts_at: null,
  ends_at: null,
  is_rest: true,
});

function run(
  entries: ClockEntry[],
  slots: ScheduleSlot[],
  opts: {
    from?: string;
    to?: string;
    now?: Date;
    tz?: string;
    settings?: Partial<AttendanceSettings>;
  } = {},
): DayAttendance[] {
  const from = opts.from ?? "2026-11-13";
  return computeAttendance(
    entries,
    slots,
    { ...DEFAULT_ATTENDANCE_SETTINGS, ...opts.settings },
    opts.tz ?? CANCUN,
    { from, to: opts.to ?? from },
    opts.now ?? LATER,
  );
}

function only(rows: DayAttendance[]): DayAttendance {
  expect(rows).toHaveLength(1);
  return rows[0];
}

describe("DEFAULT_ATTENDANCE_SETTINGS", () => {
  it("son los valores por omisión del plan", () => {
    expect(DEFAULT_ATTENDANCE_SETTINGS).toEqual({
      late_tolerance_min: 10,
      daily_hours_limit: 8,
      weekly_hours_limit: 48,
      early_clock_in_min: 30,
      stale_open_hours: 16,
      week_starts_on: 1,
      overtime_outside_shift: false,
    });
  });
});

describe("effectiveEntries", () => {
  it("quita las filas corregidas y las void, y ordena por occurred_at e id", () => {
    const a = entry("in", "2026-11-13", "09:12", { id: "b" });
    const fix = entry("in", "2026-11-13", "09:05", {
      id: "z",
      source: "correction",
      corrects_entry_id: "b",
    });
    const out = entry("out", "2026-11-13", "17:00", { id: "c" });
    const dup = entry("out", "2026-11-13", "17:00", { id: "a" });
    const voided = entry("void", "2026-11-13", "17:00", {
      id: "v",
      source: "correction",
      corrects_entry_id: "c",
    });
    expect(effectiveEntries([out, voided, a, dup, fix]).map((e) => e.id)).toEqual(["z", "a"]);
  });

  it("una cadena de correcciones deja solo la última", () => {
    const a = entry("in", "2026-11-13", "09:12", { id: "a" });
    const b = entry("in", "2026-11-13", "09:05", { id: "b", source: "correction", corrects_entry_id: "a" });
    const c = entry("in", "2026-11-13", "09:01", { id: "c", source: "correction", corrects_entry_id: "b" });
    expect(effectiveEntries([c, a, b]).map((e) => e.id)).toEqual(["c"]);
  });
});

describe("computeAttendance: un día normal", () => {
  it("caso de la spec §0: 9:12 a 17:30 con turno de 9:00 a 17:00 da 498, 12 de retardo y 18 extra", () => {
    const inn = entry("in", "2026-11-13", "09:12");
    const out = entry("out", "2026-11-13", "17:30");
    const day = only(run([inn, out], [slot("2026-11-13", "09:00", "17:00")]));
    expect(day).toMatchObject({
      staffId: "ana",
      date: "2026-11-13",
      status: "complete",
      workedMin: 498,
      lateMin: 12,
      overtimeMin: 18,
      outsideMin: 30,
      firstIn: inn.occurred_at,
      lastOut: out.occurred_at,
      pairs: [{ in: inn.occurred_at, out: out.occurred_at }],
    });
    expect(day.slot).toEqual(slot("2026-11-13", "09:00", "17:00"));
  });

  it("entrada 9:10 con tolerancia 10: lateMin 0; 9:11: 11 (se cuenta desde el inicio)", () => {
    const shift = [slot("2026-11-13", "09:00", "17:00")];
    const at910 = only(run([entry("in", "2026-11-13", "09:10"), entry("out", "2026-11-13", "17:00")], shift));
    expect(at910.lateMin).toBe(0);
    const at911 = only(run([entry("in", "2026-11-13", "09:11"), entry("out", "2026-11-13", "17:00")], shift));
    expect(at911.lateMin).toBe(11);
  });

  it("los segundos no cuentan: 9:10:59 sigue dentro de la tolerancia", () => {
    const inn = entry("in", "2026-11-13", "09:10");
    inn.occurred_at = new Date(Date.parse(inn.occurred_at) + 59_000).toISOString();
    const day = only(run([inn, entry("out", "2026-11-13", "17:00")], [slot("2026-11-13", "09:00", "17:00")]));
    expect(day.lateMin).toBe(0);
  });

  it("los minutos trabajados se truncan (floor del total en milisegundos)", () => {
    const inn = entry("in", "2026-11-13", "09:00");
    const out = entry("out", "2026-11-13", "10:00");
    out.occurred_at = new Date(Date.parse(out.occurred_at) - 1).toISOString();
    expect(only(run([inn, out], [])).workedMin).toBe(59);
  });

  it("sin turno: todo es outsideMin, sin retardo, y el límite diario sigue aplicando", () => {
    const day = only(run([entry("in", "2026-11-13", "08:00"), entry("out", "2026-11-13", "17:00")], []));
    expect(day).toMatchObject({
      status: "complete",
      workedMin: 540,
      lateMin: 0,
      outsideMin: 540,
      overtimeMin: 60,
      slot: null,
    });
  });

  it("varios pares en un día suman y lastOut es la última salida", () => {
    const out2 = entry("out", "2026-11-13", "17:00");
    const day = only(
      run(
        [
          entry("in", "2026-11-13", "09:00"),
          entry("out", "2026-11-13", "13:00"),
          entry("in", "2026-11-13", "14:00"),
          out2,
        ],
        [slot("2026-11-13", "09:00", "17:00")],
      ),
    );
    expect(day).toMatchObject({ workedMin: 420, overtimeMin: 0, outsideMin: 0, status: "complete", lastOut: out2.occurred_at });
    expect(day.pairs).toHaveLength(2);
  });
});

describe("computeAttendance: entradas sin salida", () => {
  const inn = entry("in", "2026-11-13", "09:00");
  const inAt = Date.parse(inn.occurred_at);

  it("entrada sin salida hace 3 h: incomplete y 0 minutos", () => {
    const day = only(run([inn], [slot("2026-11-13", "09:00", "17:00")], { now: new Date(inAt + 3 * 3_600_000) }));
    expect(day).toMatchObject({
      status: "incomplete",
      workedMin: 0,
      firstIn: inn.occurred_at,
      lastOut: null,
      pairs: [{ in: inn.occurred_at, out: null }],
    });
  });

  it("entrada sin salida hace 17 h: no_clock_out", () => {
    const day = only(run([inn], [slot("2026-11-13", "09:00", "17:00")], { now: new Date(inAt + 17 * 3_600_000) }));
    expect(day.status).toBe("no_clock_out");
    expect(day.workedMin).toBe(0);
  });

  it("dos entradas seguidas: la primera queda sin salida y la segunda se empareja", () => {
    const first = entry("in", "2026-11-13", "09:00");
    const second = entry("in", "2026-11-13", "09:30");
    const out = entry("out", "2026-11-13", "17:00");
    const day = only(run([first, second, out], [slot("2026-11-13", "09:00", "17:00")]));
    expect(day.pairs).toEqual([
      { in: first.occurred_at, out: null },
      { in: second.occurred_at, out: out.occurred_at },
    ]);
    expect(day.workedMin).toBe(450);
    expect(day.firstIn).toBe(first.occurred_at);
    expect(day.status).toBe("no_clock_out");
  });

  it("dos entradas seguidas recientes: incomplete mientras no pase stale_open_hours", () => {
    const first = entry("in", "2026-11-13", "09:00");
    const second = entry("in", "2026-11-13", "09:30");
    const out = entry("out", "2026-11-13", "12:00");
    const day = only(
      run([first, second, out], [], { now: new Date(Date.parse(first.occurred_at) + 4 * 3_600_000) }),
    );
    expect(day.status).toBe("incomplete");
    expect(day.workedMin).toBe(150);
  });

  it("una salida sin entrada abierta marca el día incomplete y se ignora", () => {
    const out = entry("out", "2026-11-13", "08:00");
    const day = only(
      run(
        [out, entry("in", "2026-11-13", "09:00"), entry("out", "2026-11-13", "17:00")],
        [slot("2026-11-13", "09:00", "17:00")],
      ),
    );
    expect(day).toMatchObject({ status: "incomplete", workedMin: 480 });
    expect(day.pairs).toHaveLength(1);
  });

  it("una salida suelta en un día con turno no lo vuelve falta", () => {
    const day = only(run([entry("out", "2026-11-13", "17:00")], [slot("2026-11-13", "09:00", "17:00")]));
    expect(day).toMatchObject({ status: "incomplete", workedMin: 0, pairs: [], firstIn: null });
  });
});

describe("computeAttendance: turnos que cruzan medianoche", () => {
  it("turno 22:00–06:00: entrada 21:40 del lunes y salida 6:05 del martes suman al lunes", () => {
    const inn = entry("in", "2026-11-09", "21:40");
    const out = entry("out", "2026-11-10", "06:05");
    const rows = run([inn, out], [slot("2026-11-09", "22:00", "06:00")], {
      from: "2026-11-09",
      to: "2026-11-10",
    });
    const day = only(rows);
    expect(day).toMatchObject({
      date: "2026-11-09",
      status: "complete",
      workedMin: 505,
      lateMin: 0,
      outsideMin: 25,
      overtimeMin: 25,
      lastOut: out.occurred_at,
    });
  });

  it("la entrada después de medianoche dentro del turno de ayer también suma a ayer, con retardo", () => {
    const rows = run(
      [entry("in", "2026-11-10", "00:20"), entry("out", "2026-11-10", "06:00")],
      [slot("2026-11-09", "22:00", "06:00")],
      { from: "2026-11-09", to: "2026-11-10" },
    );
    expect(only(rows)).toMatchObject({ date: "2026-11-09", lateMin: 140, workedMin: 340 });
  });

  it("entrada 21:20 (antes de early_clock_in_min) va a la fecha local", () => {
    // Turno del martes que empieza a las 00:10: una entrada a las 23:50 del lunes
    // (20 min antes) es de ese turno; una a las 23:30 (40 min antes) no.
    const shift = [slot("2026-11-10", "00:10", "08:00")];
    const range = { from: "2026-11-09", to: "2026-11-10" };
    const early = run([entry("in", "2026-11-09", "23:50"), entry("out", "2026-11-10", "08:00")], shift, range);
    expect(only(early)).toMatchObject({ date: "2026-11-10", status: "complete", workedMin: 490, lateMin: 0 });

    const tooEarly = run([entry("in", "2026-11-09", "23:30"), entry("out", "2026-11-10", "08:00")], shift, range);
    expect(tooEarly.map((d) => [d.date, d.status, d.workedMin])).toEqual([
      ["2026-11-09", "complete", 510],
      ["2026-11-10", "absent", 0],
    ]);
    expect(tooEarly[0].slot).toBeNull();

    // El caso literal: turno 22:00 y entrada 21:20 se queda en la fecha local (el lunes).
    const literal = run(
      [entry("in", "2026-11-09", "21:20"), entry("out", "2026-11-10", "06:00")],
      [slot("2026-11-09", "22:00", "06:00")],
      range,
    );
    expect(only(literal)).toMatchObject({ date: "2026-11-09", workedMin: 520, lateMin: 0, outsideMin: 40 });
  });

  it("dos turnos seguidos: cada entrada va al turno cuya ventana la contiene", () => {
    const rows = run(
      [
        entry("in", "2026-11-09", "22:00"),
        entry("out", "2026-11-10", "06:00"),
        entry("in", "2026-11-10", "21:55"),
        entry("out", "2026-11-11", "06:00"),
      ],
      [slot("2026-11-09", "22:00", "06:00"), slot("2026-11-10", "22:00", "06:00")],
      { from: "2026-11-09", to: "2026-11-11" },
    );
    expect(rows.map((d) => [d.date, d.workedMin])).toEqual([
      ["2026-11-09", 480],
      ["2026-11-10", 485],
    ]);
  });
});

describe("computeAttendance: faltas, descansos y rango", () => {
  const shift = [slot("2026-11-13", "09:00", "17:00")];

  it("turno asignado sin checadas en día pasado: absent; hoy antes del fin: upcoming", () => {
    expect(only(run([], shift)).status).toBe("absent");
    const today = only(run([], shift, { now: new Date("2026-11-13T20:00:00Z") }));
    expect(today).toMatchObject({ status: "upcoming", workedMin: 0, lateMin: 0, pairs: [], firstIn: null });
    expect(only(run([], shift, { now: new Date("2026-11-13T22:01:00Z") })).status).toBe("absent");
  });

  it("un turno anulado por completo (void) vuelve a ser falta", () => {
    const inn = entry("in", "2026-11-13", "09:00");
    const out = entry("out", "2026-11-13", "17:00");
    const v1 = entry("void", "2026-11-13", "09:00", { source: "correction", corrects_entry_id: inn.id });
    const v2 = entry("void", "2026-11-13", "17:00", { source: "correction", corrects_entry_id: out.id });
    expect(only(run([inn, out, v1, v2], shift)).status).toBe("absent");
  });

  it("descanso sin checadas: rest", () => {
    expect(only(run([], [restDay("2026-11-13")]))).toMatchObject({ status: "rest", workedMin: 0, overtimeMin: 0 });
  });

  it("descanso con checadas: todo es outsideMin y cuenta como extra solo con overtime_outside_shift", () => {
    const entries = [entry("in", "2026-11-13", "10:00"), entry("out", "2026-11-13", "14:00")];
    const off = only(run(entries, [restDay("2026-11-13")]));
    expect(off).toMatchObject({ status: "complete", workedMin: 240, outsideMin: 240, overtimeMin: 0, lateMin: 0 });
    const on = only(run(entries, [restDay("2026-11-13")], { settings: { overtime_outside_shift: true } }));
    expect(on.overtimeMin).toBe(240);
  });

  it("overtime_outside_shift cuenta lo trabajado fuera del turno aunque no pase del límite diario", () => {
    const entries = [entry("in", "2026-11-13", "08:30"), entry("out", "2026-11-13", "15:00")];
    const shifted = [slot("2026-11-13", "09:00", "17:00")];
    expect(only(run(entries, shifted)).overtimeMin).toBe(0);
    expect(only(run(entries, shifted, { settings: { overtime_outside_shift: true } }))).toMatchObject({
      workedMin: 390,
      outsideMin: 30,
      overtimeMin: 30,
    });
  });

  it("un renglón por persona y día con turno o checadas, ordenado por staffId y fecha, solo dentro del rango", () => {
    const rows = run(
      [
        entry("in", "2026-11-12", "09:00", { staff_id: "bruno" }),
        entry("out", "2026-11-12", "17:00", { staff_id: "bruno" }),
        entry("in", "2026-11-11", "09:00", { staff_id: "ana" }), // fuera del rango
        entry("out", "2026-11-11", "17:00", { staff_id: "ana" }),
      ],
      [
        slot("2026-11-13", "09:00", "17:00", "ana"),
        slot("2026-11-12", "09:00", "17:00", "ana"),
        slot("2026-11-14", "09:00", "17:00", "ana"), // fuera del rango
      ],
      { from: "2026-11-12", to: "2026-11-13" },
    );
    expect(rows.map((d) => [d.staffId, d.date, d.status])).toEqual([
      ["ana", "2026-11-12", "absent"],
      ["ana", "2026-11-13", "absent"],
      ["bruno", "2026-11-12", "complete"],
    ]);
  });
});

describe("computeAttendance: correcciones aplicadas", () => {
  it("una corrección reemplaza la hora y una void quita el par", () => {
    const shift = [slot("2026-11-13", "09:00", "17:00")];
    const inn = entry("in", "2026-11-13", "09:12");
    const fix = entry("in", "2026-11-13", "09:05", { source: "correction", corrects_entry_id: inn.id });
    const out = entry("out", "2026-11-13", "17:00");
    const extraIn = entry("in", "2026-11-13", "18:00");
    const extraOut = entry("out", "2026-11-13", "18:30");
    const voidIn = entry("void", "2026-11-13", "18:00", { source: "correction", corrects_entry_id: extraIn.id });
    const voidOut = entry("void", "2026-11-13", "18:30", { source: "correction", corrects_entry_id: extraOut.id });

    const before = only(run([inn, out, extraIn, extraOut], shift));
    expect(before).toMatchObject({ workedMin: 498, lateMin: 12, outsideMin: 30 });
    expect(before.pairs).toHaveLength(2);

    const after = only(run([inn, fix, out, extraIn, extraOut, voidIn, voidOut], shift));
    expect(after).toMatchObject({
      status: "complete",
      workedMin: 475,
      lateMin: 0,
      outsideMin: 0,
      firstIn: fix.occurred_at,
      lastOut: out.occurred_at,
    });
    expect(after.pairs).toEqual([{ in: fix.occurred_at, out: out.occurred_at }]);
  });

  it("una salida olvidada agregada por corrección cierra el día", () => {
    const inn = entry("in", "2026-11-13", "09:00");
    const added = entry("out", "2026-11-13", "17:00", { source: "correction" });
    expect(only(run([inn], []))).toMatchObject({ status: "no_clock_out", workedMin: 0 });
    expect(only(run([inn, added], []))).toMatchObject({ status: "complete", workedMin: 480 });
  });
});

describe("computeAttendance: zonas horarias y horario de verano", () => {
  it("jornada que cruza el cambio de horario en America/New_York cuenta las horas reales", () => {
    const ny = { tz: NEW_YORK };
    // 31 oct → 1 nov 2026: el reloj se atrasa una hora (de 22:00 a 06:00 son 9 h reales).
    const fallBack = run(
      [entry("in", "2026-10-31", "22:00", ny), entry("out", "2026-11-01", "06:00", ny)],
      [slot("2026-10-31", "22:00", "06:00")],
      { tz: NEW_YORK, from: "2026-10-31", to: "2026-11-01" },
    );
    expect(only(fallBack)).toMatchObject({
      date: "2026-10-31",
      workedMin: 540,
      lateMin: 0,
      outsideMin: 0,
      overtimeMin: 60,
      status: "complete",
    });

    // 7 → 8 mar 2026: el reloj se adelanta una hora (7 h reales).
    const springForward = run(
      [entry("in", "2026-03-07", "22:00", ny), entry("out", "2026-03-08", "06:00", ny)],
      [slot("2026-03-07", "22:00", "06:00")],
      { tz: NEW_YORK, from: "2026-03-07", to: "2026-03-08" },
    );
    expect(only(springForward)).toMatchObject({ date: "2026-03-07", workedMin: 420, overtimeMin: 0, outsideMin: 0 });
  });

  it("la misma jornada en America/Cancun (sin horario de verano) son 8 h", () => {
    const rows = run(
      [entry("in", "2026-10-31", "22:00"), entry("out", "2026-11-01", "06:00")],
      [slot("2026-10-31", "22:00", "06:00")],
      { from: "2026-10-31", to: "2026-11-01" },
    );
    expect(only(rows)).toMatchObject({ workedMin: 480, overtimeMin: 0 });
  });

  it("la fecha del día es la local de la sucursal, no la UTC", () => {
    // 20:00 de Cancún del 13 = 01:00Z del 14.
    const rows = run([entry("in", "2026-11-13", "20:00"), entry("out", "2026-11-13", "23:00")], []);
    expect(only(rows)).toMatchObject({ date: "2026-11-13", workedMin: 180 });
  });

  it("retardo correcto en New York el día del cambio de horario", () => {
    const ny = { tz: NEW_YORK };
    const rows = run(
      [entry("in", "2026-03-08", "09:15", ny), entry("out", "2026-03-08", "17:00", ny)],
      [slot("2026-03-08", "09:00", "17:00")],
      { tz: NEW_YORK, from: "2026-03-08" },
    );
    expect(only(rows)).toMatchObject({ lateMin: 15, workedMin: 465 });
  });
});

describe("weeklySummary", () => {
  function workDay(date: string, start: string, end: string, staffId = "ana"): ClockEntry[] {
    return [
      entry("in", date, start, { staff_id: staffId }),
      entry("out", date, end, { staff_id: staffId }),
    ];
  }

  it("semana con 5 días de 10 h: overtime semanal = max(Σ diario 600, 3000 − 2880) = 600", () => {
    const dates = ["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13"];
    const days = run(
      dates.flatMap((d) => workDay(d, "08:00", "18:00")),
      dates.map((d) => slot(d, "08:00", "18:00")),
      { from: "2026-11-09", to: "2026-11-15" },
    );
    expect(weeklySummary(days, DEFAULT_ATTENDANCE_SETTINGS)).toEqual([
      {
        staffId: "ana",
        weekStart: "2026-11-09",
        workedMin: 3000,
        lateMin: 0,
        lateDays: 0,
        overtimeMin: 600,
        absences: 0,
        incompleteDays: 0,
      },
    ]);
  });

  it("7 días de 7.5 h: sin extra diaria, el límite semanal da 3150 − 2880 = 270", () => {
    const dates = Array.from({ length: 7 }, (_, i) => `2026-11-${String(9 + i).padStart(2, "0")}`);
    const days = run(
      dates.flatMap((d) => workDay(d, "09:00", "16:30")),
      [],
      { from: "2026-11-09", to: "2026-11-15" },
    );
    const [week] = weeklySummary(days, DEFAULT_ATTENDANCE_SETTINGS);
    expect(week).toMatchObject({ workedMin: 3150, overtimeMin: 270 });
  });

  it("cuenta retardos, días con retardo, faltas y días incompletos, por persona y semana", () => {
    const entries = [
      ...workDay("2026-11-09", "09:12", "17:00"), // retardo 12
      ...workDay("2026-11-10", "09:20", "17:00"), // retardo 20
      entry("in", "2026-11-11", "09:00"), // sin salida
      // 12: falta
      ...workDay("2026-11-13", "09:00", "17:00"),
      ...workDay("2026-11-16", "09:00", "17:00"), // semana siguiente
      ...workDay("2026-11-10", "09:00", "17:00", "bruno"),
    ];
    const slots = ["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16"].map((d) =>
      slot(d, "09:00", "17:00"),
    );
    const days = run(entries, slots, { from: "2026-11-09", to: "2026-11-22" });
    expect(weeklySummary(days, DEFAULT_ATTENDANCE_SETTINGS)).toEqual([
      {
        staffId: "ana",
        weekStart: "2026-11-09",
        workedMin: 468 + 460 + 480,
        lateMin: 32,
        lateDays: 2,
        overtimeMin: 0,
        absences: 1,
        incompleteDays: 1,
      },
      {
        staffId: "ana",
        weekStart: "2026-11-16",
        workedMin: 480,
        lateMin: 0,
        lateDays: 0,
        overtimeMin: 0,
        absences: 0,
        incompleteDays: 0,
      },
      {
        staffId: "bruno",
        weekStart: "2026-11-09",
        workedMin: 480,
        lateMin: 0,
        lateDays: 0,
        overtimeMin: 0,
        absences: 0,
        incompleteDays: 0,
      },
    ]);
  });

  it("week_starts_on 7 agrupa desde el domingo", () => {
    const days = run(
      [...workDay("2026-11-14", "09:00", "17:00"), ...workDay("2026-11-15", "09:00", "17:00")],
      [],
      { from: "2026-11-14", to: "2026-11-15" },
    );
    const weeks = weeklySummary(days, { ...DEFAULT_ATTENDANCE_SETTINGS, week_starts_on: 7 });
    expect(weeks.map((w) => [w.weekStart, w.workedMin])).toEqual([
      ["2026-11-08", 480],
      ["2026-11-15", 480],
    ]);
  });
});
