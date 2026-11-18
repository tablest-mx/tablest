import "server-only";
import { getTranslations } from "next-intl/server";
import { isUuid } from "@/lib/catalog/service-core";
import { authorizeDeviceManager } from "@/lib/auth/link";
import { requireOrderCtx } from "@/lib/orders/context";
import { fail, type OrderResult } from "@/lib/orders/errors";
import { getOrder, getSale, type OrderCtx } from "@/lib/orders/service";
import { takeoutLabel } from "@/lib/orders/tables-view";
import { createServerClient } from "@/lib/supabase/server";
import { getPrintConfig } from "./config";
import type { TicketPayload } from "./ticket";

export type TicketRequest =
  | { kind: "comanda"; orderId: string; round: string; reprint?: boolean }
  | { kind: "cuenta"; orderId: string }
  | { kind: "recibo"; orderId: string }
  | { kind: "prueba"; org: string };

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

/**
 * Ticket de prueba del negocio `org` (viene de la dirección, pero nunca se confía en ella): lo abre
 * solo un dueño o gerente activo de ESE negocio con sesión de correo (el mismo control que la
 * pantalla de Ajustes y /dispositivos; una cuenta de empleado no entra). Imprime con el ancho,
 * encabezado y pie guardados. Solo lectura.
 */
async function loadTestTicket(org: string): Promise<OrderResult<TicketPayload>> {
  const db = await createServerClient();
  const allowed = await authorizeDeviceManager(db, org);
  if (!allowed.ok) return fail(allowed.error);
  const cfg = await getPrintConfig({ db, orgId: allowed.orgId });
  if (!cfg.ok) return cfg;
  return { ok: true, data: { ...cfg.data, label: "", waiter: null, kind: "prueba" } };
}

/** Lee todo lo que el ticket necesita (solo lectura: imprimir nunca cambia datos). */
export async function loadTicket(req: TicketRequest): Promise<OrderResult<TicketPayload>> {
  if (req.kind === "prueba") return loadTestTicket(req.org);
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
  if (req.kind === "comanda") return { ok: true, data: { ...base, kind: "comanda", order, round, reprint: req.reprint === true } };
  if (req.kind === "cuenta") return { ok: true, data: { ...base, kind: "cuenta", order } };
  return { ok: true, data: { ...base, kind: "recibo", sale: data.data as Extract<TicketPayload, { kind: "recibo" }>["sale"] } };
}
