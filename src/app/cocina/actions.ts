"use server";

import { requireKitchenCtx } from "@/lib/kitchen/context";
import { setKitchenRoundStatus } from "@/lib/kitchen/service";
import type { KitchenStatus } from "@/lib/kitchen/board";
import { fail, type OrderResult } from "@/lib/orders/errors";
import { loadKitchenSnapshot, type KitchenSnapshot } from "./load";

/**
 * Acciones de la pantalla de cocina. Puntos de entrada PÚBLICOS: todo argumento es no confiable.
 * Cada una exige `kitchen.manage` (`requireKitchenCtx`) antes de tocar nada; el negocio sale de
 * la sesión y la sucursal del cocinero, de la caja vinculada, nunca de los argumentos (dueño o
 * gerente con correo eligen una sucursal de su negocio, que se comprueba). La base lo exige otra vez.
 */

const optId = (v: unknown): string | null | undefined => (v == null ? null : typeof v === "string" ? v : undefined);

/** Tarjetas del tablero, modalidad y hora del servidor (la pantalla las pide cada pocos segundos). */
export async function getKitchenBoardAction(orgId?: unknown, branchId?: unknown): Promise<OrderResult<KitchenSnapshot>> {
  try {
    const org = optId(orgId);
    const branch = optId(branchId);
    if (org === undefined || branch === undefined) return fail("invalid");
    const ctx = await requireKitchenCtx(org, branch);
    if (!ctx.ok) return ctx;
    return await loadKitchenSnapshot(ctx.data);
  } catch (e) {
    console.error("getKitchenBoardAction falló", e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}

/** Cambia el estado de una ronda con la versión que vio la pantalla (`stale` si otra pantalla ganó). */
export async function setKitchenStatusAction(
  input: unknown,
  orgId?: unknown,
  branchId?: unknown,
): Promise<OrderResult<{ status: KitchenStatus; version: number }>> {
  try {
    const org = optId(orgId);
    const branch = optId(branchId);
    if (org === undefined || branch === undefined) return fail("invalid");
    if (typeof input !== "object" || input === null) return fail("invalid");
    const ctx = await requireKitchenCtx(org, branch);
    if (!ctx.ok) return ctx;
    // La forma de cada campo la valida el servicio (y la base otra vez).
    return await setKitchenRoundStatus(ctx.data, input as Parameters<typeof setKitchenRoundStatus>[1]);
  } catch (e) {
    console.error("setKitchenStatusAction falló", e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}
