import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvCtx, InvResult } from "@/lib/inventory/types";

const h = vi.hoisted(() => ({
  require: vi.fn(),
  revalidate: vi.fn(),
  service: {
    listItems: vi.fn(),
    saveItem: vi.fn(),
    setItemActive: vi.fn(),
    quotePrice: vi.fn(),
    priceHistory: vi.fn(),
    loadSettings: vi.fn(),
    loadRecipes: vi.fn(),
    saveRecipe: vi.fn(),
    loadCostingData: vi.fn(),
    saveTargets: vi.fn(),
  },
}));
vi.mock("@/lib/inventory/context", () => ({ requireInventoryCtx: h.require }));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidate }));
vi.mock("@/lib/inventory/service", () => h.service);

import {
  listItemsAction,
  loadCostingDataAction,
  loadRecipesAction,
  loadSettingsAction,
  priceHistoryAction,
  quotePriceAction,
  saveItemAction,
  saveRecipeAction,
  saveTargetsAction,
  setItemActiveAction,
} from "@/app/inventario/actions";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ORG = u(1);
const BRANCH = u(10);
const ITEM = u(20);
const REQ = u(60);
const ctx: InvCtx = { db: {} as never, orgId: ORG, branchId: BRANCH };
const okRes = <T,>(data: T): InvResult<T> => ({ ok: true, data });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.require.mockResolvedValue({ ok: true, data: ctx });
  for (const fn of Object.values(h.service)) fn.mockResolvedValue(okRes(null));
});
afterEach(() => {
  vi.restoreAllMocks();
  h.require.mockReset();
  h.revalidate.mockReset();
  for (const fn of Object.values(h.service)) fn.mockReset();
});

describe("acciones de inventario: la forma se valida antes del contexto", () => {
  it("una cotización mal formada no llega ni al contexto ni al servicio", async () => {
    const good = { itemId: ITEM, purchaseCostCents: 3200, purchaseQty: "1", source: "quote", requestId: REQ };
    for (const input of [null, "x", 5, [], {}, { ...good, itemId: "x" }, { ...good, requestId: 5 }, { ...good, purchaseQty: 1 }, { ...good, purchaseCostCents: "3200" }, { ...good, source: "buy" }]) {
      expect(await quotePriceAction(input)).toEqual({ ok: false, error: "invalid" });
    }
    expect(h.require).not.toHaveBeenCalled();
    expect(h.service.quotePrice).not.toHaveBeenCalled();
  });

  it("ids y booleanos mal formados son invalid sin tocar el contexto", async () => {
    expect(await setItemActiveAction("x", true)).toEqual({ ok: false, error: "invalid" });
    expect(await setItemActiveAction(ITEM, "si")).toEqual({ ok: false, error: "invalid" });
    expect(await priceHistoryAction("x")).toEqual({ ok: false, error: "invalid" });
    expect(await saveItemAction(null)).toEqual({ ok: false, error: "invalid" });
    expect(await saveRecipeAction("x")).toEqual({ ok: false, error: "invalid" });
    expect(await saveRecipeAction({ scope: "otro" })).toEqual({ ok: false, error: "invalid" });
    expect(await saveTargetsAction({ generalBps: 0, riseAlertBps: 1000, byProduct: {} })).toEqual({ ok: false, error: "invalid" });
    expect(h.require).not.toHaveBeenCalled();
  });

  it("negocio o sucursal que no son texto: invalid", async () => {
    expect(await listItemsAction(5)).toEqual({ ok: false, error: "invalid" });
    expect(await listItemsAction(ORG, {})).toEqual({ ok: false, error: "invalid" });
    expect(h.require).not.toHaveBeenCalled();
  });
});

