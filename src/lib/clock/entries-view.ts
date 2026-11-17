// Ayudantes puros de /equipo/checadas (sin React ni servidor): alcance del comprobante de una
// corrección, renglones del día por persona, validación del borrador y huella del cuerpo para el
// `request_id`. Solo importa tipos del servicio para poder usarse también en el navegador.

import { computeAttendance, type DayAttendance } from "./attendance";
import type { AttendanceData, AttendanceEntry, CorrectionKind, StaffRow } from "./service";
import { addDays, localDate, zonedToUtc } from "./time";

/** Código del tipo de corrección: es la `version` del comprobante (igual que `clock_correct`). */
export const KIND_CODE = { in: 1, out: 2, void: 3 } as const;

const MAX_REASON = 200;
const DAY_MS = 86_400_000;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO = /^\d{4}-\d{2}-\d{2}T/;

/** Motivo recortado de 1 a 200 sin caracteres de control (como la base), o null. */
function cleanReason(reason: unknown): string | null {
  if (typeof reason !== "string") return null;
  const t = reason.trim();
  return t.length >= 1 && t.length <= MAX_REASON && !CONTROL.test(t) ? t : null;
}

/** Minuto Unix de un instante ISO en minuto exacto; null si no lo es (la base rechaza segundos). */
function minuteOf(iso: unknown): number | null {
  if (typeof iso !== "string" || !ISO.test(iso)) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t) || t % 60_000 !== 0) return null;
  return t / 60_000;
}

export type CorrectionScope = { subject: string; version: number; reason: string; amount: number | null };

/**
 * Alcance al que se ata el comprobante del gerente, igual que `clock_correct` (ajuste 19):
 * sujeto = la checada al reemplazar o anular y la persona al agregar; versión = código del tipo;
 * importe = minuto Unix de la hora (null en `void`). null si el motivo no sirve, si falta o no es
 * de minuto exacto la hora (en `in`/`out`) o si es `void` sin checada.
 */
export function correctionScope(input: {
  staffId: string;
  entryId: string | null;
  kind: CorrectionKind;
  atIso: string | null;
  reason: string;
}): CorrectionScope | null {
  const reason = cleanReason(input.reason);
  if (reason === null || !(input.kind in KIND_CODE)) return null;
  if (input.kind === "void") {
    if (!input.entryId) return null;
    return { subject: input.entryId, version: KIND_CODE.void, reason, amount: null };
  }
  const minute = minuteOf(input.atIso);
  if (minute === null) return null;
  return { subject: input.entryId ?? input.staffId, version: KIND_CODE[input.kind], reason, amount: minute };
}

/** Fecha `YYYY-MM-DD` y hora `HH:MM` locales de la sucursal a instante ISO UTC; "" si no son válidas. */
export function localInputToIso(date: string, time: string, tz: string): string {
  if (!DATE.test(date) || !HHMM.test(time)) return "";
  try {
    const d = zonedToUtc(date, time, tz);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString();
  } catch {
    return "";
  }
}

/** Hoy en la zona de la sucursal (nunca la del servidor ni la del navegador). */
export function todayLocal(now: Date, tz: string): string {
  return localDate(now.toISOString(), tz);
}

// ------------------------------------------------------------------ renglones del día

export type ShownEntry = AttendanceEntry & {
  /** Otra fila la corrige o anula: se muestra tachada, nunca se oculta. */
  superseded: boolean;
  /** Quién hizo la corrección que sustituye a esta fila. */
  correctedBy: string | null;
};

export type DayRow = { staff: StaffRow; entries: ShownEntry[]; day: DayAttendance | null };

const byTime = (a: AttendanceEntry, b: AttendanceEntry) =>
  Date.parse(a.occurred_at) - Date.parse(b.occurred_at) ||
  Date.parse(a.recorded_at) - Date.parse(b.recorded_at) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Un renglón por persona activa (y por desactivada con checadas ese día): sus filas del día local
 * de la sucursal, con las sustituidas marcadas, y el cálculo del día. Orden por nombre.
 */
export function dayRows(data: AttendanceData, date: string, now: Date = new Date()): DayRow[] {
  const replacedBy = new Map<string, AttendanceEntry>();
  for (const e of data.entries) if (e.corrects_entry_id) replacedBy.set(e.corrects_entry_id, e);

  const ofDay = data.entries
    .filter((e) => localDate(e.occurred_at, data.timezone) === date)
    .sort(byTime);
  const calc = computeAttendance(data.entries, data.slots, data.settings, data.timezone, { from: date, to: date }, now);

  return data.staff
    .filter((s) => s.active || ofDay.some((e) => e.staff_id === s.id))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((staff) => ({
      staff,
      entries: ofDay
        .filter((e) => e.staff_id === staff.id)
        .map((e) => {
          const fix = replacedBy.get(e.id);
          return { ...e, superseded: fix !== undefined, correctedBy: fix?.corrected_by_name ?? null };
        }),
      day: calc.find((d) => d.staffId === staff.id && d.date === date) ?? null,
    }));
}

