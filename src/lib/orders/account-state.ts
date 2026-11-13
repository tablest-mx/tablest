// Lógica pura de la pantalla de la cuenta (sin React ni servidor), extraída para poder probarla.
// Aquí vive lo que más riesgo tiene: qué lectura de la cuenta gana, cuándo un comprobante de
// gerente se puede reutilizar y cómo se reparte el trabajo tras una acción (avisos, recargas).
import { boardErrorKey, fail, type OrderErrorKey, type OrderResult } from "./errors";
import type { OrderDetail, OrderLine } from "./service";

// ------------------------------------------------------------------ cuenta vigente

/**
 * Cuál de dos lecturas de la cuenta se queda. Nunca retrocede: una lectura que salió antes de
 * una acción (versión menor) no pisa la que ya se aplicó. A igual versión gana la nueva.
 */
export function pickOrder<T extends { version: number }>(current: T, next: T): T {
  return next.version < current.version ? current : next;
}

// ------------------------------------------------------------------ una acción a la vez

export type BusyGuard = { tryAcquire(): boolean; release(): void; readonly busy: boolean };

/** Guardia síncrona de "una acción a la vez": el segundo toque antes de terminar no entra. */
export function createBusyGuard(): BusyGuard {
  let busy = false;
  return {
    tryAcquire() {
      if (busy) return false;
      busy = true;
      return true;
    },
    release() {
      busy = false;
    },
    get busy() {
      return busy;
    },
  };
}

// ------------------------------------------------------------------ avisos y resultado de una acción

export type ActionKind = "add" | "update" | "remove" | "send" | "void" | "cancel";

export type Notice =
  | { kind: "error"; key: OrderErrorKey }
  | { kind: "stale" }
  | { kind: "sent"; round: number }
  /** Otra acción seguía en curso: el toque se descartó (se avisa, no se pierde en silencio). */
  | { kind: "busy" }
  /** El producto que se configuraba ya no está en el menú. */
  | { kind: "gone" };

/** Errores tras los que el menú pudo haber cambiado: se vuelve a pedir. */
const MENU_RELOAD_ERRORS: readonly OrderErrorKey[] = ["stale", "invalid", "not_found", "conflict"];

export function shouldReloadMenu(error: OrderErrorKey): boolean {
  return MENU_RELOAD_ERRORS.includes(error);
}

/**
 * Qué hacer tras una acción de escritura. La cuenta SIEMPRE se vuelve a leer (también tras
 * `stale`, para que el siguiente intento use la versión nueva); el menú solo si el error sugiere
 * que cambió. Un éxito no deja aviso (lo pone quien lo sabe, p. ej. "enviado a cocina").
 */
export function outcomeOf(res: OrderResult<unknown>): { notice: Notice | null; reloadMenu: boolean } {
  if (res.ok) return { notice: null, reloadMenu: false };
  return {
    notice: res.error === "stale" ? { kind: "stale" } : { kind: "error", key: boardErrorKey(res.error) },
    reloadMenu: shouldReloadMenu(res.error),
  };
}

/** Una acción que lanzó (red, servidor): para la pantalla es un fallo, no un éxito dudoso. */
export const thrownResult = (): OrderResult<never> => fail("failed");

// ------------------------------------------------------------------ comprobante de gerente

/**
 * Lo que el gerente VIO al autorizar. El comprobante solo vale para esto: el mismo sujeto
 * (línea o cuenta), la misma versión de la cuenta, el mismo motivo, el mismo importe y el mismo
 * contenido.
 *
 * `subject`, `version`, `reason` y `amountCents` viajan al servidor al pedir el comprobante y
 * quedan guardados en la base (`pin_authorizations.subject_id`, `subject_version`,
 * `subject_reason` y `subject_amount_cents`; migraciones 0019, 0022 y 0024), que los comprueba
 * al canjearlo: esa atadura no depende del navegador. El contenido (`seen`) solo se compara
 * aquí; queda cubierto por la versión (cualquier cambio de la cuenta la sube).
 *
 * `amountCents` es el importe que se le mostró al gerente (descuento, promoción quitada,
 * reembolso); null en las operaciones que no llevan importe (anular una línea, cancelar).
 */
export type ReceiptScope = {
  subject: string;
  version: number;
  reason: string;
  seen: string;
  amountCents: number | null;
};
export type Receipt = ReceiptScope & { id: string };

const sortedIds = (line: OrderLine) => line.modifiers.map((m) => m.modifier_id).sort();

