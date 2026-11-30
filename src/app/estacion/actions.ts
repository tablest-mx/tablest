"use server";

import { requirePrintCtx } from "@/lib/print/stations-context";
import {
  claimJobs,
  heartbeat,
  listStations,
  markDone,
  markFailed,
  orderPrintStatus,
  reprintRound,
  retryJob,
  type PrintCtx,
  type R,
} from "@/lib/print/stations-service";
import { uuidOf } from "@/lib/inventory/validate";

/**
 * Acciones de servidor de la estación de impresión y del estado de comandas en la cuenta. Son
 * puntos de entrada PÚBLICOS: todo argumento es no confiable. Cada una valida la FORMA antes de
 * pedir el contexto; `requirePrintCtx` resuelve negocio y sucursal del equipo vinculado y exige
 * `payment.take` u `order.manage`. Devuelven llaves cerradas, nunca texto de la base.
 */

const fail = (error: "invalid" | "failed") => ({ ok: false as const, error });

async function run<T>(label: string, fn: (ctx: PrintCtx) => Promise<R<T>>): Promise<R<T>> {
  try {
    const ctx = await requirePrintCtx();
    if (!ctx.ok) return ctx;
    return await fn(ctx.data);
  } catch (e) {
    console.error(`${label} falló`, e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}

export async function heartbeatAction(stationId: unknown) {
  const id = uuidOf(stationId);
  if (id === null) return fail("invalid");
  return run("heartbeatAction", (c) => heartbeat(c, id));
}

export async function claimJobsAction(stationId: unknown, limit?: unknown) {
  const id = uuidOf(stationId);
  if (id === null) return fail("invalid");
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50)) {
    return fail("invalid");
  }
  return run("claimJobsAction", (c) => claimJobs(c, id, limit as number | undefined));
}

export async function markDoneAction(jobId: unknown) {
  const id = uuidOf(jobId);
  if (id === null) return fail("invalid");
  return run("markDoneAction", (c) => markDone(c, id));
}

export async function markFailedAction(jobId: unknown, error: unknown) {
  const id = uuidOf(jobId);
  if (id === null || typeof error !== "string") return fail("invalid");
  return run("markFailedAction", (c) => markFailed(c, id, error));
}

export async function retryJobAction(jobId: unknown) {
  const id = uuidOf(jobId);
  if (id === null) return fail("invalid");
  return run("retryJobAction", (c) => retryJob(c, id));
}

export async function reprintRoundAction(orderId: unknown, round: unknown, requestId: unknown) {
  const order = uuidOf(orderId);
  const req = uuidOf(requestId);
  if (order === null || req === null || typeof round !== "number" || !Number.isInteger(round) || round < 1) {
    return fail("invalid");
  }
  return run("reprintRoundAction", (c) => reprintRound(c, order, round, req));
}

export async function orderPrintStatusAction(orderId: unknown) {
  const id = uuidOf(orderId);
  if (id === null) return fail("invalid");
  return run("orderPrintStatusAction", (c) => orderPrintStatus(c, id));
}

export async function listStationsAction() {
  return run("listStationsAction", (c) => listStations(c));
}
