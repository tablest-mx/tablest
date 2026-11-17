"use server";

import { getTranslations } from "next-intl/server";
import { isUuid } from "@/lib/catalog/service-core";
import { requireClockCtx, type ClockCtx, type ClockPermission } from "@/lib/clock/context";
import { ENTRIES_LABEL_KEYS, SUMMARY_LABEL_KEYS } from "@/lib/clock/csv";
import { exportEntries, exportSummary } from "@/lib/clock/export";
import { forgetClockPhoto, signedClockPhotoUrl } from "@/lib/clock/photos";
import {
  attendanceBetween,
  copyWeek,
  correctEntry,
  listLinkableMembers,
  listPresent,
  listStaff,
  parseCorrectionInput,
  parseDate,
  parsePin,
  parseRange,
  parseSettings,
  parseSlotInput,
  parseStaffInput,
  setAttendanceSettings,
  setSlot,
  setStaffActive,
  setStaffPin,
  upsertStaff,
} from "@/lib/clock/service";
import { fail, type OrderResult } from "@/lib/orders/errors";

/**
 * Acciones de servidor de `/equipo` (Bloque 4). Puntos de entrada PÚBLICOS: toda entrada se
 * valida aquí ANTES de pedir el contexto (la base la valida de nuevo). Ninguna recibe `orgId`
 * ni sucursal: el negocio sale de la sesión y la sucursal de la caja vinculada o de la única
 * del negocio (`requireClockCtx`). Sin `revalidatePath`: cada pantalla relee sus datos.
 *
 * Permisos: `clock.view` para leer y para corregir (la base exige además el comprobante de un
 * gerente con `clock.correct`); `clock.correct` para borrar una foto; `staff.manage` para
 * personas; `schedule.manage` para horario y reglas; `clock.export` (además de poder leer) para bajar los CSV.
 */

