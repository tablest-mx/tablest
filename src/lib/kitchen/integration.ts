// Integración de la cocina con la caja (Tarea 6): puro, sin React ni servidor. Lo que hizo la base al
// enviar decide si la comanda se imprime sola; la modalidad decide si la cuenta muestra el estado de cada ronda.
import { isKitchenStatus, type KitchenStatus } from "./board";
import type { KitchenMode } from "./config";

/** Estado de una ronda tal como la lee la cuenta. */
export type RoundState = { round: number; status: KitchenStatus };

/** Lo que la cuenta lee de cocina: modalidad vigente y estado de las rondas de esa cuenta. */
export type AccountKitchen = { mode: KitchenMode; rounds: RoundState[] };

/** Claves de texto del distintivo (`caja.account.lines.roundStatus.*`). */
export const ROUND_BADGE_KEYS: readonly KitchenStatus[] = ["new", "preparing", "ready"];

/**
 * ¿Se imprime la comanda de la ronda que se ACABA de enviar (al enviar a cocina o al cobrar)?
 *
 * Decide lo que hizo la base, no la modalidad leída después: el gancho de 0043 crea la fila de
 * `kitchen_rounds` en la MISMA transacción del envío solo si en ese instante la modalidad era
 * tablet. Si la ronda tiene fila, llegó a la pantalla de cocina y no se imprime; si no la tiene
 * (se envió en impresora, aunque la modalidad haya cambiado en el intervalo) o la lectura falló
 * (`kitchen` nulo), se imprime: mejor una comanda de más que una que nadie vea.
 */
export function shouldPrintSentRound(kitchen: AccountKitchen | null | undefined, round: number): boolean {
  if (!kitchen || !Number.isInteger(round)) return true;
  return !kitchen.rounds.some((r) => r.round === round);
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
