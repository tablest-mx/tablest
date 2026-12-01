// Vista del panel de cliente en la caja. Puro: lo usan la cuenta y el cobro.
import type { OrderLoyaltyState } from "./types";
import { stampDeltaOf } from "./validate";

export type PanelMode = "hidden" | "search" | "linked";

/** Con cliente ligado se muestra su resumen (aun con el programa apagado); sin programa ni cliente, nada. */
export function panelMode(s: OrderLoyaltyState): PanelMode {
  if (s.customer) return "linked";
  return s.programActive ? "search" : "hidden";
}

/** "7/10"; el saldo negativo (por reversas) se muestra como 0. `ready` = alcanza para un premio. */
export function stampsText(c: { stamps: number; stampsRequired: number }): { text: string; ready: boolean } {
  const stamps = Math.max(0, c.stamps);
  return { text: `${stamps}/${c.stampsRequired}`, ready: c.stampsRequired > 0 && stamps >= c.stampsRequired };
}

/** Sellos tecleados ("3", "-3", "−3", "+5") → entero −100..100 distinto de 0, o null. */
export function parseStampDelta(text: string): number | null {
  const t = text.trim().replace(/^−/, "-");
  if (!/^[+-]?\d{1,3}$/.test(t)) return null;
  return stampDeltaOf(Number(t));
}

export type AdjustRequest ={ key: string; id: string };

/**
 * Identificador del intento de ajuste: el mismo mientras cliente, sellos y motivo no cambien (un
 * reintento tras un fallo de red no duplica el ajuste: la base devuelve la misma fila); otro nuevo
 * si cambia cualquiera de ellos.
 */
export function adjustRequestFor(
  prev: AdjustRequest | null,
  customerId: string,
  delta: number,
  reason: string,
  fresh: () => string,
): AdjustRequest {
  const key = `${customerId}|${delta}|${reason}`;
  if (prev && prev.key === key) return prev;
  return { key, id: fresh() };
}
