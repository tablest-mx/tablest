import "server-only";
import { getTranslations } from "next-intl/server";
import type { KitchenCard } from "@/lib/kitchen/board";
import { getKitchenMode, type KitchenMode } from "@/lib/kitchen/config";
import { listKitchenBoard, type KitchenBoardCtx } from "@/lib/kitchen/service";
import type { OrderResult } from "@/lib/orders/errors";
import { ok } from "@/lib/orders/errors";

/** Lo que la pantalla de cocina muestra en cada vuelta: tarjetas, modalidad y la hora del servidor. */
export type KitchenSnapshot = {
  cards: KitchenCard[];
  mode: KitchenMode;
  /** Hora del servidor (ms): la tablet mide los tiempos con ella, no con su propio reloj. */
  serverNow: number;
};

/** Lee el tablero y la modalidad con el contexto de cocina (la base exige `kitchen.manage`). */
export async function loadKitchenSnapshot(ctx: KitchenBoardCtx): Promise<OrderResult<KitchenSnapshot>> {
  const t = await getTranslations("caja");
  const words = { takeout: t("takeoutWord"), tableFallback: t("account.tableFallback") };
  const [board, mode] = await Promise.all([listKitchenBoard(ctx, words), getKitchenMode(ctx)]);
  if (!board.ok) return board;
  if (!mode.ok) return mode;
  return ok({ cards: board.data, mode: mode.data, serverNow: Date.now() });
}
