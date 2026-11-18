// Rutas de los tickets y mensaje que la página del ticket manda al marco que la abrió (Impresión,
// Tarea 3). Puro: lo comparten el hook de impresión (cliente), las vistas y las pruebas.

export const PRINT_MESSAGE = "tablest-print";

/** ready: el ticket se armó y va a imprimir · done: la impresión terminó · error: no hay nada que imprimir o falló. */
export type PrintStatus = "ready" | "done" | "error";

/** Comanda de una ronda. `reprint`: la pide un botón de reimprimir (el ticket dirá REIMPRESA). */
export const comandaUrl = (orderId: string, round: number, opts?: { reprint?: boolean }) =>
  `/imprimir/comanda/${orderId}/${round}${opts?.reprint ? "?reimpresa=1" : ""}`;
export const cuentaUrl = (orderId: string) => `/imprimir/cuenta/${orderId}`;
export const reciboUrl = (orderId: string) => `/imprimir/recibo/${orderId}`;
/** Ticket de prueba del negocio `orgId` (solo dueño o gerente con correo). */
export const pruebaUrl = (orgId: string) => `/imprimir/prueba?org=${orgId}`;

/**
 * Comanda que toca imprimir tras cobrar: `pay_order` manda a cocina las líneas pendientes como
 * ronda nueva y la informa en `sent_round`. Sin ronda nueva (todo ya estaba enviado), null.
 */
export function paidComandaUrl(paid: { order_id: string; sent_round: number | null }): string | null {
  const r = paid.sent_round;
  return typeof r === "number" && Number.isInteger(r) && r >= 1 ? comandaUrl(paid.order_id, r) : null;
}

/** Rondas enviadas que tienen al menos una línea activa (las únicas con comanda que imprimir), en orden. */
export function reprintRounds(lines: readonly { status: "active" | "void"; round: number | null }[]): number[] {
  const rounds = new Set<number>();
  for (const l of lines) if (l.status === "active" && l.round !== null && l.round >= 1) rounds.add(l.round);
  return [...rounds].sort((a, b) => a - b);
}

export function parsePrintMessage(data: unknown): PrintStatus | null {
  if (typeof data !== "object" || data === null) return null;
  const { type, status } = data as Record<string, unknown>;
  if (type !== PRINT_MESSAGE) return null;
  return status === "ready" || status === "done" || status === "error" ? status : null;
}

/** `?vista=1`: muestra el ticket en pantalla sin imprimir. Solo el valor exacto "1" la activa. */
export function parseVista(raw: string | readonly string[] | undefined): boolean {
  return (typeof raw === "string" ? raw : raw?.[0]) === "1";
}

/** Misma ruta de ticket en modo vista previa (conserva `reimpresa` y `org`). */
export function vistaUrl(url: string): string {
  const [path, query = ""] = url.split("?");
  const params = new URLSearchParams(query);
  params.set("vista", "1");
  return `${path}?${params.toString()}`;
}
