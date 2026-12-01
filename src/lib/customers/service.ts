import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OrderCtx, TotalsChange } from "@/lib/orders/service";
import { mapCustomerRpcError, type CustomerResult } from "./errors";
import { CUSTOMER_NOTICE_VERSION } from "./notice";
import type { CustomerSummary, OrderLoyaltyState, RedeemState, RewardChange, SaleStamps } from "./types";

/**
 * Servicio de clientes de la caja. Cada función llama a UNA función de la base (0058) con la
 * sesión de quien llama; la base es la autoridad. Sin `server-only`: se prueba con una base falsa.
 */

type CustomerJson = {
  id: string;
  display_name: string | null;
  phone_last4: string | null;
  is_staff: boolean;
  balance: number;
  stamps: number;
  stamps_required: number;
  program_active: boolean;
};

const toSummary = (j: CustomerJson): CustomerSummary => ({
  id: j.id,
  displayName: j.display_name,
  phoneLast4: j.phone_last4,
  isStaff: j.is_staff,
  balance: j.balance,
  stamps: j.stamps,
  stampsRequired: j.stamps_required,
  programActive: j.program_active,
});

type RedeemJson = {
  available: number;
  reserved: number;
  rewards_in_order: number;
  max_rewards_per_order: number;
  can_redeem: boolean;
  options: { item_id: string; amount_cents: number }[];
};

const toRedeem = (j: RedeemJson): RedeemState => ({
  available: j.available,
  reserved: j.reserved,
  rewardsInOrder: j.rewards_in_order,
  maxRewardsPerOrder: j.max_rewards_per_order,
  canRedeem: j.can_redeem,
  options: (j.options ?? []).map((o) => ({ itemId: o.item_id, amountCents: o.amount_cents })),
});

async function call<T>(
  db: SupabaseClient,
  fn: string,
  args: Record<string, unknown>,
): Promise<CustomerResult<T>> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    const key = mapCustomerRpcError(error);
    if (key === "failed") console.error("clientes: error de base", fn, error.code || "sin codigo");
    return { ok: false, error: key };
  }
  if (data === null || data === undefined) return { ok: false, error: "failed" };
  return { ok: true, data: data as T };
}

/** Busca por teléfono E.164 (ya normalizado). Sin coincidencia -> data null. */
export async function lookupCustomer(
  ctx: OrderCtx,
  phoneE164: string,
): Promise<CustomerResult<CustomerSummary | null>> {
  const r = await call<{ found: boolean; customer?: CustomerJson }>(ctx.db, "customer_lookup", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_phone: phoneE164,
  });
  if (!r.ok) return r;
  return { ok: true, data: r.data.found && r.data.customer ? toSummary(r.data.customer) : null };
}

/** Alta con consentimiento. Teléfono ya registrado -> `created: false` y sin cliente. */
export async function registerCustomer(
  ctx: OrderCtx,
  input: { phoneE164: string; displayName: string | null },
): Promise<CustomerResult<{ created: boolean; customer: CustomerSummary | null }>> {
  const r = await call<{ created: boolean; customer?: CustomerJson }>(ctx.db, "customer_register", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_phone: input.phoneE164,
    p_display_name: input.displayName,
    p_notice_version: CUSTOMER_NOTICE_VERSION,
  });
  if (!r.ok) return r;
  return {
    ok: true,
    data: {
      created: r.data.created === true,
      customer: r.data.customer ? toSummary(r.data.customer) : null,
    },
  };
}

/** Liga (o con null desliga) un cliente a la cuenta abierta. */
export async function linkCustomer(
  ctx: OrderCtx,
  orderId: string,
  expectedVersion: number,
  customerId: string | null,
): Promise<CustomerResult<{ version: number; customerId: string | null; customerName: string | null }>> {
  const r = await call<{ version: number; customer_id: string | null; customer_name: string | null }>(
    ctx.db,
    "set_order_customer_link",
    {
      p_org: ctx.orgId,
      p_branch: ctx.branchId,
      p_order: orderId,
      p_expected_version: expectedVersion,
      p_customer: customerId,
    },
  );
  if (!r.ok) return r;
  return {
    ok: true,
    data: { version: r.data.version, customerId: r.data.customer_id, customerName: r.data.customer_name },
  };
}

