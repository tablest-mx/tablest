import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { listPurchases } from "@/lib/inventory/service";
import type { InvCtx } from "@/lib/inventory/types";
import { memDb, type MemDbOptions, type Row } from "./inventory-mem-db";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ORG = u(1);
const BRANCH = u(10);

const setup = (opts: MemDbOptions = {}, branchId: string | null = BRANCH) => {
  const db = memDb(opts);
  return { db, ctx: { db: db as unknown as SupabaseClient, orgId: ORG, branchId } as InvCtx };
};
const purchase = (n: number, extra: Row = {}): Row => ({
  id: u(100 + n),
  org_id: ORG,
  branch_id: BRANCH,
  supplier: "Central",
  reference: `F-${n}`,
  total_cents: 1000 * n,
  created_at: `2026-11-${String(n).padStart(2, "0")}T12:00:00Z`,
  ...extra,
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("listPurchases", () => {
  it("devuelve las últimas 20 de la sucursal, la más reciente primero", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => purchase(i + 1));
    rows.push(purchase(26, { branch_id: u(11) }), purchase(27, { org_id: u(2) }));
    const { ctx } = setup({ tables: { inventory_purchases: rows } });
    const r = await listPurchases(ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data).toHaveLength(20);
    expect(r.data[0]).toEqual({ id: u(125), supplier: "Central", reference: "F-25", totalCents: 25000, createdAt: "2026-11-25T12:00:00Z" });
    expect(r.data[19].reference).toBe("F-6");
  });
  it("sin sucursal: lista vacía sin consultar", async () => {
    const { db, ctx } = setup({}, null);
    expect(await listPurchases(ctx)).toEqual({ ok: true, data: [] });
    expect(db.reads).toEqual([]);
  });
  it("proveedor y referencia ausentes salen null", async () => {
    const { ctx } = setup({ tables: { inventory_purchases: [purchase(1, { supplier: null, reference: null })] } });
    const r = await listPurchases(ctx);
    expect(r.ok && r.data[0]).toMatchObject({ supplier: null, reference: null });
  });
  it("un fallo de la base es una llave cerrada, sin texto de la base", async () => {
    const { ctx } = setup({
      fail: [{ table: "inventory_purchases", op: "select", error: { code: "42501", message: "secreto" } }],
    });
    const r = await listPurchases(ctx);
    expect(r).toEqual({ ok: false, error: "forbidden" });
    expect(JSON.stringify(r)).not.toContain("secreto");
  });
});
