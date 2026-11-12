// Errores de la capa de cuentas y turnos. Puro, sin imports de servidor: lo usan el servicio,
// las acciones y las pantallas.

export const ORDER_ERROR_KEYS = [
  "unauthenticated",
  "no_device",
  "forbidden",
  "stale",
  "no_open_shift",
  "shift_already_open",
  "open_orders",
  "invalid",
  "not_found",
  "conflict",
  "failed",
] as const;

/** `no_device`: no hay caja vinculada (o no tiene sucursal) -> "vincula esta computadora". */
export type OrderErrorKey = (typeof ORDER_ERROR_KEYS)[number];

export type OrderResult<T> = { ok: true; data: T } | { ok: false; error: OrderErrorKey };

export const ok = <T>(data: T): OrderResult<T> => ({ ok: true, data });
export const fail = (error: OrderErrorKey): { ok: false; error: OrderErrorKey } => ({
  ok: false,
  error,
});

/** Llave de mensaje para un error cualquiera: lo desconocido cae en "failed". */
export function orderErrorKey(key: unknown): OrderErrorKey {
  return ORDER_ERROR_KEYS.find((k) => k === key) ?? "failed";
}

// Mensajes exactos con los que las funciones de la base levantan sus errores (`raise exception`).
const BY_MESSAGE: Record<string, OrderErrorKey> = {
  stale: "stale",
  no_open_shift: "no_open_shift",
  shift_already_open: "shift_already_open",
  open_orders: "open_orders",
  invalid: "invalid",
  not_found: "not_found",
  conflict: "conflict",
};

/**
 * Error de PostgREST/Postgres a llave de error. Nunca devuelve el texto de la base:
 * lo desconocido es `failed`.
 */
export function mapRpcError(
  error: { code?: string; message?: string } | null | undefined,
): OrderErrorKey {
  if (!error) return "failed";
  const code = error.code ?? "";
  if (code === "42501") return "forbidden";
  // Fuera de rango (22003), texto inválido (22P02), carácter nulo (22021), demasiado largo (22001)
  // y literal con bytes inválidos (22P05) son entradas malas, no fallas del servidor.
  if (code === "22003" || code === "22P02" || code === "22021" || code === "22001" || code === "22P05") {
    return "invalid";
  }
  if (code === "23503") return "conflict";
  const message = error.message ?? "";
  if (Object.hasOwn(BY_MESSAGE, message)) return BY_MESSAGE[message];
  return "failed";
}

/**
 * Llave de mensaje para las pantallas de caja. Un empleado con PIN sin la cookie de caja recibe
 * `unauthenticated` (no hay vinculación de la que sacar el negocio): para él la salida es la misma
 * que sin sucursal, "vincula esta computadora".
 */
export function boardErrorKey(key: unknown): OrderErrorKey {
  const k = orderErrorKey(key);
  return k === "unauthenticated" ? "no_device" : k;
}
