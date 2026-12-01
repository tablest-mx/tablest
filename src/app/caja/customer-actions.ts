"use server";

import { isUuid } from "@/lib/catalog/service-core";
import { requireOrderCtx, type OrderPermission } from "@/lib/orders/context";
import type { OrderCtx } from "@/lib/orders/service";
import { normalizePhone } from "@/lib/customers/phone";
import { displayNameOf, reasonOf, stampDeltaOf } from "@/lib/customers/validate";
import type { CustomerResult } from "@/lib/customers/errors";
import type { TotalsChange } from "@/lib/orders/service";
import type { CustomerSummary, OrderLoyaltyState, RewardChange } from "@/lib/customers/types";
import {
  adjustStamps,
  getOrderLoyalty,
  linkCustomer,
  lookupCustomer,
  redeemReward,
  registerCustomer,
  removeReward,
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

const isVersion = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= INT32_MAX;

export async function redeemRewardAction(raw: unknown): Promise<CustomerResult<RewardChange>> {
  const b = obj(raw);
  const version = b.version;
  const rawReason = b.reason === undefined || b.reason === null ? null : b.reason;
  const rawAuth = b.authorizationId === undefined || b.authorizationId === null ? null : b.authorizationId;
  const rawReq = b.requestId === undefined || b.requestId === null ? undefined : b.requestId;
  if (!isUuid(b.orderId) || !isUuid(b.itemId) || !isVersion(version)) return INVALID;
  if (rawAuth !== null && !isUuid(rawAuth)) return INVALID;
  if (rawReq !== undefined && !isUuid(rawReq)) return INVALID;
  let reason: string | null = null;
  if (rawReason !== null) {
    if (typeof rawReason !== "string") return INVALID;
    if (rawReason.trim() !== "") {
      reason = reasonOf(rawReason);
      if (reason === null) return INVALID;
    }
  }
  // El comprobante de gerente se consume con motivo (la base lo exige).
  if (rawAuth !== null && reason === null) return INVALID;
  const orderId = b.orderId;
  const itemId = b.itemId;
  return run("redeemRewardAction", "order.manage", (ctx) =>
    redeemReward(ctx, {
      orderId,
      expectedVersion: version,
      itemId,
      reason,
      authorizationId: rawAuth,
      ...(rawReq !== undefined ? { requestId: rawReq } : {}),
    }),
  );
}

export async function removeRewardAction(raw: unknown): Promise<CustomerResult<TotalsChange>> {
  const b = obj(raw);
  const version = b.version;
  if (!isUuid(b.orderId) || !isUuid(b.rewardId) || !isVersion(version)) return INVALID;
  const orderId = b.orderId;
  const rewardId = b.rewardId;
  return run("removeRewardAction", "order.manage", (ctx) =>
    removeReward(ctx, { orderId, expectedVersion: version, rewardId }),
  );
}
