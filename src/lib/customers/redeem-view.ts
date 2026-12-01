// Vista del canje de premios en la cuenta. Puro: lo usan la cuenta, sus líneas y el panel de cliente.
// Lo que se ofrece sale de `loyalty_order_state` (la base): aquí solo se decide qué se muestra.
import type { OrderLoyaltyState, RedeemOption } from "./types";

/** La opción de canje de una línea, solo si el cliente puede canjear ahora; null si no se ofrece. */
export function redeemOptionFor(s: OrderLoyaltyState | null, lineId: string): RedeemOption | null {
  const r = s?.redeem;
  if (!r || !r.canRedeem) return null;
  return r.options.find((o) => o.itemId === lineId) ?? null;
}

/** Con canjes reservados en la cuenta no se cambia ni se quita el cliente (la base lo rechaza). */
export function unlinkBlocked(s: OrderLoyaltyState | null): boolean {
  return (s?.redeem?.rewardsInOrder ?? 0) > 0;
}

/** Sellos disponibles para canjear (saldo − reservas), nunca negativo; null sin estado de canje. */
export function availableToRedeem(s: OrderLoyaltyState | null): number | null {
  const r = s?.redeem;
  return r ? Math.max(0, r.available) : null;
}

/**
 * Identificador de petición de cada intento de canje, por línea: el mismo en el reintento de ese
 * intento (si la red falló y el canje sí quedó hecho, la base devuelve ese mismo canje en lugar de
 * hacer otro) y uno nuevo cuando el intento terminó con un resultado definitivo.
 */
export function createRedeemRequests(newId: () => string) {
  const pending = new Map<string, string>();
  return {
    take(itemId: string): string {
      let id = pending.get(itemId);
      if (id === undefined) {
        id = newId();
        pending.set(itemId, id);
      }
      return id;
    },
    settle(itemId: string): void {
      pending.delete(itemId);
    },
  };
}

/**
 * ¿El intento terminó? Sí con éxito o con un rechazo de la base; no si no se mandó (null: otra
 * acción en curso) o falló sin respuesta clara (`failed`): no se sabe si el canje quedó hecho.
 */
export function settlesRedeemRequest(res: { ok: true } | { ok: false; error: string } | null): boolean {
  if (res === null) return false;
  return res.ok || res.error !== "failed";
}
