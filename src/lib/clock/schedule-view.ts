// Ayudantes puros de /equipo/horarios (sin React ni servidor): días de la semana, lectura y
// escritura del texto de un turno, armado de la cuadrícula, semana a copiar y reglas de
// asistencia. Solo importa tipos del servicio para poder usarse también en el navegador.

import { DEFAULT_ATTENDANCE_SETTINGS, type AttendanceSettings, type ScheduleSlot } from "./attendance";
import type { SlotInput, StaffRow } from "./service";
import { addDays } from "./time";

// ------------------------------------------------------------------ semanas

/** Las siete fechas `YYYY-MM-DD` de la semana que empieza en `weekStart`. */
export function weekDays(weekStart: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}

export const previousWeekStart = (weekStart: string): string => addDays(weekStart, -7);
export const nextWeekStart = (weekStart: string): string => addDays(weekStart, 7);

/**
 * Rango que se pide a `attendance_between` para mostrar una semana: la anterior (para copiarla)
 * y la actual. 13 días: dentro del tope de 61 de la base.
 */
export function weekLoadRange(weekStart: string): { from: string; to: string } {
  return { from: previousWeekStart(weekStart), to: addDays(weekStart, 6) };
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", { ...options, timeZone: "UTC" });
    fmtCache.set(key, f);
  }
  return f;
}

/** "lun 9 nov" / "Mon, Nov 9": la fecha es de calendario (sin zona), por eso se formatea en UTC. */
export function dayLabel(date: string, locale: string): string {
  return fmt(locale, { weekday: "short", day: "numeric", month: "short" }).format(new Date(`${date}T00:00:00Z`));
}

/** "9 nov – 15 nov 2026" de la semana que empieza en `weekStart`. */
export function weekRangeLabel(weekStart: string, locale: string): string {
  const short = fmt(locale, { day: "numeric", month: "short" });
  const last = addDays(weekStart, 6);
  const year = fmt(locale, { year: "numeric" }).format(new Date(`${last}T00:00:00Z`));
  return `${short.format(new Date(`${weekStart}T00:00:00Z`))} – ${short.format(new Date(`${last}T00:00:00Z`))} ${year}`;
}

// ------------------------------------------------------------------ texto de un turno

export type ParsedSlot = { startsAt: string | null; endsAt: string | null; isRest: boolean };

const TIME = "(\\d{1,2})(?::(\\d{2}))?";
const RANGE = new RegExp(`^${TIME}\\s*[-\\u2013\\u2014]\\s*${TIME}$`);
const REST_WORDS = new Set(["descanso", "rest"]);

