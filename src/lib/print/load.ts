import "server-only";
import { getTranslations } from "next-intl/server";
import { isUuid } from "@/lib/catalog/service-core";
import { authorizeDeviceManager } from "@/lib/auth/link";
import { getSaleStamps } from "@/lib/customers/service";
import { requireOrderCtx } from "@/lib/orders/context";
import { fail, type OrderResult } from "@/lib/orders/errors";
import { getOrder, getSale, type OrderCtx } from "@/lib/orders/service";
import { takeoutLabel } from "@/lib/orders/tables-view";
import { createServerClient } from "@/lib/supabase/server";
import { getBusinessProfile } from "@/lib/branding/service";
import { ticketHeader } from "./branding";
import { ticketPermissions } from "./permissions";
import { getPrintConfigState, type PrintConfig } from "./config";
import type { TicketPayload } from "./ticket";

export type TicketRequest =
  | { kind: "comanda"; orderId: string; round: string; reprint?: boolean }
  | { kind: "cuenta"; orderId: string }
  | { kind: "recibo"; orderId: string }
  | { kind: "prueba"; org: string };

/**
 * Mismo acceso que la pantalla que abre el ticket y que sus lectores (`getOrderAction`): la
 * comanda pide `order.manage` (o `payment.take`, como el cobro); la cuenta y el recibo piden solo
 * `payment.take` (ver `ticketPermissions`). Sin sesión de caja o sin permiso no se lee nada.
 */
async function ctxFor(kind: TicketRequest["kind"]): Promise<OrderResult<OrderCtx>> {
  let last: OrderResult<OrderCtx> = fail("forbidden");
  for (const permission of ticketPermissions(kind)) {
    last = await requireOrderCtx(permission);
    if (last.ok || last.error !== "forbidden") return last;
  }
  return last;
}

/**
 * Configuración de impresión con el encabezado resuelto (nombre comercial > impresión > negocio) y el
 * logo monocromo (URL firmada de 15 min, leída ahora). Si el perfil no se puede leer, el ticket sale
 * como antes (encabezado guardado, sin logo): un fallo de marca nunca lo rompe.
 */
async function brandedConfig(
  ctx: { db: OrderCtx["db"]; orgId: string },
  /** false (comanda): ni nombre comercial ni logo, y no se lee el perfil. */
  branded = true,
): Promise<OrderResult<{ cfg: PrintConfig; logoUrl: string | null }>> {
  const state = await getPrintConfigState(ctx);
  if (!state.ok) return state;
  if (!branded) return { ok: true, data: { cfg: state.data.config, logoUrl: null } };
  const profile = await getBusinessProfile(ctx).catch(() => null);
  if (!profile || !profile.ok) return { ok: true, data: { cfg: state.data.config, logoUrl: null } };
  const header = ticketHeader(
    profile.data.commercialName,
    state.data.stored ? state.data.config.header : "",
    profile.data.displayName,
  );
  return { ok: true, data: { cfg: { ...state.data.config, header }, logoUrl: profile.data.logoMonoUrl } };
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
  const branded = await brandedConfig({ db, orgId: allowed.orgId });
  if (!branded.ok) return branded;
  return { ok: true, data: { ...branded.data.cfg, logoUrl: branded.data.logoUrl, label: "", waiter: null, kind: "prueba" } };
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
    brandedConfig({ db: ctx.data.db, orgId: ctx.data.orgId }, req.kind !== "comanda"),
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
  const base = { ...cfg.data.cfg, label, waiter };
  // La comanda no lleva logo ni nombre comercial: sale como siempre.
  if (req.kind === "comanda") return { ok: true, data: { ...base, kind: "comanda", order, round, reprint: req.reprint === true } };
  const withLogo = { ...base, logoUrl: cfg.data.logoUrl };
  if (req.kind === "cuenta") return { ok: true, data: { ...withLogo, kind: "cuenta", order } };
  // Los sellos son un extra: si la lectura falla, el recibo sale igual, sin la línea.
  const stamps = await getSaleStamps(ctx.data, req.orderId).then(
    (r) => (r.ok ? r.data : null),
    () => null,
  );
  return { ok: true, data: { ...withLogo, kind: "recibo", sale: data.data as Extract<TicketPayload, { kind: "recibo" }>["sale"], stamps } };
}
