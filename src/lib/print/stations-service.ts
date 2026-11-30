import type { SupabaseClient } from "@supabase/supabase-js";
import { isBadInputCode } from "../db-error-codes";
import { uuidOf } from "../inventory/validate";
import { cleanPrintError, JOB_STATES, type JobState, type PrintJob } from "./jobs";

// Servicio de estaciones de impresión (Etapa 1). SIN `server-only`. El cliente de `ctx.db` es el de
// la sesión de quien llama: el RLS y las RPC (`print_*`, migración 0057) deciden el permiso; aquí se
// valida la forma ANTES de tocar la base y todo error sale como llave cerrada (nunca texto de la base).

export type PrintCtx = { db: SupabaseClient; orgId: string; branchId: string };
export type PrintError = "unauthenticated" | "forbidden" | "invalid" | "not_found" | "conflict" | "failed";
export type R<T> = { ok: true; data: T } | { ok: false; error: PrintError };

type Row = Record<string, unknown>;
type DbError = { code?: string; message?: string } | null | undefined;

const ok = <T>(data: T): R<T> => ({ ok: true, data });
const fail = (error: PrintError): { ok: false; error: PrintError } => ({ ok: false, error });

const RPC_MESSAGES: Partial<Record<string, PrintError>> = {
  invalid: "invalid",
  not_found: "not_found",
  conflict: "conflict",
  forbidden: "forbidden",
};

function dbFail(error: DbError, where: string): { ok: false; error: PrintError } {
  const code = error?.code ?? "";
  switch (code) {
    case "42501":
      return fail("forbidden");
    case "23503":
    case "23514":
    case "23502":
      return fail("invalid");
    case "23505":
      return fail("conflict");
    case "PGRST116":
      return fail("not_found");
    case "P0001": {
      const mapped = RPC_MESSAGES[error?.message ?? ""];
      if (mapped) return fail(mapped);
      break;
    }
    default:
      if (isBadInputCode(code)) return fail("invalid");
  }
  console.error("impresion: error de base", where, code || "sin codigo");
  return fail("failed");
}

async function call(ctx: PrintCtx, name: string, args: Record<string, unknown>): Promise<R<unknown>> {
  const { data, error } = await ctx.db.rpc(name, args);
  return error ? dbFail(error, name) : ok(data);
}

async function callVoid(ctx: PrintCtx, name: string, args: Record<string, unknown>): Promise<R<null>> {
  const r = await call(ctx, name, args);
  return r.ok ? ok(null) : r;
}

const isUuid = (v: unknown): v is string => uuidOf(v) !== null;
/** La RPC acepta de 1 a 20 por reclamo; el servicio admite hasta 50 y lo recorta. */
const MAX_CLAIM = 20;
const isRound = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 2_147_483_647;

/** Latido: la estación avisa que sigue abierta (alimenta `online`). */
export async function heartbeat(ctx: PrintCtx, stationId: string): Promise<R<null>> {
  if (!isUuid(ctx.branchId) || !isUuid(stationId)) return fail("invalid");
  return callVoid(ctx, "print_station_heartbeat", { p_org: ctx.orgId, p_branch: ctx.branchId, p_station: uuidOf(stationId) });
}

/** Reclama hasta `limit` trabajos (atómico en la base). Las filas mal formadas se descartan. */
export async function claimJobs(ctx: PrintCtx, stationId: string, limit = 5): Promise<R<PrintJob[]>> {
  if (!isUuid(ctx.branchId) || !isUuid(stationId)) return fail("invalid");
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) return fail("invalid");
  const r = await call(ctx, "print_claim", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_station: uuidOf(stationId),
    p_limit: Math.min(limit, MAX_CLAIM),
  });
  if (!r.ok) return r;
  const jobs: PrintJob[] = [];
  for (const row of Array.isArray(r.data) ? (r.data as Row[]) : []) {
    const jobId = uuidOf(row?.job_id);
    const orderId = uuidOf(row?.order_id);
    if (jobId === null || orderId === null || row.kind !== "comanda" || !isRound(row.round)) continue;
    jobs.push({ jobId, kind: "comanda", orderId, round: row.round, reprint: row.reprint === true });
  }
  return ok(jobs);
}

export async function markDone(ctx: PrintCtx, jobId: string): Promise<R<null>> {
  if (!isUuid(jobId)) return fail("invalid");
  return callVoid(ctx, "print_done", { p_org: ctx.orgId, p_job: uuidOf(jobId) });
}

export async function markFailed(ctx: PrintCtx, jobId: string, error: string): Promise<R<null>> {
  if (!isUuid(jobId)) return fail("invalid");
  return callVoid(ctx, "print_failed", { p_org: ctx.orgId, p_job: uuidOf(jobId), p_error: cleanPrintError(error) });
}

export async function retryJob(ctx: PrintCtx, jobId: string): Promise<R<null>> {
  if (!isUuid(jobId)) return fail("invalid");
  return callVoid(ctx, "print_retry", { p_org: ctx.orgId, p_job: uuidOf(jobId) });
}

/** Reimprime una ronda; el mismo `requestId` en un reintento no crea otro trabajo. */
export async function reprintRound(ctx: PrintCtx, orderId: string, round: number, requestId: string): Promise<R<null>> {
  if (!isUuid(orderId) || !isRound(round) || !isUuid(requestId)) return fail("invalid");
  return callVoid(ctx, "print_reprint_round", {
    p_org: ctx.orgId,
    p_order: uuidOf(orderId),
    p_round: round,
    p_request_id: uuidOf(requestId),
  });
}

export type RoundPrintStatus = {
  round: number;
  /** Trabajo más reciente de la ronda (lo necesita `retryJob`). */
  jobId: string;
  /** Si ese trabajo es una reimpresión. */
  reprint: boolean;
  state: JobState;
  stationName: string;
  online: boolean;
};

export async function orderPrintStatus(ctx: PrintCtx, orderId: string): Promise<R<RoundPrintStatus[]>> {
  if (!isUuid(orderId)) return fail("invalid");
  const r = await call(ctx, "print_order_status", { p_org: ctx.orgId, p_order: uuidOf(orderId) });
  if (!r.ok) return r;
  const out: RoundPrintStatus[] = [];
  for (const row of Array.isArray(r.data) ? (r.data as Row[]) : []) {
    const jobId = uuidOf(row?.job_id);
    if (jobId === null || !isRound(row?.round) || !JOB_STATES.includes(row.status as JobState)) continue;
    out.push({
      round: row.round,
      jobId,
      reprint: row.reprint === true,
      state: row.status as JobState,
      stationName: typeof row.station_name === "string" ? row.station_name : "",
      online: row.online === true,
    });
  }
  return ok(out);
}

export type StationRow = {
  id: string;
  name: string;
  kind: "printer" | "screen";
  active: boolean;
  isDefault: boolean;
  lastSeenAt: string | null;
};

export async function listStations(ctx: PrintCtx): Promise<R<StationRow[]>> {
  if (!isUuid(ctx.branchId)) return fail("invalid");
  const { data, error } = await ctx.db
    .from("print_stations")
    .select("id, name, kind, is_default, active, last_seen_at")
    .eq("org_id", ctx.orgId)
    .eq("branch_id", ctx.branchId)
    .order("name")
    .order("id");
  if (error) return dbFail(error, "print_stations");
  return ok(
    ((data ?? []) as Row[]).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      kind: r.kind === "screen" ? ("screen" as const) : ("printer" as const),
      active: r.active === true,
      isDefault: r.is_default === true,
      lastSeenAt: typeof r.last_seen_at === "string" ? r.last_seen_at : null,
    })),
  );
}