/** Programa y cliente ligado de una cuenta. */
export async function getOrderLoyalty(
  ctx: OrderCtx,
  orderId: string,
): Promise<CustomerResult<OrderLoyaltyState>> {
  const r = await call<{
    program_active: boolean;
    stamps_required: number;
    customer: CustomerJson | null;
    redeem?: RedeemJson | null;
  }>(
    ctx.db,
    "loyalty_order_state",
    { p_org: ctx.orgId, p_branch: ctx.branchId, p_order: orderId },
  );
  if (!r.ok) return r;
  return {
    ok: true,
    data: {
      programActive: r.data.program_active,
      stampsRequired: r.data.stamps_required,
      customer: r.data.customer ? toSummary(r.data.customer) : null,
      redeem: r.data.redeem ? toRedeem(r.data.redeem) : null,
    },
  };
}

/** Canjea una pieza gratis en la cuenta (la base exige `reward.redeem` o comprobante de gerente con motivo). */
export async function redeemReward(
  ctx: OrderCtx,
  input: {
    orderId: string;
    expectedVersion: number;
    itemId: string;
    reason: string | null;
    authorizationId: string | null;
    /** Llave de idempotencia; si falta se genera una por llamada. */
    requestId?: string;
  },
): Promise<CustomerResult<RewardChange>> {
  const r = await call<TotalsChange & { reward_id: string; amount_cents: number }>(ctx.db, "redeem_reward", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_order: input.orderId,
    p_expected_version: input.expectedVersion,
    p_item: input.itemId,
    p_request_id: input.requestId ?? randomUUID(),
    p_reason: input.reason,
    p_authorization: input.authorizationId,
  });
  if (!r.ok) return r;
  const { reward_id, amount_cents, ...totals } = r.data;
  return { ok: true, data: { ...totals, rewardId: reward_id, amountCents: amount_cents } };
}

/** Quita un canje de la cuenta abierta. */
export async function removeReward(
  ctx: OrderCtx,
  input: { orderId: string; expectedVersion: number; rewardId: string },
): Promise<CustomerResult<TotalsChange>> {
  return call<TotalsChange>(ctx.db, "remove_reward", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_order: input.orderId,
    p_expected_version: input.expectedVersion,
    p_reward: input.rewardId,
  });
}

/** Ajuste manual de sellos (la base exige `loyalty.adjust` o comprobante de gerente). */
export async function adjustStamps(
  ctx: { db: SupabaseClient; orgId: string },
  input: {
    customerId: string;
    delta: number;
    reason: string;
    requestId: string;
    authorizationId: string | null;
  },
): Promise<CustomerResult<{ ledgerId: string; balance: number; stamps: number }>> {
  const r = await call<{ ledger_id: string; balance: number; stamps: number }>(ctx.db, "loyalty_adjust", {
    p_org: ctx.orgId,
    p_customer: input.customerId,
    p_delta: input.delta,
    p_reason: input.reason,
    p_request_id: input.requestId,
    p_authorization: input.authorizationId,
  });
  if (!r.ok) return r;
  return {
    ok: true,
    data: { ledgerId: r.data.ledger_id, balance: r.data.balance, stamps: r.data.stamps },
  };
}

/** Sellos del cliente tras una venta cobrada (para el recibo); null si la venta no tiene cliente. */
export async function getSaleStamps(
  ctx: OrderCtx,
  orderId: string,
): Promise<CustomerResult<SaleStamps | null>> {
  const r = await call<{ customer: boolean; stamps?: number; required?: number }>(
    ctx.db,
    "loyalty_sale_stamps",
    { p_org: ctx.orgId, p_branch: ctx.branchId, p_order: orderId },
  );
  if (!r.ok) return r;
  if (!r.data.customer) return { ok: true, data: null };
  return { ok: true, data: { stamps: r.data.stamps ?? 0, required: r.data.required ?? 0 } };
}