/** Huella de una línea tal como la vio el gerente. */
export function lineSeen(line: OrderLine): string {
  return JSON.stringify([line.id, line.status, line.sent_at !== null, line.qty, line.line_total_cents, sortedIds(line)]);
}

/** Líneas activas ya enviadas a cocina: lo que cancelar la cuenta anula. */
export function sentLines(order: Pick<OrderDetail, "lines">): OrderLine[] {
  return order.lines.filter((l) => l.status === "active" && l.sent_at !== null);
}

/** Huella de lo que cancelar la cuenta anula: la cuenta, su total y cada línea enviada. */
export function orderSeen(order: OrderDetail): string {
  return JSON.stringify([
    order.id,
    order.total_cents,
    sentLines(order)
      .map((l) => [l.id, l.qty, l.line_total_cents, sortedIds(l)] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
  ]);
}

/** Alcance de anular una línea enviada con la cuenta tal como está; null si la línea ya no existe. */
export function lineScope(order: OrderDetail, lineId: string, reason: string): ReceiptScope | null {
  const line = order.lines.find((l) => l.id === lineId);
  if (!line || line.status !== "active" || line.sent_at === null) return null;
  return { subject: line.id, version: order.version, reason, seen: lineSeen(line), amountCents: null };
}

/** Alcance de cancelar la cuenta; null si ya no está abierta. */
export function orderScope(order: OrderDetail, reason: string): ReceiptScope | null {
  if (order.status !== "open") return null;
  return { subject: order.id, version: order.version, reason, seen: orderSeen(order), amountCents: null };
}

/**
 * El comprobante se puede usar solo si TODO coincide con lo que se va a hacer ahora. Cualquier
 * cambio (versión, contenido, motivo, importe, otro sujeto) lo vuelve inútil: hay que pedir al gerente
 * otra vez, con lo que se muestra ahora.
 */
export function receiptUsable(receipt: Receipt | null, want: ReceiptScope | null): receipt is Receipt {
  return (
    receipt !== null &&
    want !== null &&
    receipt.subject === want.subject &&
    receipt.version === want.version &&
    receipt.reason === want.reason &&
    receipt.amountCents === want.amountCents &&
    receipt.seen === want.seen
  );
}

/** El comprobante retenido, o null si ya no corresponde a lo que se va a hacer (se descarta). */
export function reconcileReceipt(receipt: Receipt | null, want: ReceiptScope | null): Receipt | null {
  return receiptUsable(receipt, want) ? receipt : null;
}

/**
 * Qué queda del comprobante tras intentar la acción. `res === null`: la guardia `busy` descartó
 * el intento, el comprobante no se usó y se conserva (sigue atado a su alcance). Cualquier
 * resultado real lo suelta: si salió bien se gastó; si falló (también `stale`) no se sabe si la
 * base lo consumió, y reutilizarlo con otro estado es justo lo que no debe pasar.
 */
export function settleReceipt(receipt: Receipt | null, res: OrderResult<unknown> | null): Receipt | null {
  return res === null ? receipt : null;
}

// ------------------------------------------------------------------ autorización pendiente

/** Lo que el cajero quiso hacer y falta autorizar; lo que se muestra al gerente sale de la cuenta vigente. */
export type AuthIntent =
  | { kind: "item"; lineId: string; reason: string; openedVersion: number }
  | { kind: "order"; reason: string; openedVersion: number };

export type AuthSnapshot =
  | { kind: "item"; line: OrderLine; scope: ReceiptScope }
  | { kind: "order"; lines: OrderLine[]; totalCents: number; scope: ReceiptScope };

/**
 * Lo que ve el gerente ahora: la línea, o las líneas enviadas que se anularán y el total, con el
 * alcance al que quedaría atado su comprobante. null si ya no hay nada que autorizar.
 */
export function authSnapshot(intent: AuthIntent | null, order: OrderDetail): AuthSnapshot | null {
  if (!intent) return null;
  if (intent.kind === "item") {
    const scope = lineScope(order, intent.lineId, intent.reason);
    const line = order.lines.find((l) => l.id === intent.lineId);
    return scope && line ? { kind: "item", line, scope } : null;
  }
  const scope = orderScope(order, intent.reason);
  return scope ? { kind: "order", lines: sentLines(order), totalCents: order.total_cents, scope } : null;
}

/** El diálogo muestra algo distinto de lo que el cajero pidió al abrirlo (la cuenta cambió). */
export function authChangedSince(intent: AuthIntent, snapshot: AuthSnapshot): boolean {
  return snapshot.scope.version !== intent.openedVersion;
}
