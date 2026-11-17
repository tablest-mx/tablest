import type { PostgrestError } from "@supabase/supabase-js";
import { hashClockPin, isValidPin } from "@/lib/auth/pin";
import { fetchAllPages } from "@/lib/catalog/paging";
import { isUuid } from "@/lib/catalog/service-core";
import { fail, mapRpcError, ok, type OrderResult } from "@/lib/orders/errors";
import { hasControlChars } from "@/lib/orders/text";
import type { AttendanceSettings, ClockEntry, ScheduleSlot } from "./attendance";
import type { ClockCtx } from "./context";

// Capa de aplicación del equipo (Bloque 4). Las escrituras llaman SOLO a las funciones de la
// base (los clientes no escriben en las tablas) y todas mandan `p_branch: ctx.branchId`. Las
// lecturas van con la sesión (RLS). Nunca se devuelve ni se registra el texto de la base, ni un
// PIN: el PIN de checada se convierte en hash aquí (`hashClockPin`) y solo el hash viaja.
//
// Los validadores (`parse*`) son puros: las acciones los usan antes de pedir el contexto y las
// funciones de servicio los repiten (defensa en profundidad).

// ------------------------------------------------------------------ tipos

export type StaffRow = {
  id: string;
  name: string;
  role_title: string | null;
  membership_id: string | null;
  active: boolean;
};

export type PresentRow = {
  staff_id: string;
  name: string;
  role_title: string | null;
  entry_id: string;
  in_at: string;
  /**
   * Turno que reclama la entrada con la regla de `computeAttendance` (día local, anterior o
   * siguiente; ventana `[inicio − early_clock_in_min, fin]`): inicio `HH:MM`, su fecha y el
   * instante del inicio (para el retardo). Los tres null sin turno que la reclame.
   */
  starts_at: string | null;
  work_date: string | null;
  shift_start: string | null;
  /** Persona desactivada que sigue dentro: el gerente debe cerrar su entrada. */
  inactive: boolean;
};

export type PresentList = { timezone: string; late_tolerance_min: number; rows: PresentRow[] };

export type AttendanceEntry = ClockEntry & {
  recorded_at: string;
  photo_status: "taken" | "none" | "declined" | "failed";
  has_photo: boolean;
  reason: string | null;
  corrected_by_name: string | null;
  authorized_by_name: string | null;
};

/** Forma de `attendance_between`. */
export type AttendanceData = {
  timezone: string;
  settings: AttendanceSettings;
  staff: StaffRow[];
  entries: AttendanceEntry[];
  slots: ScheduleSlot[];
};

export type CorrectionKind = "in" | "out" | "void";

export type CorrectionInput = {
  staffId: string;
  /** Checada que se reemplaza o anula; null al agregar una checada nueva. */
  entryId: string | null;
  kind: CorrectionKind;
  /** Instante en minuto exacto; null solo en `void`. */
  at: string | null;
  reason: string;
  /** UUID nuevo por cada intento distinto; el mismo en el reintento. */
  requestId: string;
  authorizationId: string;
};

export type CorrectionDone = {
  entry_id: string;
  staff_id: string;
  kind: CorrectionKind;
  occurred_at: string;
  corrects_entry_id: string | null;
  authorized_by: string;
};

export type StaffInput = {
  /** null = alta. */
  id: string | null;
  name: string;
  roleTitle: string | null;
  /** Al editar, null CONSERVA el enlace; para quitarlo, `unlink: true`. */
  membershipId: string | null;
  /** Obligatorio al dar de alta; null al editar (se cambia con `setStaffPin`). */
  pin: string | null;
  unlink?: boolean;
};

export type SlotInput = {
  staffId: string;
  workDate: string;
  startsAt: string | null;
  endsAt: string | null;
  isRest: boolean;
};

export type SlotSaved = {
  week_id: string | null;
  week_start: string | null;
  slot: (ScheduleSlot & { id: string }) | null;
};

export type WeekCopied = { week_id: string; copied: number };

/** Membresía activa del negocio que aún no está enlazada a ninguna persona que checa. */
export type LinkableMember = { id: string; display_name: string; role: string };

// ------------------------------------------------------------------ validadores puros

const MAX_REASON = 200;
const MAX_NAME = 80;
const MAX_ROLE_TITLE = 60;
const MAX_RANGE_DAYS = 61;

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** PIN de checada: de 4 a 6 dígitos ASCII. */
export function parsePin(v: unknown): string | null {
  return typeof v === "string" && isValidPin(v) ? v : null;
}