/** La checada existe, no es una anulación y nadie la ha corregido (solo así se puede corregir). */
export function canCorrectEntry(data: AttendanceData, entryId: string): boolean {
  const e = data.entries.find((x) => x.id === entryId);
  if (!e || e.kind === "void") return false;
  return !data.entries.some((x) => x.corrects_entry_id === entryId);
}

/** Lo que se iba a reemplazar o anular ya no se puede corregir (otra caja o gerente lo cambió). */
export function correctionTargetGone(data: AttendanceData, entryId: string | null): boolean {
  return entryId !== null && !canCorrectEntry(data, entryId);
}

/** Día anterior o siguiente de una fecha local (para las flechas del selector). */
export const shiftDay = (date: string, n: number): string => addDays(date, n);

// ------------------------------------------------------------------ borrador

export type DraftProblem = "reason" | "time" | "future" | "range";

/**
 * Lo que impide enviar el borrador, o null. `originalIso` = hora de la checada que se reemplaza
 * (la base rechaza más de 24 h de diferencia). Una anulación solo necesita el motivo.
 */
export function correctionDraftProblem(input: {
  kind: CorrectionKind;
  date: string;
  time: string;
  reason: string;
  tz: string;
  nowMs: number;
  originalIso: string | null;
}): DraftProblem | null {
  if (cleanReason(input.reason) === null) return "reason";
  if (input.kind === "void") return null;
  const at = localInputToIso(input.date, input.time, input.tz);
  if (at === "") return "time";
  const atMs = Date.parse(at);
  if (atMs > input.nowMs) return "future";
  if (input.originalIso !== null) {
    const orig = Date.parse(input.originalIso);
    if (Number.isFinite(orig) && Math.abs(atMs - orig) > DAY_MS) return "range";
  }
  return null;
}

/**
 * Huella del cuerpo de una corrección: cambia si cambia cualquier dato que la base compara con
 * el `request_id` (persona, checada, tipo, hora, motivo recortado). El comprobante no entra.
 */
export function correctionFingerprint(input: {
  staffId: string;
  entryId: string | null;
  kind: CorrectionKind;
  atIso: string | null;
  reason: string;
}): string {
  return JSON.stringify([
    input.staffId,
    input.entryId,
    input.kind,
    input.kind === "void" ? null : input.atIso,
    input.reason.trim(),
  ]);
}

export type CorrectionRequestState = { requestId: string; bodyKey: string | null };

/**
 * Identificador del intento: el diálogo nace con uno nuevo; el primer envío fija la huella; un
 * reintento idéntico lo conserva y un borrador distinto genera uno NUEVO (la base responde
 * `conflict` si el mismo identificador llega con otro cuerpo).
 */
export function nextCorrectionRequest(
  prev: CorrectionRequestState,
  bodyKey: string,
  make: () => string,
): CorrectionRequestState {
  if (prev.bodyKey === null) return { requestId: prev.requestId, bodyKey };
  if (prev.bodyKey === bodyKey) return prev;
  return { requestId: make(), bodyKey };
}

export type CorrectionReceipt = CorrectionScope & { id: string };

/** El comprobante retenido sirve solo para exactamente el mismo alcance que vio el gerente. */
export function receiptMatches(receipt: CorrectionReceipt | null, want: CorrectionScope | null): boolean {
  return (
    receipt !== null &&
    want !== null &&
    receipt.subject === want.subject &&
    receipt.version === want.version &&
    receipt.reason === want.reason &&
    receipt.amount === want.amount
  );
}

/**
 * Qué hace el diálogo tras un fallo: `reload` vuelve a leer el día; `freshId` abandona el
 * `request_id` (un `conflict` con el mismo id daría lo mismo); `ambiguous` (`failed`): puede haber
 * quedado guardada, así que el reintento conserva el id y el día se relee para verlo.
 */
export function correctionFailurePlan(error: string): { reload: boolean; freshId: boolean } {
  if (error === "conflict" || error === "stale" || error === "not_found") return { reload: true, freshId: true };
  if (error === "failed") return { reload: true, freshId: false };
  return { reload: false, freshId: false };
}

/** Unidades de duración; en pantalla salen de `equipo.units` (es/en). */
export type DurationUnits = { h: string; min: string };

/** Minutos enteros a texto corto: 498 → "8 h 18 min", 60 → "1 h", 45 → "45 min". */
export function formatDuration(min: number, units: DurationUnits = { h: "h", min: "min" }): string {
  const m = Math.max(0, Math.floor(Number.isFinite(min) ? min : 0));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r} ${units.min}`;
  return r === 0 ? `${h} ${units.h}` : `${h} ${units.h} ${r} ${units.min}`;
}

/** Turno del día para mostrar ("09:00–17:00"), o null si no hay turno o es descanso. */
export function slotText(slot: { starts_at: string | null; ends_at: string | null; is_rest: boolean } | null): string | null {
  if (!slot || slot.is_rest || !slot.starts_at || !slot.ends_at) return null;
  return `${slot.starts_at.slice(0, 5)}–${slot.ends_at.slice(0, 5)}`;
}

/** Reloj del navegador, aislado para los manejadores de eventos (la pantalla no llama `Date.now` al pintar). */
export const currentMs = (): number => Date.now();
