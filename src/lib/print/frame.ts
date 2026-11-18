// Rutas de los tickets y mensaje que la página del ticket manda al marco que la abrió (Impresión,
// Tarea 3). Puro: lo comparten el hook de impresión (cliente), las vistas y las pruebas.

export const PRINT_MESSAGE = "tablest-print";

/** ready: el ticket se armó y va a imprimir · done: la impresión terminó · error: no hay nada que imprimir o falló. */
export type PrintStatus = "ready" | "done" | "error";

export const comandaUrl = (orderId: string, round: number) => `/imprimir/comanda/${orderId}/${round}`;
export const cuentaUrl = (orderId: string) => `/imprimir/cuenta/${orderId}`;
export const reciboUrl = (orderId: string) => `/imprimir/recibo/${orderId}`;
/** Ticket de prueba del negocio `orgId` (solo dueño o gerente con correo). */
export const pruebaUrl = (orgId: string) => `/imprimir/prueba?org=${orgId}`;

export function parsePrintMessage(data: unknown): PrintStatus | null {
  if (typeof data !== "object" || data === null) return null;
  const { type, status } = data as Record<string, unknown>;
  if (type !== PRINT_MESSAGE) return null;
  return status === "ready" || status === "done" || status === "error" ? status : null;
}
