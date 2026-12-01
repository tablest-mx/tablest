import type { SupabaseClient } from "@supabase/supabase-js";
import { mapCustomerRpcError, type CustomerResult } from "./errors";
import { DEFAULT_PROGRAM, toRpcConfig, type ProgramConfig } from "./program";

/**
 * Servicio de administración de clientes y del programa (dueño o gerente con correo). Cada función
 * llama a UNA función de la base (0058) o lee con la sesión de quien llama (RLS: `customer_access`);
 * la base es la autoridad. Sin `server-only`: se prueba con una base falsa y con la real.
 * Aquí sí viaja el teléfono completo (lo ve el dueño o el gerente); nunca debe ir a bitácoras.
 */

type Ctx = { db: SupabaseClient; orgId: string };

const PAGE_SIZE = 50 as const;

export type CustomerRow = {
  id: string;
  displayName: string | null;
  phoneE164: string;
  isStaff: boolean;
  stamps: number;
  lastVisitAt: string | null;
  createdAt: string;
};

export type LedgerEntry = {
  id: string;
  kind: string;
  delta: number;
  orderId: string | null;
  folio: number | null;
  reason: string | null;
  createdAt: string;
  createdByName: string | null;
  authorizedByName: string | null;
};

export type CustomerDetail = {
  customer: {
    id: string;
    displayName: string | null;
    phoneE164: string;
    isStaff: boolean;
    consentAt: string | null;
    consentNoticeVersion: string | null;
    createdAt: string;
    lastVisitAt: string | null;
    balance: number;
    stamps: number;
  };
  ledger: LedgerEntry[];
  sales: { orderId: string; folio: number | null; closedAt: string; totalCents: number }[];
};

export type ProgramChoices = {
  products: { id: string; name: string; categoryId: string; active: boolean }[];
  categories: { id: string; name: string }[];
};

async function rpc<T>(ctx: Ctx, fn: string, args: Record<string, unknown>): Promise<CustomerResult<T>> {
  const { data, error } = await ctx.db.rpc(fn, { p_org: ctx.orgId, ...args });
  if (error) {
    const key = mapCustomerRpcError(error);
    if (key === "failed") console.error("clientes: error de base", fn, error.code || "sin codigo");
    return { ok: false, error: key };
  }
  if (data === null || data === undefined) return { ok: false, error: "failed" };
  return { ok: true, data: data as T };
}

/** Lista paginada (50 por página; `page` desde 1). `query` vacío = todos. */
export async function listCustomers(
  ctx: Ctx,
  q: { query: string | null; page: number },
): Promise<CustomerResult<{ total: number; rows: CustomerRow[]; pageSize: typeof PAGE_SIZE }>> {
  if (!Number.isInteger(q.page) || q.page < 1) return { ok: false, error: "invalid" };
  const r = await rpc<{
    total: number;
    rows: {
      id: string;
      display_name: string | null;
      phone_e164: string;
      is_staff: boolean;
      stamps: number;
      last_visit_at: string | null;
      created_at: string;
    }[];
  }>(ctx, "customer_list", { p_query: q.query, p_limit: PAGE_SIZE, p_offset: (q.page - 1) * PAGE_SIZE });
  if (!r.ok) return r;
  return {
    ok: true,
    data: {
      total: r.data.total,
      pageSize: PAGE_SIZE,
      rows: r.data.rows.map((x) => ({
        id: x.id,
        displayName: x.display_name,
        phoneE164: x.phone_e164,
        isStaff: x.is_staff,
        stamps: x.stamps,
        lastVisitAt: x.last_visit_at,
        createdAt: x.created_at,
      })),
    },
  };
}

/** Ficha del cliente: datos, libro de sellos (200) y ventas cobradas (100). */
export async function getCustomerDetail(ctx: Ctx, id: string): Promise<CustomerResult<CustomerDetail>> {
  const r = await rpc<{
    customer: {
      id: string;
      display_name: string | null;
      phone_e164: string;
      is_staff: boolean;
      consent_at: string | null;
      consent_notice_version: string | null;
      created_at: string;
      last_visit_at: string | null;
      balance: number;
      stamps: number;
    };
    ledger: {
      id: string;
      kind: string;
      delta: number;
      order_id: string | null;
      folio: number | null;
      reason: string | null;
      created_at: string;
      created_by_name: string | null;
      authorized_by_name: string | null;
    }[];
    sales: { order_id: string; folio: number | null; closed_at: string; total_cents: number }[];
  }>(ctx, "customer_detail", { p_customer: id });
  if (!r.ok) return r;
  const c = r.data.customer;
  return {
    ok: true,
    data: {
      customer: {
        id: c.id,
        displayName: c.display_name,
        phoneE164: c.phone_e164,
        isStaff: c.is_staff,
        consentAt: c.consent_at,
        consentNoticeVersion: c.consent_notice_version,
        createdAt: c.created_at,
        lastVisitAt: c.last_visit_at,
        balance: c.balance,
        stamps: c.stamps,
      },
      ledger: r.data.ledger.map((l) => ({
        id: l.id,
        kind: l.kind,
        delta: l.delta,
        orderId: l.order_id,
        folio: l.folio,
        reason: l.reason,
        createdAt: l.created_at,
        createdByName: l.created_by_name,
        authorizedByName: l.authorized_by_name,
      })),
      sales: r.data.sales.map((s) => ({
        orderId: s.order_id,
        folio: s.folio,
        closedAt: s.closed_at,
        totalCents: s.total_cents,
      })),
    },
  };
}

type ProgramRow = {
  active: boolean;
  stamps_required: number;
  reward_cap_cents: number | null;
  max_rewards_per_order: number;
  max_stamps_per_order: number;
  stamps_expire_days: number | null;
  promo_items_earn: boolean;
  reward_items_earn: boolean;
  same_sale_redeem: boolean;
};