async function run<T>(
  label: string,
  permission: ClockPermission,
  fn: (ctx: ClockCtx) => Promise<OrderResult<T>>,
): Promise<OrderResult<T>> {
  try {
    const ctx = await requireClockCtx(permission);
    if (!ctx.ok) return ctx;
    return await fn(ctx.data);
  } catch (e) {
    console.error(`${label} falló`, e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}

const obj = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

// ---------------------------------------------------------------------------- checadas

export async function listPresentAction() {
  return run("listPresentAction", "clock.view", (c) => listPresent(c));
}

/** `input`: `{ from, to }` (fechas `YYYY-MM-DD`, de 0 a 61 días). */
export async function attendanceAction(input: unknown) {
  const i = obj(input);
  const range = parseRange(i.from, i.to);
  if (!range) return fail("invalid");
  return run("attendanceAction", "clock.view", (c) => attendanceBetween(c, range.from, range.to));
}

/**
 * `input`: `{ staffId, entryId, kind, at, reason, requestId, authorizationId }`. `entryId` nulo
 * agrega una checada; `at` en minuto exacto (nulo en `void`). `requestId`: UUID nuevo por cada
 * intento distinto (al cambiar cualquier dato del borrador) y el mismo en el reintento.
 */
export async function correctEntryAction(input: unknown) {
  const i = parseCorrectionInput(input);
  if (!i) return fail("invalid");
  return run("correctEntryAction", "clock.view", (c) => correctEntry(c, i));
}

export async function clockPhotoUrlAction(entryId: unknown) {
  if (!isUuid(entryId)) return fail("invalid");
  return run("clockPhotoUrlAction", "clock.view", (c) => signedClockPhotoUrl(c, entryId));
}

export async function forgetClockPhotoAction(entryId: unknown) {
  if (!isUuid(entryId)) return fail("invalid");
  return run("forgetClockPhotoAction", "clock.correct", (c) => forgetClockPhoto(c, entryId));
}

// ---------------------------------------------------------------------------- personas

export async function listStaffAction() {
  return run("listStaffAction", "staff.manage", (c) => listStaff(c));
}

export async function listLinkableMembersAction() {
  return run("listLinkableMembersAction", "staff.manage", (c) => listLinkableMembers(c));
}

/**
 * `input`: `{ id, name, roleTitle, membershipId, pin, unlink? }`. Alta: `id` nulo y PIN de 4 a 6
 * dígitos. Edición: `pin` nulo; `membershipId` nulo conserva el enlace y `unlink: true` lo quita.
 */
export async function upsertStaffAction(input: unknown) {
  const i = parseStaffInput(input);
  if (!i) return fail("invalid");
  return run("upsertStaffAction", "staff.manage", (c) => upsertStaff(c, i));
}

/** `input`: `{ id, active }`. */
export async function setStaffActiveAction(input: unknown) {
  const i = obj(input);
  if (!isUuid(i.id) || typeof i.active !== "boolean") return fail("invalid");
  const { id, active } = i;
  return run("setStaffActiveAction", "staff.manage", (c) => setStaffActive(c, id, active));
}

/** `input`: `{ id, pin }`. */
export async function setStaffPinAction(input: unknown) {
  const i = obj(input);
  const pin = parsePin(i.pin);
  if (!isUuid(i.id) || !pin) return fail("invalid");
  const { id } = i;
  return run("setStaffPinAction", "staff.manage", (c) => setStaffPin(c, id, pin));
}

// ---------------------------------------------------------------------------- horario y reglas

/** `input`: `{ staffId, workDate, startsAt, endsAt, isRest }` (horas `HH:MM`; ambas nulas sin descanso = borrar). */
export async function setSlotAction(input: unknown) {
  const i = parseSlotInput(input);
  if (!i) return fail("invalid");
  return run("setSlotAction", "schedule.manage", (c) => setSlot(c, i));
}

/** `input`: `{ fromWeekStart, toWeekStart }`. */
export async function copyWeekAction(input: unknown) {
  const i = obj(input);
  const from = parseDate(i.fromWeekStart);
  const to = parseDate(i.toWeekStart);
  if (!from || !to) return fail("invalid");
  return run("copyWeekAction", "schedule.manage", (c) => copyWeek(c, from, to));
}

/** `input`: las siete reglas de asistencia (todas obligatorias, ninguna de más). */
export async function setAttendanceSettingsAction(input: unknown) {
  const s = parseSettings(input);
  if (!s) return fail("invalid");
  return run("setAttendanceSettingsAction", "schedule.manage", (c) => setAttendanceSettings(c, s));
}

// ---------------------------------------------------------------------------- exportación CSV

/** Etiquetas del CSV en el idioma de quien exporta (las columnas las fija `csv.ts`). */
async function csvLabels(group: "summary" | "entries", keys: readonly string[]): Promise<Record<string, string>> {
  const t = await getTranslations(`equipo.resumen.csv.${group}`);
  return Object.fromEntries(keys.map((k) => [k, t(k as never)]));
}

/** `input`: `{ weekStart }` (inicio de semana según las reglas). Exige `clock.export`: el servidor lo comprueba, no solo la pantalla. */
export async function exportSummaryCsvAction(input: unknown) {
  const weekStart = parseDate(obj(input).weekStart);
  if (!weekStart) return fail("invalid");
  return run("exportSummaryCsvAction", "clock.export", async (c) =>
    exportSummary(c, weekStart, await csvLabels("summary", SUMMARY_LABEL_KEYS)),
  );
}

/** `input`: `{ from, to }` (de 0 a 61 días). Exige `clock.export`. */
export async function exportEntriesCsvAction(input: unknown) {
  const i = obj(input);
  const range = parseRange(i.from, i.to);
  if (!range) return fail("invalid");
  return run("exportEntriesCsvAction", "clock.export", async (c) =>
    exportEntries(c, range.from, range.to, await csvLabels("entries", ENTRIES_LABEL_KEYS)),
  );
}
