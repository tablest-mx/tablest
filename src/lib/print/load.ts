import "server-only";
import { getTranslations } from "next-intl/server";
import { isUuid } from "@/lib/catalog/service-core";
import { requireOrderCtx } from "@/lib/orders/context";
import { fail, type OrderResult } from "@/lib/orders/errors";
import { getOrder, getSale, type OrderCtx } from "@/lib/orders/service";
import { takeoutLabel } from "@/lib/orders/tables-view";
import { getPrintConfig } from "./config";
import type { TicketPayload } from "./ticket";

export type TicketRequest =
  | { kind: "comanda"; orderId: string; round: string }
  | { kind: "cuenta"; orderId: string }
  | { kind: "recibo"; orderId: string };

/**
 * Mismo acceso que la pantalla que abre el ticket y que sus lectores (`getOrderAction`): la
 * cuenta y la comanda piden `order.manage` (o `payment.take`, como el cobro); el recibo pide
 * `payment.take`. Sin sesión de caja o sin permiso no se lee nada.
 */
async function ctxFor(kind: TicketRequest["kind"]): Promise<OrderResult<OrderCtx>> {
  if (kind === "recibo") return requireOrderCtx("payment.take");
  const own = await requireOrderCtx("order.manage");
  if (!own.ok && own.error === "forbidden") return requireOrderCtx("payment.take");
  return own;
}

/** Quién abrió la cuenta, si se puede leer; nunca bloquea el ticket. */
async function waiterName(ctx: OrderCtx, userId: string): Promise<string | null> {
  try {
    const { data } = await ctx.db
      .from("memberships")
      .select("display_name")
      .eq("org_id", ctx.orgId)
      .eq("user_id", userId)
      .maybeSingle<{ display_name: string | null }>();
    return data?.display_name?.trim() || null;
  } catch {
    return null;
  }
}

/** Lee todo lo que el ticket necesita (solo lectura: imprimir nunca cambia datos). */
export async function loadTicket(req: TicketRequest): Promise<OrderResult<TicketPayload>> {
  const ctx = await ctxFor(req.kind);
  if (!ctx.ok) return ctx;
  if (!isUuid(req.orderId)) return fail("not_found");
  let round = 0;
  if (req.kind === "comanda") {
    round = /^[0-9]{1,6}$/.test(req.round) ? Number(req.round) : 0;
    if (round < 1) return fail("not_found");
  }

  const [data, cfg] = await Promise.all([
    req.kind === "recibo" ? getSale(ctx.data, req.orderId) : getOrder(ctx.data, req.orderId),
    getPrintConfig({ db: ctx.data.db, orgId: ctx.data.orgId }),
  ]);
  if (!data.ok) return data;
  if (!cfg.ok) return cfg;
  const order = data.data;

  const t = await getTranslations("caja");
  let label: string;
  if (order.kind === "takeout" || order.table_id === null) {
    label = takeoutLabel(order, t("takeoutWord"));
  } else {
    const { data: table } = await ctx.data.db
      .from("dining_tables")
      .select("name")
      .eq("org_id", ctx.data.orgId)
      .eq("branch_id", ctx.data.branchId)
      .eq("id", order.table_id)
      .maybeSingle<{ name: string }>();
    label = table?.name ?? t(req.kind === "recibo" ? "sale.tableFallback" : "account.tableFallback");
  }

  const waiter = await waiterName(ctx.data, order.opened_by);
  const base = { ...cfg.data, label, waiter };
  if (req.kind === "comanda") return { ok: true, data: { ...base, kind: "comanda", order, round } };
  if (req.kind === "cuenta") return { ok: true, data: { ...base, kind: "cuenta", order } };
  return { ok: true, data: { ...base, kind: "recibo", sale: data.data as Extract<TicketPayload, { kind: "recibo" }>["sale"] } };
}