type TargetRow = { role: "earn" | "reward"; product_id: string | null; category_id: string | null };

function failed(label: string, e: { code?: string } | null): { ok: false; error: "failed" } {
  console.error("clientes: lectura falló", label, e?.code || "sin codigo");
  return { ok: false, error: "failed" };
}

/** Programa vigente (por RLS) y cuántas fallas de acumulación esperan conciliación. */
export async function getProgram(ctx: Ctx): Promise<CustomerResult<{ config: ProgramConfig; failures: number }>> {
  const program = await ctx.db.from("loyalty_programs").select("*").eq("org_id", ctx.orgId).maybeSingle<ProgramRow & { id: string }>();
  if (program.error) return failed("loyalty_programs", program.error);
  const fails = await ctx.db
    .from("loyalty_failures")
    .select("id", { count: "exact", head: true })
    .eq("org_id", ctx.orgId);
  if (fails.error) return failed("loyalty_failures", fails.error);
  const failures = fails.count ?? 0;
  const p = program.data;
  if (!p) return { ok: true, data: { config: DEFAULT_PROGRAM, failures } };

  const targets = await ctx.db
    .from("loyalty_targets")
    .select("role, product_id, category_id")
    .eq("org_id", ctx.orgId)
    .eq("program_id", p.id);
  if (targets.error) return failed("loyalty_targets", targets.error);
  const pick = (role: "earn" | "reward", col: "product_id" | "category_id") =>
    ((targets.data ?? []) as TargetRow[])
      .filter((t) => t.role === role && t[col] !== null)
      .map((t) => t[col] as string)
      .sort();
  return {
    ok: true,
    data: {
      failures,
      config: {
        active: p.active,
        stampsRequired: p.stamps_required,
        rewardCapCents: p.reward_cap_cents,
        maxRewardsPerOrder: p.max_rewards_per_order,
        maxStampsPerOrder: p.max_stamps_per_order,
        stampsExpireDays: p.stamps_expire_days,
        promoItemsEarn: p.promo_items_earn,
        rewardItemsEarn: p.reward_items_earn,
        sameSaleRedeem: p.same_sale_redeem,
        earn: { products: pick("earn", "product_id"), categories: pick("earn", "category_id") },
        reward: { products: pick("reward", "product_id"), categories: pick("reward", "category_id") },
      },
    },
  };
}

/** Productos y categorías del negocio para elegir qué suma y qué se regala (activos o no). */
export async function loadProgramChoices(ctx: Ctx): Promise<CustomerResult<ProgramChoices>> {
  const [products, categories] = await Promise.all([
    ctx.db.from("products").select("id, name, category_id, active").eq("org_id", ctx.orgId).order("name").order("id"),
    ctx.db.from("categories").select("id, name").eq("org_id", ctx.orgId).order("sort_order").order("name").order("id"),
  ]);
  if (products.error) return failed("products", products.error);
  if (categories.error) return failed("categories", categories.error);
  return {
    ok: true,
    data: {
      products: ((products.data ?? []) as { id: string; name: string; category_id: string; active: boolean }[]).map((p) => ({
        id: p.id,
        name: p.name,
        categoryId: p.category_id,
        active: p.active,
      })),
      categories: ((categories.data ?? []) as { id: string; name: string }[]).map((c) => ({ id: c.id, name: c.name })),
    },
  };
}

/** Guarda el programa completo (reemplaza los objetivos). Devuelve lo que la base normalizó. */
export async function saveProgram(ctx: Ctx, c: ProgramConfig): Promise<CustomerResult<ProgramConfig>> {
  const r = await rpc<{
    active: boolean;
    stamps_required: number;
    reward_cap_cents: number | null;
    max_rewards_per_order: number;
    max_stamps_per_order: number;
    stamps_expire_days: number | null;
    promo_items_earn: boolean;
    reward_items_earn: boolean;
    same_sale_redeem: boolean;
    earn: { products: string[]; categories: string[] };
    reward: { products: string[]; categories: string[] };
  }>(ctx, "loyalty_program_save", { p_config: toRpcConfig(c) });
  if (!r.ok) return r;
  const d = r.data;
  return {
    ok: true,
    data: {
      active: d.active,
      stampsRequired: d.stamps_required,
      rewardCapCents: d.reward_cap_cents,
      maxRewardsPerOrder: d.max_rewards_per_order,
      maxStampsPerOrder: d.max_stamps_per_order,
      stampsExpireDays: d.stamps_expire_days,
      promoItemsEarn: d.promo_items_earn,
      rewardItemsEarn: d.reward_items_earn,
      sameSaleRedeem: d.same_sale_redeem,
      earn: { products: d.earn.products, categories: d.earn.categories },
      reward: { products: d.reward.products, categories: d.reward.categories },
    },
  };
}

/** Cambia el nombre de pila (null = sin nombre) y la marca de personal. */
export async function updateCustomer(
  ctx: Ctx,
  id: string,
  input: { displayName: string | null; isStaff: boolean },
): Promise<CustomerResult<null>> {
  const r = await rpc<unknown>(ctx, "customer_update", {
    p_customer: id,
    p_display_name: input.displayName,
    p_is_staff: input.isStaff,
  });
  return r.ok ? { ok: true, data: null } : r;
}

/** Recupera sellos pendientes por fallas de acumulación o reversa. */
export async function reconcile(ctx: Ctx): Promise<CustomerResult<{ earned: number; reversed: number }>> {
  return rpc<{ earned: number; reversed: number }>(ctx, "loyalty_reconcile", {});
}
