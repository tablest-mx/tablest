// Cálculo de asistencia: función pura (sin base de datos ni imports de servidor).
// Recibe las filas crudas de `time_entries`, el horario y las reglas de la
// sucursal y devuelve, por persona y día local, horas, retardo, extra y estado.
// Todos los resultados son minutos enteros (floor de milisegundos / 60000).

import { addDays, localDate, weekStartOf, zonedToUtc } from "./time";

export type ClockEntry = {
  id: string;
  staff_id: string;
  kind: "in" | "out" | "void";
  occurred_at: string;
  source: "pin" | "correction";
  corrects_entry_id: string | null;
};

export type ScheduleSlot = {
  staff_id: string;
  work_date: string;
  starts_at: string | null;
  ends_at: string | null;
  is_rest: boolean;
};

export type AttendanceSettings = {
  late_tolerance_min: number;
  daily_hours_limit: number;
  weekly_hours_limit: number;
  early_clock_in_min: number;
  stale_open_hours: number;
  week_starts_on: number;
  overtime_outside_shift: boolean;
};

export const DEFAULT_ATTENDANCE_SETTINGS: AttendanceSettings = {
  late_tolerance_min: 10,
  daily_hours_limit: 8,
  weekly_hours_limit: 48,
  early_clock_in_min: 30,
  stale_open_hours: 16,
  week_starts_on: 1,
  overtime_outside_shift: false,
};

export type DayStatus = "complete" | "incomplete" | "no_clock_out" | "absent" | "rest" | "upcoming";

export type DayAttendance = {
  staffId: string;
  date: string;
  status: DayStatus;
  workedMin: number;
  lateMin: number;
  overtimeMin: number;
  outsideMin: number;
  firstIn: string | null;
  lastOut: string | null;
  pairs: { in: string; out: string | null }[];
  slot: ScheduleSlot | null;
};

export type WeekRow = {
  staffId: string;
  weekStart: string;
  workedMin: number;
  lateMin: number;
  lateDays: number;
  overtimeMin: number;
  absences: number;
  incompleteDays: number;
};

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

const ms = (iso: string) => Date.parse(iso);
const toMin = (millis: number) => Math.floor(millis / MINUTE_MS);

/**
 * Registros efectivos: sin las filas a las que apunta alguna corrección (`in`,
 * `out` o `void`) y sin las `void`. Orden `occurred_at`, luego `id`.
 */
