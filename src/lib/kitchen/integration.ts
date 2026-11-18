// Integración de la cocina con la caja (Tarea 6): puro, sin React ni servidor. La modalidad del
// negocio decide si la comanda se imprime sola y si la cuenta muestra el estado de cada ronda.
import { isKitchenStatus, type KitchenStatus } from "./board";
import type { KitchenMode } from "./config";

/** Estado de una ronda tal como la lee la cuenta. */
export type RoundState = { round: number; status: KitchenStatus };

/** Lo que la cuenta lee de cocina: modalidad vigente y estado de las rondas de esa cuenta. */
export type AccountKitchen = { mode: KitchenMode; rounds: RoundState[] };

/** Claves de texto del distintivo (`caja.account.lines.roundStatus.*`). */
export const ROUND_BADGE_KEYS: readonly KitchenStatus[] = ["new", "preparing", "ready"];

/**
 * ¿La comanda se imprime sola al enviar a cocina o al cobrar? Solo en modalidad impresora. En
 * tablet la ronda llega a la pantalla de cocina; la reimpresión manual sigue en las dos. Ante un
 * valor desconocido se imprime: mejor una comanda de más que una que nadie vea.
 */
export function shouldAutoPrintComanda(mode: KitchenMode): boolean {
  return mode !== "screen";
}

/**
 * Estado que la cuenta muestra en una ronda: solo en modalidad tablet y solo si la ronda llegó a
 * cocina (una ronda enviada impresa antes del cambio no tiene fila). En impresora, nunca: no hay
 * estados "pegados" de una modalidad anterior.
 */
export function roundBadge(kitchen: AccountKitchen | null, round: number): KitchenStatus | null {
  if (!kitchen || kitchen.mode !== "screen") return null;
  return kitchen.rounds.find((r) => r.round === round)?.status ?? null;
}

/** Filas de `kitchen_rounds` (round, status) a estados; descarta lo mal formado y las rondas repetidas. */
export function parseRoundStates(data: unknown): RoundState[] {
  if (!Array.isArray(data)) return [];
  const out: RoundState[] = [];
  for (const v of data) {
    if (typeof v !== "object" || v === null) continue;
    const { round, status } = v as Record<string, unknown>;
    if (typeof round !== "number" || !Number.isInteger(round) || round < 1 || !isKitchenStatus(status)) continue;
    if (out.some((r) => r.round === round)) continue;
    out.push({ round, status });
  }
  return out;
}
