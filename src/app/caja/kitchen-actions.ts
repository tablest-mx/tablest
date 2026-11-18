"use server";

import { getAccountKitchen } from "@/lib/kitchen/account";
import type { AccountKitchen } from "@/lib/kitchen/integration";
import { requireOrderCtx } from "@/lib/orders/context";
import { fail, type OrderResult } from "@/lib/orders/errors";
import { isUuid } from "@/lib/catalog/service-core";

/**
 * Lo que la cuenta lee de cocina (modalidad y estado por ronda). Solo lee. Mismo acceso que la
 * cuenta y el cobro: `order.manage`, o `payment.take` si el cajero solo tiene ese. La base
 * decide qué se ve (RLS de `kitchen_rounds`); el negocio sale de la sesión, nunca del argumento.
 */
export async function getAccountKitchenAction(orderId: unknown): Promise<OrderResult<AccountKitchen>> {
  try {
    if (!isUuid(orderId)) return fail("invalid");
    let ctx = await requireOrderCtx("order.manage");
    if (!ctx.ok && ctx.error === "forbidden") ctx = await requireOrderCtx("payment.take");
    if (!ctx.ok) return ctx;
    return await getAccountKitchen(ctx.data, orderId);
  } catch (e) {
    console.error("getAccountKitchenAction falló", e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}
