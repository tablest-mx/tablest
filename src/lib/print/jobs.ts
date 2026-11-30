// Trabajos de impresión por estación (Etapa 1). Puro: lo comparten el servicio, las acciones, la
// pantalla de estación, la cuenta y las pruebas.

import { comandaUrl } from "./frame";

export type PrintJob = { jobId: string; kind: "comanda"; orderId: string; round: number; reprint: boolean };

export type JobState = "pending" | "printing" | "printed" | "failed" | "cancelled";
export const JOB_STATES: readonly JobState[] = ["pending", "printing", "printed", "failed", "cancelled"];

/** Una estación está en línea si el servidor la vio en los últimos 45 s (3 latidos de 15 s). */
export const STATION_ONLINE_MS = 45_000;

/** Ruta del ticket que la estación debe imprimir para el trabajo. */
export function jobUrl(job: PrintJob): string {
  return comandaUrl(job.orderId, job.round, { reprint: job.reprint });
}

export function stationOnline(lastSeenAtMs: number | null, nowMs: number): boolean {
  if (lastSeenAtMs === null || !Number.isFinite(lastSeenAtMs)) return false;
  return nowMs - lastSeenAtMs <= STATION_ONLINE_MS;
}

/** Llave de texto del estado de una ronda en la cuenta (el texto vive en i18n). */
export function statusLabelKey(state: JobState, online: boolean): "queued" | "offline" | "printing" | "printed" | "failed" {
  switch (state) {
    case "pending":
      return online ? "queued" : "offline";
    case "printing":
      return "printing";
    case "printed":
      return "printed";
    default:
      return "failed";
  }
}

export const MAX_PRINT_ERROR = 200;

/** Error de impresión listo para la base: sin caracteres de control y de 200 caracteres como máximo. */
export function cleanPrintError(raw: unknown): string {
  const text = typeof raw === "string" ? raw : "";
  const cleaned = text
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_PRINT_ERROR)
    .trim();
  return cleaned === "" ? "error" : cleaned;
}
