import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getOrder } from "@/lib/orders/service";

describe("getOrder", () => {
  it("lee customer_id de la cuenta", async () => {
    const select = vi.fn();
    const chain: Record<string, unknown> = {};
    chain.eq = () => chain;
    chain.maybeSingle = async () => ({ data: null, error: null });
    select.mockReturnValue(chain);
    const db = { from: () => ({ select }) } as unknown as SupabaseClient;
    const r = await getOrder({ db, orgId: "o", branchId: "b" }, "x");
    expect(r).toEqual({ ok: false, error: "not_found" });
    expect(select.mock.calls[0][0]).toMatch(/\bcustomer_id\b/);
  });
});
