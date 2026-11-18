// Lógica pura de la pantalla de cocina (sin React ni servidor): sondeo, tiempos, estilo por
// urgencia, cambio inmediato en pantalla y aviso según el error.
import type { OrderErrorKey } from "@/lib/orders/errors";
import type { KitchenCard, KitchenStatus, Urgency } from "./board";

/** Cada cuántos milisegundos se pide el tablero (entre 3 y 5 segundos). */
export const KITCHEN_POLL_MS = 4000;

/** Horas y minutos de un tiempo transcurrido; lo raro o negativo cuenta como cero. */
export function elapsedParts(minutes: number): { hours: number; minutes: number } {
  if (!Number.isFinite(minutes) || minutes <= 0) return { hours: 0, minutes: 0 };
  const whole = Math.floor(minutes);
  return { hours: Math.floor(whole / 60), minutes: whole % 60 };
}

/**
 * Estilo por urgencia con colores del sistema. Nunca solo color: `labelKey` es el texto
 * ("A tiempo", "Tarde", "Muy tarde") que la tarjeta muestra junto al tiempo.
 */
export function urgencyStyle(u: Urgency): { labelKey: Urgency; card: string; pill: string } {
  if (u === "overdue") {
    return { labelKey: "overdue", card: "border-2 border-danger", pill: "border border-danger bg-danger-bg text-danger" };
  }
  if (u === "late") {
    return { labelKey: "late", card: "border-2 border-warn", pill: "border border-warn bg-due-bg text-warn-ink" };
  }
  return { labelKey: "normal", card: "border border-line", pill: "border border-line bg-surface text-ink" };
}

/**
 * Copia de las tarjetas con el estado nuevo de una ronda ya confirmada por la base (la pantalla
 * lo muestra al instante y el siguiente sondeo lo confirma). `atIso` es la hora de "lista".
 */
export function applyStatusChange(
  cards: readonly KitchenCard[],
  key: { orderId: string; round: number },
  status: KitchenStatus,
  version: number,
  atIso: string,
): KitchenCard[] {
  return cards.map((c) =>
    c.orderId === key.orderId && c.round === key.round
      ? { ...c, status, version, readyAt: status === "ready" ? atIso : null }
      : c,
  );
}

/** Qué aviso muestra la pantalla ante un error de la acción o del sondeo. */
export function noticeKind(error: OrderErrorKey): "changed" | "session" | "failed" {
  if (error === "stale" || error === "conflict") return "changed";
  if (error === "unauthenticated" || error === "no_device" || error === "forbidden") return "session";
  return "failed";
}