describe("acciones de inventario: contexto y servicio", () => {
  it("escribir pide el contexto de escritura, llama al servicio con el contexto y revalida /inventario", async () => {
    h.service.quotePrice.mockResolvedValue(okRes({ costCc: 320, prevCostCc: null, changedBps: null }));
    const input = { itemId: ITEM.toUpperCase(), purchaseCostCents: 3200, purchaseQty: "1", source: "quote", note: "mercado", requestId: REQ, extra: "se ignora" };
    const r = await quotePriceAction(input, ORG, BRANCH);
    expect(r).toEqual({ ok: true, data: { costCc: 320, prevCostCc: null, changedBps: null } });
    expect(h.require).toHaveBeenCalledWith({ orgId: ORG, branchId: BRANCH, write: true });
    expect(h.service.quotePrice).toHaveBeenCalledWith(ctx, {
      itemId: ITEM,
      purchaseCostCents: 3200,
      purchaseQty: "1",
      source: "quote",
      note: "mercado",
      requestId: REQ,
    });
    expect(h.revalidate).toHaveBeenCalledWith("/inventario", "layout");
  });

  it("leer pide el contexto de lectura y no revalida", async () => {
    h.service.listItems.mockResolvedValue(okRes([]));
    expect(await listItemsAction(ORG, BRANCH)).toEqual({ ok: true, data: [] });
    expect(h.require).toHaveBeenCalledWith({ orgId: ORG, branchId: BRANCH, write: false });
    for (const act of [loadRecipesAction, loadCostingDataAction, loadSettingsAction]) await act();
    expect(h.require).toHaveBeenLastCalledWith({ orgId: null, branchId: null, write: false });
    expect((await priceHistoryAction(ITEM, ORG)).ok).toBe(true);
    expect(h.service.priceHistory).toHaveBeenCalledWith(ctx, ITEM);
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it("si el contexto falla, esa es la respuesta y el servicio no se llama", async () => {
    h.require.mockResolvedValue({ ok: false, error: "forbidden" });
    expect(await saveItemAction({ name: "x", baseUnit: "g", purchaseLabel: "kg", purchaseFactor: 1000 })).toEqual({ ok: false, error: "forbidden" });
    expect(h.service.saveItem).not.toHaveBeenCalled();
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it("un error del servicio no revalida", async () => {
    h.service.setItemActive.mockResolvedValue({ ok: false, error: "not_found" });
    expect(await setItemActiveAction(ITEM, true)).toEqual({ ok: false, error: "not_found" });
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it("si algo lanza, failed sin filtrar el mensaje", async () => {
    h.service.setItemActive.mockRejectedValue(new Error("secreto interno"));
    const r = await setItemActiveAction(ITEM, false);
    expect(r).toEqual({ ok: false, error: "failed" });
    expect(JSON.stringify(r)).not.toContain("secreto");
  });

  it("guardar insumo, receta y metas llegan al servicio con la forma limpia", async () => {
    await saveItemAction({ id: ITEM, name: "Nopales", baseUnit: "g", purchaseLabel: "kg", purchaseFactor: 1000, kind: "raw", yieldBps: 8000, org_id: u(2) }, ORG);
    expect(h.service.saveItem).toHaveBeenCalledWith(ctx, {
      id: ITEM,
      name: "Nopales",
      baseUnit: "g",
      purchaseLabel: "kg",
      purchaseFactor: 1000,
      kind: "raw",
      yieldBps: 8000,
    });
    await saveRecipeAction({ scope: "option", modifierId: u(40), lines: [{ itemId: ITEM, qtyMilli: 90000 }] });
    expect(h.service.saveRecipe).toHaveBeenCalledWith(ctx, {
      scope: "option",
      modifierId: u(40),
      lines: [{ itemId: ITEM, qtyMilli: 90000 }],
    });
    await saveTargetsAction({ generalBps: 3500, riseAlertBps: 1000, byProduct: { [u(30)]: null } });
    expect(h.service.saveTargets).toHaveBeenCalledWith(ctx, { generalBps: 3500, riseAlertBps: 1000, byProduct: { [u(30)]: null } });
    expect(h.revalidate).toHaveBeenCalledTimes(3);
  });
});
