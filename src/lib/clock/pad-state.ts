// Lógica pura del teclado del checador (sin React ni servidor), extraída para poder probarla.
// El PIN solo vive en memoria del componente: nunca se guarda ni se registra, y el teclado se
// vacía tras cada intento. `sentDigits` solo sirve para saber si lo tecleado es el MISMO
// intento (reintento tras un fallo pasajero) o uno distinto; se descarta con `newPad`.
import type { PunchDone, PunchResult } from "./punch";

export const MIN_PIN = 4;
export const MAX_PIN = 6;
/** Cuánto se muestra la confirmación antes de volver sola al teclado (tableta compartida). */
export const CONFIRM_MS = 5000;

/**
 * Ventana del reintento: tras un fallo pasajero, teclear el mismo PIN dentro de este tiempo es
 * el MISMO intento (mismo `request_id`, misma foto). Pasado este tiempo es un intento nuevo:
 * si no, quien vuelve horas después a checar su salida recibiría la entrada que sí se guardó
 * en el intento fallido y la salida no se registraría (revisión final, M1).
 */
export const RETRY_MS = 2 * 60_000;

/**
 * `sentDigits` y `sentAt`: dígitos y hora (ms) del último envío; solo sirven para reconocer un
 * reintento del mismo intento dentro de `RETRY_MS`.
 */
export type PadState = {
  digits: string;
  requestId: string;
  sentDigits: string | null;
  sentAt: number | null;
};

export function newPad(requestId: string): PadState {
  return { digits: "", requestId, sentDigits: null, sentAt: null };
}

export function pressDigit(s: PadState, d: string): PadState {
  if (!/^[0-9]$/.test(d) || s.digits.length >= MAX_PIN) return s;
  return { ...s, digits: s.digits + d };
}

export function backspace(s: PadState): PadState {
  return s.digits.length === 0 ? s : { ...s, digits: s.digits.slice(0, -1) };
}

export function canSubmit(s: PadState): boolean {
  return s.digits.length >= MIN_PIN && s.digits.length <= MAX_PIN && /^[0-9]+$/.test(s.digits);
}

/** ¿Lo tecleado es el mismo intento que el último envío (mismos dígitos y dentro de la ventana)? */
export function isSameAttempt(s: PadState, now: number): boolean {
  return (
    s.sentDigits !== null &&
    s.sentAt !== null &&
    s.digits === s.sentDigits &&
    now - s.sentAt <= RETRY_MS
  );
}

/**
 * Identificador del envío: el mismo si es el mismo intento (doble toque o reintento tras un
 * fallo dentro de `RETRY_MS`); nuevo en cualquier otro caso. Devuelve el estado con ese envío
 * anotado. La hora del envío es la del PRIMER envío del intento: reintentar no alarga la ventana.
 */
export function requestIdFor(s: PadState, fresh: () => string, now: number = Date.now()): PadState {
  if (isSameAttempt(s, now)) return s;
  return { ...s, requestId: fresh(), sentDigits: s.digits, sentAt: now };
}

/**
 * Vence el intento guardado tras un fallo cuando ya pasó la ventana: descarta el PIN enviado de
 * la memoria y deja un identificador nuevo. Conserva lo que se esté tecleando.
 */
export function expireRetry(s: PadState, now: number, fresh: () => string): PadState {
  if (s.sentAt === null || now - s.sentAt <= RETRY_MS) return s;
  return { ...newPad(fresh()), digits: s.digits };
}

export type PunchOutcome = "done" | "retry_same" | "clear" | "locked" | "too_soon";

export function punchOutcome(res: PunchResult): PunchOutcome {
  if (res.ok) return "done";
  switch (res.error) {
    case "failed":
      return "retry_same";
    case "locked":
      return "locked";
    case "too_soon":
      return "too_soon";
    default:
      return "clear";
  }
}

/**
 * Teclado tras un intento. Siempre se vacían los dígitos. Solo `retry_same` (fallo pasajero)
 * conserva el identificador, para que teclear lo mismo sea el mismo intento; en cualquier otro
 * caso el intento termina y el siguiente empieza con un identificador nuevo.
 */
export function afterAttempt(s: PadState, outcome: PunchOutcome, fresh: () => string): PadState {
  if (outcome === "retry_same") return { ...s, digits: "" };
  return newPad(fresh());
}

export type CameraState = "off" | "denied" | "error" | "ready";
export type PhotoStatus = "taken" | "none" | "declined" | "failed";

export function photoStatusFor(camera: CameraState, captured: boolean): PhotoStatus {
  switch (camera) {
    case "denied":
      return "declined";
    case "error":
      return "failed";
    case "ready":
      return captured ? "taken" : "failed";
    default:
      return "none";
  }
}

export function confirmationKey(done: PunchDone): "in" | "in_late" | "out" {
  if (done.kind === "out") return "out";
  return done.lateMin !== null && done.lateMin > 0 ? "in_late" : "in";
}

/** "9:12" / "17:30" (es, 24 h sin cero a la izquierda) o "5:30 PM" (en) en la zona. Inválida: "". */
export function formatClockTime(iso: string, locale: "es" | "en", timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  if (locale === "en") {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(date);
  }
  const parts = new Intl.DateTimeFormat("es-MX", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const minute = parts.find((p) => p.type === "minute")?.value ?? "";
  return Number.isNaN(hour) ? "" : `${hour}:${minute}`;
}
