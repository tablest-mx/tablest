import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  loadShoppingList,
  loadStock,
  recordCount,
  recordPurchase,
  recordWaste,
  reverseItem,
  setConsume,
  setLevels,
} from "@/lib/inventory/service";
import type { InvCtx } from "@/lib/inventory/types";
import { idempotentRpc, memDb, type MemDbOptions, type Row } from "./inventory-mem-db";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ORG = u(1);
const BRANCH = u(10);
const ITEM = u(20);
const ITEM_B = u(21);
const REQ = u(60);
const OI = u(70);

function setup(opts: MemDbOptions = {}, branchId: string | null = BRANCH) {
  const db = memDb(opts);
  const ctx: InvCtx = { db: db as unknown as SupabaseClient, orgId: ORG, branchId };
  return { db, ctx };
}
const item = (id: string, extra: Row = {}): Row => ({
  id,
  org_id: ORG,
  name: "Nopales",
  base_unit: "g",
  purchase_label: "kg",
  purchase_factor: 1000,
  kind: "raw",
  yield_bps: null,
  active: true,
  ...extra,
});
const stockRow = (id: string, extra: Row = {}): Row => ({
  item_id: id,
  qty_milli: 500,
  avg_cost_cc: 300,
  last_cost_cc: 320,
  min_qty_milli: 1000,
  par_qty_milli: 3000,
  value_cc: 150,
  negative: false,
  low: true,
  ...extra,
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const cleanFail = (r: unknown, error: string) => {
  expect(r).toEqual({ ok: false, error });
  expect(JSON.stringify(r)).not.toContain("secreto");
};

describe("loadStock", () => {
  it("llama a inventory_stock y une nombre y unidad del insumo", async () => {
    const { db, ctx } = setup({
      tables: { inventory_items: [item(ITEM), item(ITEM_B, { name: "Piña", base_unit: "pza" })] },
      rpc: { inventory_stock: () => ({ data: [stockRow(ITEM_B, { qty_milli: -3000, negative: true, low: true, value_cc: null, avg_cost_cc: null }), stockRow(ITEM)] }) },
    });
    const r = await loadStock(ctx);
    expect(db.rpcCalls).toEqual([{ name: "inventory_stock", args: { p_org: ORG, p_branch: BRANCH } }]);
    expect(r).toEqual({
      ok: true,
      data: [
        { itemId: ITEM, name: "Nopales", baseUnit: "g", qtyMilli: 500, avgCostCc: 300, lastCostCc: 320, minQtyMilli: 1000, parQtyMilli: 3000, valueCc: 150, negative: false, low: true },
        { itemId: ITEM_B, name: "Piña", baseUnit: "pza", qtyMilli: -3000, avgCostCc: null, lastCostCc: 320, minQtyMilli: 1000, parQtyMilli: 3000, valueCc: null, negative: true, low: true },
      ],
    });
  });
  it("sin sucursal: vacío sin llamar a la base", async () => {
    const { db, ctx } = setup({}, null);
    expect(await loadStock(ctx)).toEqual({ ok: true, data: [] });
    expect(db.rpcCalls).toEqual([]);
  });
  it("respuesta inesperada: failed", async () => {
    const { ctx } = setup({ tables: { inventory_items: [item(ITEM)] }, rpc: { inventory_stock: () => ({ data: [{ item_id: ITEM, qty_milli: "x" }] }) } });
    cleanFail(await loadStock(ctx), "failed");
  });
  it("error de la base: llave cerrada", async () => {
    const { ctx } = setup({ rpc: { inventory_stock: () => ({ error: { code: "42501", message: "secreto" } }) } });
    cleanFail(await loadStock(ctx), "forbidden");
  });
});

describe("recordPurchase", () => {
  const base = { supplier: " Central ", reference: "F-12", lines: [{ itemId: ITEM, purchaseQty: "2", totalCostCents: 6400 }], requestId: REQ };
  const make = (extra: MemDbOptions = {}) => {
    const rpc = idempotentRpc(() => ({ data: { purchase_id: u(80) } }));
    return { rpc, ...setup({ tables: { inventory_items: [item(ITEM)] }, rpc: { inventory_record_purchase: rpc }, ...extra }) };
  };

  it("convierte a unidad base con el factor del insumo y manda las líneas explícitas", async () => {
    const { db, ctx } = make();
    expect(await recordPurchase(ctx, base)).toEqual({ ok: true, data: { purchaseId: u(80) } });
    expect(db.rpcCalls).toEqual([
      {
        name: "inventory_record_purchase",
        args: {
          p_org: ORG,
          p_branch: BRANCH,
          p_supplier: "Central",
          p_reference: "F-12",
          p_lines: [{ item_id: ITEM, qty_milli: 2_000_000, cost_cents: 6400 }],
          p_request_id: REQ,
        },
      },
    ]);
  });
  it("proveedor y referencia vacíos van como null", async () => {
    const { db, ctx } = make();
    await recordPurchase(ctx, { ...base, supplier: "  ", reference: undefined });
    expect(db.rpcCalls[0].args).toMatchObject({ p_supplier: null, p_reference: null });
  });
  it("reintento con el mismo requestId no duplica; con datos distintos es conflict", async () => {
    const { ctx, rpc } = make();
    const a = await recordPurchase(ctx, base);
    const b = await recordPurchase(ctx, base);
    expect(b).toEqual(a);
    expect(rpc.calls()).toBe(1);
    expect(await recordPurchase(ctx, { ...base, lines: [{ itemId: ITEM, purchaseQty: "3", totalCostCents: 6400 }] })).toEqual({ ok: false, error: "conflict" });
  });
  it("forma inválida: invalid sin llamar a la RPC", async () => {
    const { db, ctx } = make();
    for (const bad of [
      { ...base, lines: [] },
      { ...base, requestId: "x" },
      { ...base, reference: "x".repeat(61) },
      { ...base, lines: [{ itemId: ITEM, purchaseQty: "0", totalCostCents: 100 }] },
      { ...base, lines: [{ itemId: ITEM, purchaseQty: "1.2345", totalCostCents: 100 }] },
      { ...base, lines: [{ itemId: ITEM, purchaseQty: "1", totalCostCents: 0 }] },
      { ...base, lines: [{ itemId: ITEM, purchaseQty: "1", totalCostCents: 1.5 }] },
      { ...base, lines: [{ itemId: ITEM, purchaseQty: "1", totalCostCents: 1 }, { itemId: ITEM, purchaseQty: "1", totalCostCents: 1 }] },
    ]) {
      expect(await recordPurchase(ctx, bad as never)).toEqual({ ok: false, error: "invalid" });
    }
    expect(db.rpcCalls).toEqual([]);
  });
  it("insumo que no es del negocio: not_found; sin sucursal: invalid", async () => {
    const { ctx } = make({ tables: { inventory_items: [item(ITEM, { org_id: u(2) })] } });
    expect(await recordPurchase(ctx, base)).toEqual({ ok: false, error: "not_found" });
    const noBranch = setup({ tables: { inventory_items: [item(ITEM)] } }, null);
    expect(await recordPurchase(noBranch.ctx, base)).toEqual({ ok: false, error: "invalid" });
  });
  it("cantidad que no cabe en un entero seguro: invalid", async () => {
    const { ctx } = make({ tables: { inventory_items: [item(ITEM, { purchase_factor: 1_000_000 })] } });
    const r = await recordPurchase(ctx, { ...base, lines: [{ itemId: ITEM, purchaseQty: "999999999", totalCostCents: 100 }] });
    expect(r).toEqual({ ok: false, error: "invalid" });
  });
  it("errores de la base como llaves cerradas", async () => {
    for (const [error, key] of [
      [{ code: "42501", message: "secreto" }, "forbidden"],
      [{ code: "P0001", message: "invalid" }, "invalid"],
      [{ code: "P0001", message: "no existe secreto" }, "failed"],
      [{ code: "XX000", message: "secreto" }, "failed"],
    ] as const) {
      const { ctx } = setup({ tables: { inventory_items: [item(ITEM)] }, rpc: { inventory_record_purchase: () => ({ error }) } });
      cleanFail(await recordPurchase(ctx, base), key);
    }
  });
  it("sin purchase_id en la respuesta: failed", async () => {
    const { ctx } = setup({ tables: { inventory_items: [item(ITEM)] }, rpc: { inventory_record_purchase: () => ({ data: {} }) } });
    cleanFail(await recordPurchase(ctx, base), "failed");
  });
});

describe("recordWaste", () => {
  const base = { itemId: ITEM, qty: "250", reason: "se_cayo" as const, note: " se resbaló ", requestId: REQ };
  it("manda milésimas, motivo y nota recortada", async () => {
    const { db, ctx } = setup({ rpc: { inventory_record_waste: () => ({ data: { ok: true } }) } });
    expect(await recordWaste(ctx, base)).toEqual({ ok: true, data: null });
    expect(db.rpcCalls).toEqual([
      {
        name: "inventory_record_waste",
        args: { p_org: ORG, p_branch: BRANCH, p_item: ITEM, p_qty_milli: 250_000, p_reason: "se_cayo", p_note: "se resbaló", p_request_id: REQ },
      },
    ]);
  });
  it("cantidad <= 0, formato o motivo inválido: invalid sin RPC", async () => {
    const { db, ctx } = setup({ rpc: { inventory_record_waste: () => ({ data: {} }) } });
    for (const bad of [{ ...base, qty: "0" }, { ...base, qty: "-1" }, { ...base, qty: "1e3" }, { ...base, qty: 5 }, { ...base, reason: "otro" }, { ...base, note: "x".repeat(201) }]) {
      expect(await recordWaste(ctx, bad as never)).toEqual({ ok: false, error: "invalid" });
    }
    expect(db.rpcCalls).toEqual([]);
  });
  it("misma solicitud con otros datos: conflict", async () => {
    const { ctx } = setup({ rpc: { inventory_record_waste: idempotentRpc(() => ({ data: {} })) } });
    expect((await recordWaste(ctx, base)).ok).toBe(true);
    expect((await recordWaste(ctx, base)).ok).toBe(true);
    expect(await recordWaste(ctx, { ...base, qty: "300" })).toEqual({ ok: false, error: "conflict" });
  });
});

describe("recordCount", () => {
  const base = { lines: [{ itemId: ITEM, countedQty: "1.5" }, { itemId: ITEM_B, countedQty: "0" }], requestId: REQ };
  it("manda milésimas contadas; cero es válido", async () => {
    const { db, ctx } = setup({ rpc: { inventory_record_count: () => ({ data: {} }) } });
    expect(await recordCount(ctx, base)).toEqual({ ok: true, data: null });
    expect(db.rpcCalls).toEqual([
      {
        name: "inventory_record_count",
        args: {
          p_org: ORG,
          p_branch: BRANCH,
          p_lines: [{ item_id: ITEM, counted_qty_milli: 1500 }, { item_id: ITEM_B, counted_qty_milli: 0 }],
          p_request_id: REQ,
        },
      },
    ]);
  });
  it("líneas vacías, repetidas o con cantidades raras: invalid", async () => {
    const { db, ctx } = setup({ rpc: { inventory_record_count: () => ({ data: {} }) } });
    for (const bad of [
      { ...base, lines: [] },
      { ...base, lines: [{ itemId: ITEM, countedQty: "-1" }] },
      { ...base, lines: [{ itemId: ITEM, countedQty: "1" }, { itemId: ITEM, countedQty: "2" }] },
      { ...base, requestId: "x" },
    ]) {
      expect(await recordCount(ctx, bad as never)).toEqual({ ok: false, error: "invalid" });
    }
    expect(db.rpcCalls).toEqual([]);
  });
});

describe("setLevels, setConsume y reverseItem", () => {
  it("setLevels manda mínimo y par en milésimas (null quita el nivel)", async () => {
    const { db, ctx } = setup({ rpc: { inventory_set_levels: () => ({ data: {} }) } });
    expect(await setLevels(ctx, { itemId: ITEM, minQty: "1000", parQty: "3000" })).toEqual({ ok: true, data: null });
    expect(await setLevels(ctx, { itemId: ITEM, minQty: null, parQty: null })).toEqual({ ok: true, data: null });
    expect(db.rpcCalls[0].args).toEqual({ p_org: ORG, p_branch: BRANCH, p_item: ITEM, p_min_milli: 1_000_000, p_par_milli: 3_000_000 });
    expect(db.rpcCalls[1].args).toMatchObject({ p_min_milli: null, p_par_milli: null });
  });
  it("setLevels: par menor que el mínimo es invalid", async () => {
    const { db, ctx } = setup({ rpc: { inventory_set_levels: () => ({ data: {} }) } });
    expect(await setLevels(ctx, { itemId: ITEM, minQty: "10", parQty: "5" })).toEqual({ ok: false, error: "invalid" });
    expect(db.rpcCalls).toEqual([]);
  });
  it("setConsume manda el booleano", async () => {
    const { db, ctx } = setup({ rpc: { inventory_set_consume: () => ({ data: {} }) } });
    expect(await setConsume(ctx, true)).toEqual({ ok: true, data: null });
    expect(db.rpcCalls[0]).toEqual({ name: "inventory_set_consume", args: { p_org: ORG, p_branch: BRANCH, p_enabled: true } });
    expect(await setConsume(ctx, "si" as never)).toEqual({ ok: false, error: "invalid" });
  });
  it("reverseItem: una vez por línea (el segundo intento es conflict de la base)", async () => {
    let n = 0;
    const { db, ctx } = setup({ rpc: { inventory_reverse_item: () => (n++ === 0 ? { data: {} } : { error: { code: "P0001", message: "conflict" } }) } });
    const input = { orderItemId: OI, reason: " no se preparó ", requestId: REQ };
    expect(await reverseItem(ctx, input)).toEqual({ ok: true, data: null });
    expect(db.rpcCalls[0].args).toEqual({ p_org: ORG, p_order_item: OI, p_reason: "no se preparó", p_request_id: REQ });
    expect(await reverseItem(ctx, { ...input, requestId: u(61) })).toEqual({ ok: false, error: "conflict" });
    expect(await reverseItem(ctx, { ...input, reason: "  " })).toEqual({ ok: false, error: "invalid" });
  });
});

describe("loadShoppingList", () => {
  it("par menos existencia de lo que está bajo mínimo, con nombre y unidad", async () => {
    const { ctx } = setup({
      tables: { inventory_items: [item(ITEM), item(ITEM_B, { name: "Aguacate", base_unit: "pza" })] },
      rpc: {
        inventory_stock: () => ({
          data: [stockRow(ITEM), stockRow(ITEM_B, { qty_milli: 9000, low: false })],
        }),
      },
    });
    expect(await loadShoppingList(ctx)).toEqual({ ok: true, data: [{ itemId: ITEM, name: "Nopales", buyMilli: 2500, unitLabel: "g" }] });
  });
});
