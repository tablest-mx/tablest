import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { DeviceLink } from "@/lib/auth/device";
import { hashClockPin, isValidPin } from "@/lib/auth/pin";
import { processImage } from "@/lib/catalog/images";
import { mapRpcError } from "@/lib/orders/errors";
import {
  computeAttendance,
  DEFAULT_ATTENDANCE_SETTINGS,
  type AttendanceSettings,
  type ClockEntry,
  type ScheduleSlot,
} from "./attendance";
import { CLOCK_BUCKET } from "./photos";
import { addDays, localDate } from "./time";

/**
 * Checada en la tableta (Bloque 4). No hay sesión de empleado: el negocio y la sucursal salen
 * SOLO de la cookie de vinculación firmada (`device`), y la base (`clock_punch`, solo
 * `service_role`) busca a la persona por el hash de su PIN de checada, cuenta los fallos y
 * bloquea la sucursal. El PIN en claro nunca sale de este proceso ni se registra.
 *
 * Foto: se procesa antes (WebP sin metadatos); si no se puede, la checada sigue con `failed`.
 * La checada se inserta primero con la ruta `org/branch/request_id.webp` y la foto se sube
 * después, sin sobrescribir: el reintento del mismo intento la sube si falta y, si ya está,
 * conserva la que hay. Si la subida falla, `_clock_photo_failed` deja la fila sin ruta y con
 * `failed`; un reintento con la misma foto recibe entonces lo guardado (sin ruta, sin subir).
 */

export const PUNCH_FAILURES = [
  "invalid_pin",
  "locked",
  "inactive",
  "too_soon",
  "forbidden",
  "invalid",
  "no_device",
  "failed",
] as const;

export type PunchFailure = (typeof PUNCH_FAILURES)[number];

export type PunchDone = {
  entryId: string;
  name: string;
  kind: "in" | "out";
  occurredAt: string;
  /** Zona de la sucursal: la hora se muestra en ella, nunca en la del servidor. */
  timezone: string;
  /** Minutos de retardo de una entrada (0 si llegó a tiempo); null en salidas o sin turno. */
  lateMin: number | null;
  photoStatus: "taken" | "none" | "declined" | "failed";
  replayed: boolean;
};