export function effectiveEntries(entries: ClockEntry[]): ClockEntry[] {
  const superseded = new Set<string>();
  for (const e of entries) if (e.corrects_entry_id) superseded.add(e.corrects_entry_id);
  return entries
    .filter((e) => e.kind !== "void" && !superseded.has(e.id))
    .sort((a, b) => ms(a.occurred_at) - ms(b.occurred_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

type ShiftWindow = { slot: ScheduleSlot; start: number; end: number };

/** Inicio y fin del turno como instantes; `ends_at <= starts_at` termina al día siguiente. */
function shiftWindow(slot: ScheduleSlot, tz: string): ShiftWindow | null {
  if (slot.is_rest || !slot.starts_at || !slot.ends_at) return null;
  const startHm = slot.starts_at.slice(0, 5);
  const endHm = slot.ends_at.slice(0, 5);
  const endDate = endHm <= startHm ? addDays(slot.work_date, 1) : slot.work_date;
  return {
    slot,
    start: zonedToUtc(slot.work_date, startHm, tz).getTime(),
    end: zonedToUtc(endDate, endHm, tz).getTime(),
  };
}

type Pair = { in: ClockEntry; out: ClockEntry | null };

type DayBucket = { pairs: Pair[]; strayOut: boolean };

export function computeAttendance(
  entries: ClockEntry[],
  slots: ScheduleSlot[],
  settings: AttendanceSettings,
  tz: string,
  range: { from: string; to: string },
  now: Date,
): DayAttendance[] {
  const slotByKey = new Map<string, ScheduleSlot>();
  for (const s of slots) slotByKey.set(`${s.staff_id}|${s.work_date}`, s);

  const windowCache = new Map<ScheduleSlot, ShiftWindow | null>();
  const windowOf = (s: ScheduleSlot) => {
    if (!windowCache.has(s)) windowCache.set(s, shiftWindow(s, tz));
    return windowCache.get(s) ?? null;
  };

  const earlyMs = settings.early_clock_in_min * MINUTE_MS;

  /**
   * Día al que pertenece un instante: el del turno cuya ventana
   * `[inicio − early_clock_in_min, fin]` lo contiene (turnos del día local, del
   * anterior y del siguiente; si varios, el de inicio más cercano); si no, la
   * fecha local.
   */
  const dayFor = (staffId: string, at: number): string => {
    const local = localDate(new Date(at).toISOString(), tz);
    let best: ShiftWindow | null = null;
    for (const d of [addDays(local, -1), local, addDays(local, 1)]) {
      const s = slotByKey.get(`${staffId}|${d}`);
      const w = s ? windowOf(s) : null;
      if (!w || at < w.start - earlyMs || at > w.end) continue;
      if (!best || Math.abs(at - w.start) < Math.abs(at - best.start)) best = w;
    }
    return best ? best.slot.work_date : local;
  };

  // Emparejar por persona.
  const buckets = new Map<string, DayBucket>();
  const bucket = (staffId: string, date: string) => {
    const key = `${staffId}|${date}`;
    let b = buckets.get(key);
    if (!b) {
      b = { pairs: [], strayOut: false };
      buckets.set(key, b);
    }
    return b;
  };

  const byStaff = new Map<string, ClockEntry[]>();
  for (const e of effectiveEntries(entries)) {
    const list = byStaff.get(e.staff_id);
    if (list) list.push(e);
    else byStaff.set(e.staff_id, [e]);
  }

  for (const [staffId, list] of byStaff) {
    let open: ClockEntry | null = null;
    const close = (out: ClockEntry | null) => {
      if (!open) return;
      bucket(staffId, dayFor(staffId, ms(open.occurred_at))).pairs.push({ in: open, out });
      open = null;
    };
    for (const e of list) {
      if (e.kind === "in") {
        close(null); // una entrada con otra abierta deja la anterior sin salida
        open = e;
      } else if (open) {
        close(e);
      } else {
        bucket(staffId, dayFor(staffId, ms(e.occurred_at))).strayOut = true;
      }
    }
    close(null);
  }

  // Renglones: persona y día del rango con turno o con checadas.
  const keys = new Set<string>();
  for (const s of slots) keys.add(`${s.staff_id}|${s.work_date}`);
  for (const k of buckets.keys()) keys.add(k);

  const nowMs = now.getTime();
  const staleMs = settings.stale_open_hours * HOUR_MS;
  const rows: DayAttendance[] = [];

  for (const key of keys) {
    const sep = key.lastIndexOf("|");
    const staffId = key.slice(0, sep);
    const date = key.slice(sep + 1);
    if (date < range.from || date > range.to) continue;

    const slot = slotByKey.get(key) ?? null;
    const window = slot ? windowOf(slot) : null;
    const b = buckets.get(key) ?? { pairs: [], strayOut: false };
    const pairs = [...b.pairs].sort((x, y) => ms(x.in.occurred_at) - ms(y.in.occurred_at));

    let workedMs = 0;
    let insideMs = 0;
    let lastOut: string | null = null;
    for (const p of pairs) {
      if (!p.out) continue;
      const a = ms(p.in.occurred_at);
      const z = ms(p.out.occurred_at);
      workedMs += z - a;
      if (window) insideMs += Math.max(0, Math.min(z, window.end) - Math.max(a, window.start));
      if (!lastOut || z > ms(lastOut)) lastOut = p.out.occurred_at;
    }

    const workedMin = toMin(workedMs);
    const outsideMin = toMin(workedMs - insideMs);
    const firstIn = pairs.length > 0 ? pairs[0].in.occurred_at : null;

    let lateMin = 0;
    if (window && firstIn) {
      const late = toMin(ms(firstIn) - window.start);
      if (late > settings.late_tolerance_min) lateMin = late;
    }

    const overtimeMin = Math.max(
      0,
      workedMin - settings.daily_hours_limit * 60,
      settings.overtime_outside_shift ? outsideMin : 0,
    );

    let status: DayStatus;
    if (pairs.length === 0 && !b.strayOut) {
      if (!slot || slot.is_rest || !window) status = "rest";
      else status = nowMs > window.end ? "absent" : "upcoming";
    } else {
      const openPairs = pairs.filter((p) => !p.out);
      if (openPairs.some((p) => nowMs - ms(p.in.occurred_at) > staleMs)) status = "no_clock_out";
      else if (openPairs.length > 0 || b.strayOut) status = "incomplete";
      else status = "complete";
    }

    rows.push({
      staffId,
      date,
      status,
      workedMin,
      lateMin,
      overtimeMin,
      outsideMin,
      firstIn,
      lastOut,
      pairs: pairs.map((p) => ({ in: p.in.occurred_at, out: p.out ? p.out.occurred_at : null })),
      slot,
    });
  }

  return rows.sort((x, y) =>
    x.staffId < y.staffId ? -1 : x.staffId > y.staffId ? 1 : x.date < y.date ? -1 : x.date > y.date ? 1 : 0,
  );
}

/**
 * Resumen por persona y semana (`week_starts_on`). La extra semanal es la mayor
 * entre la suma de las extras diarias y lo trabajado sobre el límite semanal.
 */
export function weeklySummary(days: DayAttendance[], settings: AttendanceSettings): WeekRow[] {
  const weeks = new Map<string, WeekRow & { dailyOvertime: number }>();
  for (const d of days) {
    const weekStart = weekStartOf(d.date, settings.week_starts_on);
    const key = `${d.staffId}|${weekStart}`;
    let w = weeks.get(key);
    if (!w) {
      w = {
        staffId: d.staffId,
        weekStart,
        workedMin: 0,
        lateMin: 0,
        lateDays: 0,
        overtimeMin: 0,
        absences: 0,
        incompleteDays: 0,
        dailyOvertime: 0,
      };
      weeks.set(key, w);
    }
    w.workedMin += d.workedMin;
    w.lateMin += d.lateMin;
    if (d.lateMin > 0) w.lateDays += 1;
    w.dailyOvertime += d.overtimeMin;
    if (d.status === "absent") w.absences += 1;
    if (d.status === "incomplete" || d.status === "no_clock_out") w.incompleteDays += 1;
  }

  return [...weeks.values()]
    .map(({ dailyOvertime, ...w }) => ({
      ...w,
      overtimeMin: Math.max(dailyOvertime, w.workedMin - settings.weekly_hours_limit * 60, 0),
    }))
    .sort((x, y) =>
      x.staffId < y.staffId
        ? -1
        : x.staffId > y.staffId
          ? 1
          : x.weekStart < y.weekStart
            ? -1
            : x.weekStart > y.weekStart
              ? 1
              : 0,
    );
}
