import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  adjustStamps,
  getOrderLoyalty,
  getSaleStamps,
  linkCustomer,
  lookupCustomer,
  registerCustomer,
} from "@/lib/customers/service";

const ORG = "00000001-0000-4000-8000-000000000000";
const BR = "00000002-0000-4000-8000-000000000000";
const mk = (res: { data?: unknown; error?: { code?: string; message?: string } | null }) => {
  const rpc = vi.fn().mockResolvedValue({ data: res.data ?? null, error: res.error ?? null });
  return { rpc, ctx: { db: { rpc } as unknown as SupabaseClient, orgId: ORG, branchId: BR } };
};
const json = {
  id: "c1",
  display_name: "Ana",
  phone_last4: "4567",
  is_staff: false,
  balance: 3,
  stamps: 3,
  stamps_required: 10,
  program_active: true,
};
const summary = {
  id: "c1",
  displayName: "Ana",
  phoneLast4: "4567",
  isStaff: false,
  balance: 3,
  stamps: 3,
  stampsRequired: 10,
  programActive: true,
};

describe("lookupCustomer", () => {
  it("manda las firmas y pasa a camelCase", async () => {
    const { rpc, ctx } = mk({ data: { found: true, customer: json } });
    expect(await lookupCustomer(ctx, "+529981234567")).toEqual({ ok: true, data: summary });
    expect(rpc).toHaveBeenCalledWith("customer_lookup", { p_org: ORG, p_branch: BR, p_phone: "+529981234567" });
  });
  it("no encontrado es null", async () => {
    const { ctx } = mk({ data: { found: false } });
    expect(await lookupCustomer(ctx, "+529981234567")).toEqual({ ok: true, data: null });
  });
  it("rate_limited", async () => {
    const { ctx } = mk({ error: { code: "P0001", message: "rate_limited" } });
    expect(await lookupCustomer(ctx, "+529981234567")).toEqual({ ok: false, error: "rate_limited" });
  });
});

describe("registerCustomer", () => {
  it("envía versión del aviso y mapea created", async () => {
    const { rpc, ctx } = mk({ data: { created: true, customer: json } });
    const r = await registerCustomer(ctx, { phoneE164: "+529981234567", displayName: "Ana" });
    expect(r).toEqual({ ok: true, data: { created: true, customer: summary } });
    expect(rpc).toHaveBeenCalledWith("customer_register", {
      p_org: ORG,
      p_branch: BR,
      p_phone: "+529981234567",
      p_display_name: "Ana",
      p_notice_version: "2026-11-30",
    });
  });
  it("duplicado: created false sin cliente", async () => {
    const { ctx } = mk({ data: { created: false } });
    const r = await registerCustomer(ctx, { phoneE164: "+529981234567", displayName: null });
    expect(r).toEqual({ ok: true, data: { created: false, customer: null } });
  });
});

describe("linkCustomer", () => {
  it("manda p_customer y mapea la respuesta", async () => {
    const { rpc, ctx } = mk({ data: { version: 6, customer_id: "c1", customer_name: "Ana" } });
    expect(await linkCustomer(ctx, "o1", 5, "c1")).toEqual({
      ok: true,
      data: { version: 6, customerId: "c1", customerName: "Ana" },
    });
    expect(rpc).toHaveBeenCalledWith("set_order_customer_link", {
      p_org: ORG,
      p_branch: BR,
      p_order: "o1",
      p_expected_version: 5,
      p_customer: "c1",
    });
  });
  it("stale se mapea", async () => {
    const { ctx } = mk({ error: { code: "P0001", message: "stale" } });
    expect(await linkCustomer(ctx, "o1", 5, null)).toEqual({ ok: false, error: "stale" });
  });
});

describe("getOrderLoyalty / getSaleStamps / adjustStamps", () => {
  it("estado de la cuenta con y sin cliente", async () => {
    const a = mk({ data: { program_active: true, stamps_required: 10, customer: json } });
    expect(await getOrderLoyalty(a.ctx, "o1")).toEqual({
      ok: true,
      data: { programActive: true, stampsRequired: 10, customer: summary },
    });
    expect(a.rpc).toHaveBeenCalledWith("loyalty_order_state", { p_org: ORG, p_branch: BR, p_order: "o1" });
    const b = mk({ data: { program_active: false, stamps_required: 10, customer: null } });
    expect(await getOrderLoyalty(b.ctx, "o1")).toEqual({
      ok: true,
      data: { programActive: false, stampsRequired: 10, customer: null },
    });
  });
  it("sellos de la venta", async () => {
    const a = mk({ data: { customer: true, stamps: 3, required: 10 } });
    expect(await getSaleStamps(a.ctx, "o1")).toEqual({ ok: true, data: { stamps: 3, required: 10 } });
    expect(a.rpc).toHaveBeenCalledWith("loyalty_sale_stamps", { p_org: ORG, p_branch: BR, p_order: "o1" });
    const b = mk({ data: { customer: false } });
    expect(await getSaleStamps(b.ctx, "o1")).toEqual({ ok: true, data: null });
  });
  it("ajuste", async () => {
    const { rpc, ctx } = mk({ data: { ledger_id: "l1", balance: 0, stamps: 0 } });
    const r = await adjustStamps(ctx, {
      customerId: "c1",
      delta: -3,
      reason: "canje manual",
      requestId: "r1",
      authorizationId: null,
    });
    expect(r).toEqual({ ok: true, data: { ledgerId: "l1", balance: 0, stamps: 0 } });
    expect(rpc).toHaveBeenCalledWith("loyalty_adjust", {
      p_org: ORG,
      p_customer: "c1",
      p_delta: -3,
      p_reason: "canje manual",
      p_request_id: "r1",
      p_authorization: null,
    });
  });
});
