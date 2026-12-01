import type { SupabaseClient } from "@supabase/supabase-js";
import type { OrderCtx } from "@/lib/orders/service";
import { mapCustomerRpcError, type CustomerResult } from "./errors";
import { CUSTOMER_NOTICE_VERSION } from "./notice";
import type { CustomerSummary, OrderLoyaltyState, SaleStamps } from "./types";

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
  const r = await call<{ program_active: boolean; stamps_required: number; customer: CustomerJson | null }>(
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
    },
  };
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
