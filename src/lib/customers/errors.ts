// Errores del servicio de clientes. Puro: lo usan el servicio, las acciones y las pantallas.
import { mapRpcError, type OrderErrorKey } from "@/lib/orders/errors";

export type CustomerErrorKey = OrderErrorKey | "rate_limited";

export type CustomerResult<T> = { ok: true; data: T } | { ok: false; error: CustomerErrorKey };

/** Igual que `mapRpcError`, más `rate_limited` (búsquedas fallidas en exceso). */
export function mapCustomerRpcError(
  e: { code?: string; message?: string } | null | undefined,
): CustomerErrorKey {
  if (e && e.message === "rate_limited") return "rate_limited";
  return mapRpcError(e);
}
