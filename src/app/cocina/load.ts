import "server-only";
import { getTranslations } from "next-intl/server";
import { getKitchenMode } from "@/lib/kitchen/config";
import { listKitchenBoard, type KitchenBoardCtx } from "@/lib/kitchen/service";
import { snapshotFrom, type KitchenSnapshot } from "@/lib/kitchen/view";
import type { OrderResult } from "@/lib/orders/errors";

export type { KitchenSnapshot } from "@/lib/kitchen/view";

/**
 * Lee el tablero y la modalidad con el contexto de cocina (la base exige `kitchen.manage`). Si la
 * modalidad falla pero el tablero responde, las tarjetas se muestran igual (`mode: null`: la
 * pantalla conserva la última modalidad conocida).
 */
export async function loadKitchenSnapshot(ctx: KitchenBoardCtx): Promise<OrderResult<KitchenSnapshot>> {
  const t = await getTranslations("caja");
  const words = { takeout: t("takeoutWord"), tableFallback: t("account.tableFallback") };
  const [board, mode] = await Promise.all([listKitchenBoard(ctx, words), getKitchenMode(ctx)]);
  return snapshotFrom(board, mode, Date.now());
}
