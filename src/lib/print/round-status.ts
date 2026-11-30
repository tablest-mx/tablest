// Estado de impresión que la cuenta muestra en una ronda (puro).
import type { AccountKitchen } from "@/lib/kitchen/integration";
import type { RoundPrintStatus } from "./stations-service";

/**
 * Estado del trabajo de la ronda, o null si no hay nada que mostrar: sin trabajo, o la ronda llegó
 * a la pantalla de cocina (tiene fila en `kitchen_rounds`: ahí no hay impresión y el distintivo de
 * cocina ya la describe).
 */
export function visiblePrintStatus(
  entries: readonly RoundPrintStatus[],
  kitchen: AccountKitchen | null,
  round: number,
): RoundPrintStatus | null {
  if (kitchen?.rounds.some((r) => r.round === round)) return null;
  return entries.find((e) => e.round === round) ?? null;
}
