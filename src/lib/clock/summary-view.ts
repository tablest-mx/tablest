// Ayudantes puros de /equipo/resumen (sin React ni servidor): arma el resumen de una semana con
// `computeAttendance` y `weeklySummary` en la hora local de la sucursal. No rehace el cálculo:
// solo elige a quién mostrar y qué días marcar. Los días `incomplete` y `no_clock_out` se marcan
// y no suman horas (nunca se adivina una salida).

import {
  computeAttendance,
  weeklySummary,
  type AttendanceSettings,
  type DayAttendance,
  type WeekRow,
} from "./attendance";
import type { AttendanceData, StaffRow } from "./service";
import { addDays, weekStartOf } from "./time";

export type SummaryPerson = {
  staff: StaffRow;
  week: WeekRow;
  /** Días de la semana con turno o con checadas, por fecha. */
  days: DayAttendance[];
  /** Días `incomplete` o `no_clock_out` (los que hay que revisar). */
  flagged: number;
};

export type MissingClockOut = { staffId: string; name: string; date: string };

export type WeekSummary = {
  weekStart: string;
  weekEnd: string;
  people: SummaryPerson[];
  /** Días `no_clock_out`: conviene corregirlos en Checadas antes de exportar. */
  noClockOut: MissingClockOut[];
};

/** Rango que se pide a `attendance_between`: los siete días de la semana. */
export function summaryRange(weekStart: string): { from: string; to: string } {
  return { from: weekStart, to: addDays(weekStart, 6) };
}

/** La fecha es el primer día de semana según las reglas (si no, la semana se partiría en dos). */
export function isAlignedWeek(weekStart: string, settings: AttendanceSettings): boolean {
  return weekStartOf(weekStart, settings.week_starts_on) === weekStart;
}

const worked = (d: DayAttendance) => d.status === "complete" || d.status === "incomplete" || d.status === "no_clock_out";

/**
 * Resumen de la semana que empieza en `weekStart` (ya alineada con las reglas). Salen las
 * personas activas (con ceros si no tuvieron nada) y las desactivadas que trabajaron o dejaron
 * una entrada abierta esa semana. Orden por nombre.
 */
export function buildSummary(data: AttendanceData, weekStart: string, now: Date): WeekSummary {
  const range = summaryRange(weekStart);
  const days = computeAttendance(data.entries, data.slots, data.settings, data.timezone, range, now);
  const weeks = weeklySummary(days, data.settings).filter((w) => w.weekStart === weekStart);

  const people: SummaryPerson[] = [];
  const noClockOut: MissingClockOut[] = [];
  for (const staff of data.staff) {
    const own = days.filter((d) => d.staffId === staff.id).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    if (!staff.active && !own.some(worked)) continue;
    const week: WeekRow = weeks.find((w) => w.staffId === staff.id) ?? {
      staffId: staff.id,
      weekStart,
      workedMin: 0,
      lateMin: 0,
      lateDays: 0,
      overtimeMin: 0,
      absences: 0,
      incompleteDays: 0,
    };
    for (const d of own) {
      if (d.status === "no_clock_out") noClockOut.push({ staffId: staff.id, name: staff.name, date: d.date });
    }
    people.push({
      staff,
      week,
      days: own,
      flagged: own.filter((d) => d.status === "incomplete" || d.status === "no_clock_out").length,
    });
  }
  people.sort((a, b) => a.staff.name.localeCompare(b.staff.name) || a.staff.id.localeCompare(b.staff.id));
  noClockOut.sort((a, b) => a.name.localeCompare(b.name) || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { weekStart, weekEnd: range.to, people, noClockOut };
}