function hhmm(hour: string, minute: string | undefined): string | null {
  const h = Number(hour);
  const m = minute === undefined ? 0 : Number(minute);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h > 23 || m > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * Lee lo que se escribe en una celda: "9:00-17:00", "9-17", "22:00-6:00" (termina al día
 * siguiente), "descanso"/"rest" o vacío (borrar). null si no se entiende, si una hora es
 * imposible (24:00, minuto 60, segundos) o si inicio y fin son iguales (la base lo rechaza).
 */
export function parseSlotText(text: string): ParsedSlot | null {
  if (typeof text !== "string") return null;
  const t = text.trim().toLowerCase();
  if (t === "") return { startsAt: null, endsAt: null, isRest: false };
  if (REST_WORDS.has(t)) return { startsAt: null, endsAt: null, isRest: true };
  const m = RANGE.exec(t);
  if (!m) return null;
  const startsAt = hhmm(m[1], m[2]);
  const endsAt = hhmm(m[3], m[4]);
  if (startsAt === null || endsAt === null || startsAt === endsAt) return null;
  return { startsAt, endsAt, isRest: false };
}

/** Texto de la celda para un turno ("09:00-17:00", la palabra de descanso o vacío). */
export function slotLabel(slot: ScheduleSlot | null, restWord = "descanso"): string {
  if (!slot) return "";
  if (slot.is_rest) return restWord;
  if (!slot.starts_at || !slot.ends_at) return "";
  return `${slot.starts_at.slice(0, 5)}-${slot.ends_at.slice(0, 5)}`;
}

/** El turno termina al día siguiente (fin <= inicio, como lo calcula `computeAttendance`). */
export function crossesMidnight(slot: ScheduleSlot | null): boolean {
  if (!slot || slot.is_rest || !slot.starts_at || !slot.ends_at) return false;
  return slot.ends_at.slice(0, 5) <= slot.starts_at.slice(0, 5);
}

export type SlotChange = { status: "same" } | { status: "invalid" } | { status: "save"; input: SlotInput };

/** Qué hacer al terminar de editar una celda: nada, avisar que no se entiende, o guardar. */
export function slotChange(current: ScheduleSlot | null, text: string, staffId: string, workDate: string): SlotChange {
  const parsed = parseSlotText(text);
  if (!parsed) return { status: "invalid" };
  const now = {
    startsAt: current && !current.is_rest ? (current.starts_at?.slice(0, 5) ?? null) : null,
    endsAt: current && !current.is_rest ? (current.ends_at?.slice(0, 5) ?? null) : null,
    isRest: current?.is_rest === true,
  };
  if (parsed.startsAt === now.startsAt && parsed.endsAt === now.endsAt && parsed.isRest === now.isRest) {
    return { status: "same" };
  }
  return { status: "save", input: { staffId, workDate, startsAt: parsed.startsAt, endsAt: parsed.endsAt, isRest: parsed.isRest } };
}

/** Lista de turnos tras guardar uno: reemplaza, agrega o (con `saved` nulo) quita el de esa persona y día. */
export function applySlot(slots: readonly ScheduleSlot[], staffId: string, workDate: string, saved: ScheduleSlot | null): ScheduleSlot[] {
  const rest = slots.filter((s) => !(s.staff_id === staffId && s.work_date === workDate));
  return saved ? [...rest, saved] : rest;
}

// ------------------------------------------------------------------ cuadrícula

export type GridCell = { date: string; slot: ScheduleSlot | null };
export type GridRow = { staff: StaffRow; editable: boolean; cells: GridCell[] };
export type Grid = { days: string[]; rows: GridRow[] };

const byName = (a: StaffRow, b: StaffRow) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/**
 * Cuadrícula personas × siete días. Solo las personas ACTIVAS se pueden editar (la base rechaza
 * poner turno a una inactiva); una inactiva con turnos esa semana sale de solo lectura al final,
 * para no esconder lo que ya tiene. Los turnos de otras semanas se ignoran.
 */
export function buildGrid(staff: readonly StaffRow[], slots: readonly ScheduleSlot[], weekStart: string): Grid {
  const days = weekDays(weekStart);
  const inWeek = new Set(days);
  const bySlot = new Map<string, ScheduleSlot>();
  for (const s of slots) if (inWeek.has(s.work_date)) bySlot.set(`${s.staff_id}|${s.work_date}`, s);
  const row = (p: StaffRow, editable: boolean): GridRow => ({
    staff: p,
    editable,
    cells: days.map((date) => ({ date, slot: bySlot.get(`${p.id}|${date}`) ?? null })),
  });
  const active = staff.filter((p) => p.active).sort(byName).map((p) => row(p, true));
  const inactive = staff
    .filter((p) => !p.active)
    .sort(byName)
    .map((p) => row(p, false))
    .filter((r) => r.cells.some((c) => c.slot !== null));
  return { days, rows: [...active, ...inactive] };
}

export type CopyPlan = {
  fromWeekStart: string;
  toWeekStart: string;
  /** Turnos de la semana anterior que se copiarían (solo personas activas, como `schedule_copy_week`). */
  sourceCount: number;
  /** Turnos que ya tiene esta semana (de cualquier persona): con alguno, la base responde conflict. */
  targetCount: number;
  canCopy: boolean;
};

export function copyPlan(staff: readonly StaffRow[], slots: readonly ScheduleSlot[], weekStart: string): CopyPlan {
  const prev = previousWeekStart(weekStart);
  const prevDays = new Set(weekDays(prev));
  const thisDays = new Set(weekDays(weekStart));
  const active = new Set(staff.filter((p) => p.active).map((p) => p.id));
  const sourceCount = slots.filter((s) => prevDays.has(s.work_date) && active.has(s.staff_id)).length;
  const targetCount = slots.filter((s) => thisDays.has(s.work_date)).length;
  return { fromWeekStart: prev, toWeekStart: weekStart, sourceCount, targetCount, canCopy: sourceCount > 0 && targetCount === 0 };
}

// ------------------------------------------------------------------ reglas de asistencia

const NUMERIC_RANGES = {
  late_tolerance_min: [0, 120],
  daily_hours_limit: [1, 24],
  weekly_hours_limit: [1, 168],
  early_clock_in_min: [0, 240],
  stale_open_hours: [1, 48],
  week_starts_on: [1, 7],
} as const satisfies Record<string, readonly [number, number]>;

export type NumericRule = keyof typeof NUMERIC_RANGES;
export const NUMERIC_RULES = Object.keys(NUMERIC_RANGES) as NumericRule[];
export const RULE_RANGES: Readonly<Record<NumericRule, readonly [number, number]>> = NUMERIC_RANGES;

/** Reglas fuera de rango o no enteras (los mismos límites que `set_attendance_settings`). */
export function settingsErrors(s: AttendanceSettings): (keyof AttendanceSettings)[] {
  const bad: (keyof AttendanceSettings)[] = [];
  for (const k of NUMERIC_RULES) {
    const [lo, hi] = NUMERIC_RANGES[k];
    const n = s[k];
    if (typeof n !== "number" || !Number.isInteger(n) || n < lo || n > hi) bad.push(k);
  }
  if (typeof s.overtime_outside_shift !== "boolean") bad.push("overtime_outside_shift");
  return bad;
}

export type RulesDraft = Record<NumericRule, string> & { overtime_outside_shift: boolean };

export function rulesToDraft(s: AttendanceSettings = DEFAULT_ATTENDANCE_SETTINGS): RulesDraft {
  return {
    late_tolerance_min: String(s.late_tolerance_min),
    daily_hours_limit: String(s.daily_hours_limit),
    weekly_hours_limit: String(s.weekly_hours_limit),
    early_clock_in_min: String(s.early_clock_in_min),
    stale_open_hours: String(s.stale_open_hours),
    week_starts_on: String(s.week_starts_on),
    overtime_outside_shift: s.overtime_outside_shift,
  };
}

/** Borrador de texto a reglas; `settings` es null si algún campo no es un entero en rango. */
export function rulesFromDraft(d: RulesDraft): { settings: AttendanceSettings | null; errors: NumericRule[] } {
  const nums: Record<string, number> = {};
  const errors: NumericRule[] = [];
  for (const k of NUMERIC_RULES) {
    const raw = typeof d[k] === "string" ? d[k].trim() : "";
    const n = /^\d{1,4}$/.test(raw) ? Number(raw) : Number.NaN;
    nums[k] = n;
    const [lo, hi] = NUMERIC_RANGES[k];
    if (!Number.isInteger(n) || n < lo || n > hi) errors.push(k);
  }
  if (errors.length > 0) return { settings: null, errors };
  return {
    settings: {
      late_tolerance_min: nums.late_tolerance_min,
      daily_hours_limit: nums.daily_hours_limit,
      weekly_hours_limit: nums.weekly_hours_limit,
      early_clock_in_min: nums.early_clock_in_min,
      stale_open_hours: nums.stale_open_hours,
      week_starts_on: nums.week_starts_on,
      overtime_outside_shift: d.overtime_outside_shift === true,
    },
    errors: [],
  };
}