export type PunchResult =
  | { ok: true; data: PunchDone }
  | { ok: false; error: PunchFailure; retryAt?: string; last?: { kind: "in" | "out"; at: string } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DUMMY_ORG = "00000000-0000-4000-8000-000000000000";
const DUMMY_PIN = "0000";

const failure = (error: PunchFailure): PunchResult => ({ ok: false, error });

type PunchRow = {
  status?: string;
  entry_id?: string;
  staff_id?: string;
  name?: string;
  kind?: "in" | "out";
  occurred_at?: string;
  photo_status?: PunchDone["photoStatus"];
  photo_path?: string | null;
  replayed?: boolean;
  retry_at?: string;
  last_kind?: "in" | "out";
  last_at?: string;
};

export async function punchAtDevice(
  admin: SupabaseClient,
  device: DeviceLink,
  input: { pin: string; requestId: string; photo: Buffer | null; photoDeclined: boolean },
): Promise<PunchResult> {
  const orgId = typeof device?.orgId === "string" ? device.orgId.toLowerCase() : "";
  const branchId = typeof device?.branchId === "string" ? device.branchId.toLowerCase() : "";
  const deviceOk = UUID.test(orgId) && UUID.test(branchId);
  const pinOk = typeof input.pin === "string" && isValidPin(input.pin);

  // Siempre exactamente un hash: el tiempo de respuesta no delata si la entrada estaba mal formada.
  const pinHash = await hashClockPin(deviceOk && pinOk ? orgId : DUMMY_ORG, pinOk ? input.pin : DUMMY_PIN);
  if (!deviceOk) return failure("no_device");
  // Un PIN mal formado no puede ser el de nadie: no se cuenta como fallo.
  if (!pinOk) return failure("invalid_pin");
  if (typeof input.requestId !== "string" || !UUID.test(input.requestId)) return failure("invalid");
  const requestId = input.requestId.toLowerCase();

  // Zona de la sucursal (también confirma que la sucursal es del negocio de la cookie).
  const branch = await admin
    .from("branches")
    .select("timezone")
    .eq("org_id", orgId)
    .eq("id", branchId)
    .maybeSingle<{ timezone: string }>();
  if (branch.error) {
    console.error("checador: lectura de sucursal falló", branch.error.code || "sin codigo");
    return failure("failed");
  }
  if (!branch.data) return failure("forbidden");
  const timezone = branch.data.timezone;

  let webp: Buffer | null = null;
  let photoStatus: PunchDone["photoStatus"];
  if (input.photo) {
    try {
      webp = (await processImage(input.photo, "image/jpeg")).webp;
      photoStatus = "taken";
    } catch {
      photoStatus = "failed";
    }
  } else {
    photoStatus = input.photoDeclined ? "declined" : "none";
  }
  const path = photoStatus === "taken" ? `${orgId}/${branchId}/${requestId}.webp` : null;

  const { data, error } = await admin.rpc("clock_punch", {
    p_org: orgId,
    p_branch: branchId,
    p_pin_hash: pinHash,
    p_request_id: requestId,
    p_photo_status: photoStatus,
    p_photo_path: path,
  });
  if (error) {
    const key = mapRpcError(error);
    if (key === "forbidden") return failure("forbidden");
    // `conflict`: el mismo `request_id` con otra foto, otra sucursal u otro origen. No es un
    // fallo pasajero: reintentar igual daría lo mismo, así que se pide un intento nuevo.
    if (key === "invalid" || key === "conflict") return failure("invalid");
    console.error("checador: clock_punch falló", error.code || "sin codigo");
    return failure("failed");
  }

  const row = (data ?? {}) as PunchRow;
  switch (row.status) {
    case "ok":
      break;
    case "locked":
      return { ok: false, error: "locked", ...(row.retry_at ? { retryAt: row.retry_at } : {}) };
    case "too_soon":
      return {
        ok: false,
        error: "too_soon",
        ...(row.last_kind && row.last_at ? { last: { kind: row.last_kind, at: row.last_at } } : {}),
      };
    case "invalid_pin":
    case "inactive":
    case "forbidden":
      return failure(row.status);
    default:
      return failure("failed");
  }
  if (!row.entry_id || !row.staff_id || !row.name || !row.kind || !row.occurred_at || !row.photo_status) {
    return failure("failed");
  }

  let finalStatus = row.photo_status;
  if (finalStatus === "taken" && row.photo_path && webp) {
    const uploaded = await uploadPhoto(admin, row.photo_path, webp);
    if (!uploaded) {
      const marked = await admin.rpc("_clock_photo_failed", { p_org: orgId, p_entry: row.entry_id });
      if (marked.error) console.error("checador: no se pudo marcar la foto fallida", marked.error.code || "sin codigo");
      finalStatus = "failed";
    }
  }

  const lateMin =
    row.kind === "in"
      ? await lateFor(admin, orgId, branchId, row.staff_id, row.occurred_at, timezone)
      : null;

  return {
    ok: true,
    data: {
      entryId: row.entry_id,
      name: row.name,
      kind: row.kind,
      occurredAt: row.occurred_at,
      timezone,
      lateMin,
      photoStatus: finalStatus,
      replayed: row.replayed === true,
    },
  };
}

/** Error de Storage por objeto que ya existe (local: 400 con `statusCode` "409"). */
function alreadyExists(error: unknown): boolean {
  const e = error as { statusCode?: unknown; status?: unknown; message?: unknown } | null;
  return String(e?.statusCode) === "409" || e?.status === 409 || /already exists/i.test(String(e?.message ?? ""));
}

/**
 * Sube la foto sin sobrescribir: si el objeto ya existe (lo subió el primer intento de este
 * mismo `request_id`), se conserva el que hay, que es la evidencia, y cuenta como subida.
 */
async function uploadPhoto(admin: SupabaseClient, path: string, webp: Buffer): Promise<boolean> {
  try {
    const { error } = await admin.storage
      .from(CLOCK_BUCKET)
      .upload(path, webp, { contentType: "image/webp", upsert: false });
    if (!error || alreadyExists(error)) return true;
    console.error("checador: subida de foto falló");
    return false;
  } catch {
    console.error("checador: subida de foto falló");
    return false;
  }
}

const SETTINGS_COLUMNS =
  "late_tolerance_min, daily_hours_limit, weekly_hours_limit, early_clock_in_min, stale_open_hours, week_starts_on, overtime_outside_shift";

/**
 * Retardo de la entrada para la confirmación: con el turno de ese día local (o el del día
 * vecino que reclame la entrada, igual que `computeAttendance`) y la tolerancia de la sucursal,
 * leídos con el rol de servicio filtrando por el negocio y la sucursal de la cookie. Solo la
 * primera entrada del día lleva retardo (volver de comer no es llegar tarde). Sin turno o en
 * descanso: null. Si una lectura falla, null: la checada ya quedó y no se pierde por esto.
 */
async function lateFor(
  admin: SupabaseClient,
  orgId: string,
  branchId: string,
  staffId: string,
  occurredAt: string,
  tz: string,
): Promise<number | null> {
  try {
    const day = localDate(occurredAt, tz);
    const at = Date.parse(occurredAt);
    const [settingsRes, slotsRes, entriesRes] = await Promise.all([
      admin
        .from("attendance_settings")
        .select(SETTINGS_COLUMNS)
        .eq("org_id", orgId)
        .eq("branch_id", branchId)
        .maybeSingle<AttendanceSettings>(),
      admin
        .from("shift_schedule_slots")
        .select("staff_id, work_date, starts_at, ends_at, is_rest")
        .eq("org_id", orgId)
        .eq("branch_id", branchId)
        .eq("staff_id", staffId)
        .gte("work_date", addDays(day, -1))
        .lte("work_date", addDays(day, 1)),
      admin
        .from("time_entries")
        .select("id, staff_id, kind, occurred_at, source, corrects_entry_id")
        .eq("org_id", orgId)
        .eq("branch_id", branchId)
        .eq("staff_id", staffId)
        .gte("occurred_at", new Date(at - 48 * 3_600_000).toISOString())
        .lte("occurred_at", occurredAt)
        .order("occurred_at", { ascending: true })
        .limit(500),
    ]);
    if (settingsRes.error || slotsRes.error || entriesRes.error) {
      console.error("checador: lectura del retardo falló");
      return null;
    }
    const settings = settingsRes.data ?? DEFAULT_ATTENDANCE_SETTINGS;
    const days = computeAttendance(
      (entriesRes.data ?? []) as ClockEntry[],
      (slotsRes.data ?? []) as ScheduleSlot[],
      settings,
      tz,
      { from: addDays(day, -1), to: addDays(day, 1) },
      new Date(at),
    );
    const mine = days.find((d) => d.pairs.some((p) => Date.parse(p.in) === at));
    if (!mine || !mine.slot || mine.slot.is_rest) return null;
    if (!mine.firstIn || Date.parse(mine.firstIn) !== at) return 0;
    return mine.lateMin;
  } catch (e) {
    console.error("checador: cálculo del retardo falló", e instanceof Error ? e.message : "error");
    return null;
  }
}
