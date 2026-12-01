"use server";

import { isUuid } from "@/lib/catalog/service-core";
import { requireOrderCtx, type OrderPermission } from "@/lib/orders/context";
import type { OrderCtx } from "@/lib/orders/service";
import { normalizePhone } from "@/lib/customers/phone";
import { displayNameOf, reasonOf, stampDeltaOf } from "@/lib/customers/validate";
import type { CustomerResult } from "@/lib/customers/errors";
import type { CustomerSummary, OrderLoyaltyState } from "@/lib/customers/types";
import {
  adjustStamps,
  getOrderLoyalty,
  linkCustomer,
  lookupCustomer,
  registerCustomer,
} from "@/lib/customers/service";

/**
 * Acciones de servidor de clientes en la caja. Puntos de entrada PÚBLICOS: la forma se valida
 * aquí ANTES de pedir el contexto (la base valida de nuevo). Ninguna recibe `orgId`.
 */

const INT32_MAX = 2_147_483_647;
const INVALID = { ok: false, error: "invalid" } as const;

async function run<T>(
  label: string,
  permission: OrderPermission,
  fn: (ctx: OrderCtx) => Promise<CustomerResult<T>>,
): Promise<CustomerResult<T>> {
  try {
    const ctx = await requireOrderCtx(permission, null);
    if (!ctx.ok) return ctx;
    return await fn(ctx.data);
  } catch (e) {
    console.error(`${label} falló`, e instanceof Error ? e.message : "error");
    return { ok: false, error: "failed" };
  }
}

const obj = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export async function lookupCustomerAction(rawPhone: unknown): Promise<CustomerResult<CustomerSummary | null>> {
  const phone = normalizePhone(rawPhone);
  if (!phone.ok) return INVALID;
  return run("lookupCustomerAction", "order.manage", (ctx) => lookupCustomer(ctx, phone.e164));
}

export async function registerCustomerAction(
  raw: unknown,
): Promise<CustomerResult<{ created: boolean; customer: CustomerSummary | null }>> {
  const b = obj(raw);
  const phone = normalizePhone(b.phone);
  const name = displayNameOf(b.displayName);
  if (!phone.ok || name === undefined || b.consent !== true) return INVALID;
  return run("registerCustomerAction", "order.manage", (ctx) =>
    registerCustomer(ctx, { phoneE164: phone.e164, displayName: name }),
  );
}

export async function linkCustomerAction(
  raw: unknown,
): Promise<CustomerResult<{ version: number; customerId: string | null; customerName: string | null }>> {
  const b = obj(raw);
  const version = b.version;
  if (
    !isUuid(b.orderId) ||
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 1 ||
    version > INT32_MAX ||
    (b.customerId !== null && !isUuid(b.customerId))
  ) {
    return INVALID;
  }
  const orderId = b.orderId;
  const customerId = b.customerId as string | null;
  return run("linkCustomerAction", "order.manage", (ctx) => linkCustomer(ctx, orderId, version, customerId));
}

export async function orderLoyaltyAction(rawOrderId: unknown): Promise<CustomerResult<OrderLoyaltyState>> {
  if (!isUuid(rawOrderId)) return INVALID;
  return run("orderLoyaltyAction", "order.manage", (ctx) => getOrderLoyalty(ctx, rawOrderId));
}

export async function adjustStampsAction(
  raw: unknown,
): Promise<CustomerResult<{ ledgerId: string; balance: number; stamps: number }>> {
  const b = obj(raw);
  const delta = stampDeltaOf(b.delta);
  const reason = reasonOf(b.reason);
  const auth = b.authorizationId === undefined || b.authorizationId === null ? null : b.authorizationId;
  if (
    !isUuid(b.customerId) ||
    delta === null ||
    reason === null ||
    !isUuid(b.requestId) ||
    (auth !== null && !isUuid(auth))
  ) {
    return INVALID;
  }
  const customerId = b.customerId;
  const requestId = b.requestId;
  return run("adjustStampsAction", "order.manage", (ctx) =>
    adjustStamps(ctx, { customerId, delta, reason, requestId, authorizationId: auth }),
  );
}