/** Texto obligatorio recortado de 1 a `max`, sin caracteres de control. */
function reqText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= 1 && t.length <= max && !hasControlChars(t) ? t : null;
}

/** Motivo de una corrección (igual que la base: 1 a 200 tras recortar, sin `[[:cntrl:]]`). */
export function parseReason(v: unknown): string | null {
  return reqText(v, MAX_REASON);
}

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Instante ISO con zona y en minuto exacto (la base rechaza segundos); devuelve su forma UTC. */
export function parseMinuteIso(v: unknown): string | null {
  if (typeof v !== "string" || !ISO_WITH_ZONE.test(v)) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t) || t % 60_000 !== 0) return null;
  return new Date(t).toISOString();
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Fecha de calendario real `YYYY-MM-DD`. */
export function parseDate(v: unknown): string | null {
  if (typeof v !== "string" || !DATE.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}

/** Rango de fechas de 0 a 61 días (lo que acepta `attendance_between`). */
export function parseRange(from: unknown, to: unknown): { from: string; to: string } | null {
  const f = parseDate(from);
  const t = parseDate(to);
  if (!f || !t) return null;
  const days = (Date.parse(`${t}T00:00:00Z`) - Date.parse(`${f}T00:00:00Z`)) / 86_400_000;
  return days >= 0 && days <= MAX_RANGE_DAYS ? { from: f, to: t } : null;
}

const KINDS: readonly CorrectionKind[] = ["in", "out", "void"];

/** Corrección bien formada (las mismas reglas de forma que `clock_correct`), o null. */
export function parseCorrectionInput(v: unknown): CorrectionInput | null {
  const i = obj(v);
  if (!i) return null;
  const kind = KINDS.find((k) => k === i.kind);
  const reason = parseReason(i.reason);
  const entryId = i.entryId === null || i.entryId === undefined ? null : isUuid(i.entryId) ? i.entryId : undefined;
  if (!kind || !reason || entryId === undefined) return null;
  if (!isUuid(i.staffId) || !isUuid(i.requestId) || !isUuid(i.authorizationId)) return null;
  let at: string | null;
  if (kind === "void") {
    if (entryId === null || (i.at !== null && i.at !== undefined)) return null;
    at = null;
  } else {
    at = parseMinuteIso(i.at);
    if (!at) return null;
  }
  return {
    staffId: i.staffId.toLowerCase(),
    entryId: entryId === null ? null : entryId.toLowerCase(),
    kind,
    at,
    reason,
    requestId: i.requestId.toLowerCase(),
    authorizationId: i.authorizationId.toLowerCase(),
  };
}

/** Alta o edición de una persona bien formada, o null. */
export function parseStaffInput(v: unknown): (StaffInput & { unlink: boolean }) | null {
  const i = obj(v);
  if (!i) return null;
  const id = i.id === null || i.id === undefined ? null : isUuid(i.id) ? i.id.toLowerCase() : undefined;
  const name = reqText(i.name, MAX_NAME);
  let roleTitle: string | null | undefined;
  if (i.roleTitle === null || i.roleTitle === undefined) roleTitle = null;
  else if (typeof i.roleTitle !== "string") roleTitle = undefined;
  else roleTitle = i.roleTitle.trim() === "" ? null : (reqText(i.roleTitle, MAX_ROLE_TITLE) ?? undefined);
  const membershipId =
    i.membershipId === null || i.membershipId === undefined
      ? null
      : isUuid(i.membershipId)
        ? i.membershipId.toLowerCase()
        : undefined;
  const unlink = i.unlink === undefined ? false : i.unlink;
  if (id === undefined || !name || roleTitle === undefined || membershipId === undefined) return null;
  if (typeof unlink !== "boolean") return null;
  let pin: string | null;
  if (id === null) {
    pin = parsePin(i.pin);
    if (!pin || unlink) return null;
  } else {
    if (i.pin !== null && i.pin !== undefined) return null;
    pin = null;
    if (unlink && membershipId !== null) return null;
  }
  return { id, name, roleTitle, membershipId, pin, unlink };
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Turno de un día: horas `HH:MM` distintas, descanso sin horas, o ambas nulas (borrar). */
export function parseSlotInput(v: unknown): SlotInput | null {
  const i = obj(v);
  if (!i || !isUuid(i.staffId) || typeof i.isRest !== "boolean") return null;
  const workDate = parseDate(i.workDate);
  if (!workDate) return null;
  const startsAt = i.startsAt === null || i.startsAt === undefined ? null : i.startsAt;
  const endsAt = i.endsAt === null || i.endsAt === undefined ? null : i.endsAt;
  if (startsAt === null || endsAt === null) {
    if (startsAt !== endsAt) return null;
  } else if (
    typeof startsAt !== "string" ||
    typeof endsAt !== "string" ||
    !HHMM.test(startsAt) ||
    !HHMM.test(endsAt) ||
    startsAt === endsAt ||
    i.isRest
  ) {
    return null;
  }
  return {
    staffId: i.staffId.toLowerCase(),
    workDate,
    startsAt: startsAt as string | null,
    endsAt: endsAt as string | null,
    isRest: i.isRest,
  };
}

const SETTINGS_RANGES: Record<Exclude<keyof AttendanceSettings, "overtime_outside_shift">, [number, number]> = {
  late_tolerance_min: [0, 120],
  daily_hours_limit: [1, 24],
  weekly_hours_limit: [1, 168],
  early_clock_in_min: [0, 240],
  stale_open_hours: [1, 48],
  week_starts_on: [1, 7],
};

/** Las siete reglas, exactas y en rango (igual que `set_attendance_settings`), o null. */
export function parseSettings(v: unknown): AttendanceSettings | null {
  const i = obj(v);
  if (!i) return null;
  const keys = [...Object.keys(SETTINGS_RANGES), "overtime_outside_shift"];
  if (Object.keys(i).length !== keys.length || !keys.every((k) => Object.hasOwn(i, k))) return null;
  for (const [k, [lo, hi]] of Object.entries(SETTINGS_RANGES)) {
    const n = i[k];
    if (typeof n !== "number" || !Number.isInteger(n) || n < lo || n > hi) return null;
  }
  if (typeof i.overtime_outside_shift !== "boolean") return null;
  return {
    late_tolerance_min: i.late_tolerance_min as number,
    daily_hours_limit: i.daily_hours_limit as number,
    weekly_hours_limit: i.weekly_hours_limit as number,
    early_clock_in_min: i.early_clock_in_min as number,
    stale_open_hours: i.stale_open_hours as number,
    week_starts_on: i.week_starts_on as number,
    overtime_outside_shift: i.overtime_outside_shift,
  };
}

// ------------------------------------------------------------------ ayudantes

/** Llama a una función de la base. Nunca se filtra el mensaje: solo la llave de error. */
async function rpc<T>(ctx: ClockCtx, fn: string, args: Record<string, unknown>): Promise<OrderResult<T>> {
  const { data, error } = await ctx.db.rpc(fn, { p_org: ctx.orgId, p_branch: ctx.branchId, ...args });
  if (error) return dbFail(error, fn);
  if (data === null || data === undefined) return fail("failed");
  return ok(data as T);
}

function dbFail(error: Pick<PostgrestError, "code" | "message"> | null, where: string) {
  const key = mapRpcError(error);
  if (key === "failed") console.error("reloj: error de base", where, error?.code || "sin codigo");
  return fail(key);
}

async function readAll<T>(
  where: string,
  page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>,
): Promise<OrderResult<T[]>> {
  const r = await fetchAllPages<T>(page as never);
  if (r.ok) return ok(r.data);
  return dbFail((r.error ?? null) as PostgrestError | null, where);
}

// Columnas legibles de `staff_members` (el `select` es por columnas: sin `clock_pin_hash`).
const STAFF_COLUMNS = "id, name, role_title, membership_id, active";

// ------------------------------------------------------------------ personas

/** Personas que checan en la sucursal (activas e inactivas), por nombre. */
export function listStaff(ctx: ClockCtx): Promise<OrderResult<StaffRow[]>> {
  return readAll<StaffRow>("staff_members", (from, to) =>
    ctx.db
      .from("staff_members")
      .select(STAFF_COLUMNS)
      .eq("org_id", ctx.orgId)
      .eq("branch_id", ctx.branchId)
      .order("name", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
}

/** Alta (con PIN) o edición (sin PIN) de una persona. El hash del PIN se calcula aquí. */
export async function upsertStaff(ctx: ClockCtx, input: StaffInput): Promise<OrderResult<StaffRow>> {
  const i = parseStaffInput(input);
  if (!i) return fail("invalid");
  const pinHash = i.pin === null ? null : await hashClockPin(ctx.orgId, i.pin);
  return rpc<StaffRow>(ctx, "staff_upsert", {
    p_staff: i.id,
    p_name: i.name,
    p_role_title: i.roleTitle,
    p_membership: i.membershipId,
    p_pin_hash: pinHash,
    p_unlink: i.unlink,
  });
}

export async function setStaffActive(ctx: ClockCtx, id: string, active: boolean): Promise<OrderResult<StaffRow>> {
  if (!isUuid(id) || typeof active !== "boolean") return fail("invalid");
  return rpc<StaffRow>(ctx, "staff_set_active", { p_staff: id, p_active: active });
}

export async function setStaffPin(ctx: ClockCtx, id: string, pin: string): Promise<OrderResult<StaffRow>> {
  const p = parsePin(pin);
  if (!isUuid(id) || !p) return fail("invalid");
  return rpc<StaffRow>(ctx, "staff_set_pin", { p_staff: id, p_pin_hash: await hashClockPin(ctx.orgId, p) });
}

/** Membresías activas del negocio sin persona enlazada (en ninguna sucursal), por nombre. */
export async function listLinkableMembers(ctx: ClockCtx): Promise<OrderResult<LinkableMember[]>> {
  const members = await readAll<LinkableMember>("memberships", (from, to) =>
    ctx.db
      .from("memberships")
      .select("id, display_name, role")
      .eq("org_id", ctx.orgId)
      .eq("active", true)
      .order("display_name", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (!members.ok) return members;
  const linked = await readAll<{ membership_id: string }>("staff_members.links", (from, to) =>
    ctx.db
      .from("staff_members")
      .select("id, membership_id")
      .eq("org_id", ctx.orgId)
      .not("membership_id", "is", null)
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (!linked.ok) return linked;
  const taken = new Set(linked.data.map((r) => r.membership_id));
  return ok(
    members.data
      .filter((m) => !taken.has(m.id))
      .map((m) => ({ id: m.id, display_name: m.display_name, role: m.role })),
  );
}

// ------------------------------------------------------------------ checadas

export const listPresent = (ctx: ClockCtx) => rpc<PresentList>(ctx, "list_present", {});

export async function attendanceBetween(ctx: ClockCtx, from: string, to: string): Promise<OrderResult<AttendanceData>> {
  const range = parseRange(from, to);
  if (!range) return fail("invalid");
  return rpc<AttendanceData>(ctx, "attendance_between", { p_from: range.from, p_to: range.to });
}

/**
 * Corrección de una checada con el comprobante de un gerente (`clock.correct`), que la base
 * canjea dentro de su transacción. El comprobante va atado a la checada (o a la persona al
 * agregar), al tipo, al motivo y al minuto de la hora (ajuste 19).
 */
export async function correctEntry(ctx: ClockCtx, input: CorrectionInput): Promise<OrderResult<CorrectionDone>> {
  const i = parseCorrectionInput(input);
  if (!i) return fail("invalid");
  return rpc<CorrectionDone>(ctx, "clock_correct", {
    p_staff: i.staffId,
    p_entry: i.entryId,
    p_kind: i.kind,
    p_at: i.at,
    p_reason: i.reason,
    p_request_id: i.requestId,
    p_authorization: i.authorizationId,
  });
}

// ------------------------------------------------------------------ horario y reglas

export async function setSlot(ctx: ClockCtx, input: SlotInput): Promise<OrderResult<SlotSaved>> {
  const i = parseSlotInput(input);
  if (!i) return fail("invalid");
  return rpc<SlotSaved>(ctx, "schedule_set_slot", {
    p_staff: i.staffId,
    p_work_date: i.workDate,
    p_starts_at: i.startsAt,
    p_ends_at: i.endsAt,
    p_is_rest: i.isRest,
  });
}

export async function copyWeek(ctx: ClockCtx, fromWeekStart: string, toWeekStart: string): Promise<OrderResult<WeekCopied>> {
  const f = parseDate(fromWeekStart);
  const t = parseDate(toWeekStart);
  if (!f || !t) return fail("invalid");
  return rpc<WeekCopied>(ctx, "schedule_copy_week", { p_from_week_start: f, p_to_week_start: t });
}

export async function setAttendanceSettings(
  ctx: ClockCtx,
  settings: AttendanceSettings,
): Promise<OrderResult<AttendanceSettings>> {
  const s = parseSettings(settings);
  if (!s) return fail("invalid");
  const saved = await rpc<Record<string, unknown>>(ctx, "set_attendance_settings", { p_settings: s });
  if (!saved.ok) return saved;
  const back = parseSettings(
    Object.fromEntries(Object.keys(s).map((k) => [k, saved.data[k]])),
  );
  return back ? ok(back) : fail("failed");
}
