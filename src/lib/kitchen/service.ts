import { fail, mapRpcError, ok, type OrderResult } from "@/lib/orders/errors";
import type { OrderCtx } from "@/lib/orders/service";
import { isKitchenStatus, parseBoard, type KitchenCard, type KitchenStatus, type LabelWords } from "./board";

// Servicio de la pantalla de cocina (0043). Sin imports de servidor: un script o una prueba lo usan
// con cualquier cliente. Lee y escribe SOLO con las funciones de la base (`kitchen_board`,
// `set_kitchen_round_status`), que exigen `kitchen.manage` en ese negocio y la sucursal del
// negocio; aquí solo se valida la forma de la entrada y se traducen los errores.

export type { KitchenCard, KitchenStatus } from "./board";

/** Mismo contexto que cuentas y turnos: negocio de la sesión y sucursal de la caja vinculada. */
export type KitchenBoardCtx = OrderCtx;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function logFailure(where: string, error: { code?: string; message?: string }) {
  const key = mapRpcError(error);
  if (key === "failed") console.error("cocina: error de base", where, error.code || "sin codigo");
  return fail(key);
}

/**
 * Rondas del turno abierto de la sucursal, más las no terminadas de turnos cerrados en las últimas
 * 12 horas (0045; la más antigua primero), con la etiqueta de mesa o
 * para llevar armada con `words` (ya traducidas, como en el resto de la app). Sin precios.
 */
export async function listKitchenBoard(
  ctx: KitchenBoardCtx,
  words: LabelWords,
): Promise<OrderResult<KitchenCard[]>> {
  const { data, error } = await ctx.db.rpc("kitchen_board", { p_org: ctx.orgId, p_branch: ctx.branchId });
  if (error) return logFailure("kitchen_board", error);
  if (!Array.isArray(data)) return fail("failed");
  return ok(parseBoard(data, words));
}

export type RoundStatusInput = {
  orderId: string;
  round: number;
  status: KitchenStatus;
  expectedVersion: number;
};

/**
 * Cambia el estado de una ronda (Nueva → En preparación → Lista, o deshacer un paso) con la
 * versión que vio la pantalla. Errores: `invalid` (forma), `stale` (otra pantalla cambió la
 * ronda: recargar), `conflict` (salto no permitido o cuenta cancelada), `not_found` (también una
 * ronda de otra sucursal: la base la busca solo en `ctx.branchId`, 0044), `forbidden`.
 */
export async function setKitchenRoundStatus(
  ctx: KitchenBoardCtx,
  input: RoundStatusInput,
): Promise<OrderResult<{ status: KitchenStatus; version: number }>> {
  if (typeof input !== "object" || input === null) return fail("invalid");
  const { orderId, round, status, expectedVersion } = input as Record<string, unknown>;
  if (
    typeof orderId !== "string" ||
    !UUID.test(orderId) ||
    typeof round !== "number" ||
    !Number.isInteger(round) ||
    round < 1 ||
    !isKitchenStatus(status) ||
    typeof expectedVersion !== "number" ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 0
  ) {
    return fail("invalid");
  }
  const { data, error } = await ctx.db.rpc("set_kitchen_round_status", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_order: orderId,
    p_round: round,
    p_status: status,
    p_expected_version: expectedVersion,
  });
  if (error) return logFailure("set_kitchen_round_status", error);
  const out = data as { status?: unknown; version?: unknown } | null;
  if (!out || !isKitchenStatus(out.status) || typeof out.version !== "number" || !Number.isInteger(out.version)) {
    return fail("failed");
  }
  return ok({ status: out.status, version: out.version });
}
