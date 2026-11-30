import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvCtx, InvResult } from "@/lib/inventory/types";

const h = vi.hoisted(() => ({
  require: vi.fn(),
  revalidate: vi.fn(),
  service: {
    loadStock: vi.fn(),
    loadShoppingList: vi.fn(),
    recordPurchase: vi.fn(),
    recordWaste: vi.fn(),
    recordCount: vi.fn(),
    setLevels: vi.fn(),
    setConsume: vi.fn(),
    reverseItem: vi.fn(),
  },
}));
vi.mock("@/lib/inventory/context", () => ({ requireInventoryCtx: h.require }));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidate }));
vi.mock("@/lib/inventory/service", () => h.service);

import {
  loadShoppingListAction,
  loadStockAction,
  recordCountAction,
  recordPurchaseAction,
  recordWasteAction,
  reverseItemAction,
  setConsumeAction,
  setLevelsAction,
} from "@/app/inventario/actions";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ORG = u(1);
const BRANCH = u(10);
const ITEM = u(20);
const REQ = u(60);
const OI = u(70);
const ctx: InvCtx = { db: {} as never, orgId: ORG, branchId: BRANCH };
const okRes = <T,>(data: T): InvResult<T> => ({ ok: true, data });
const INVALID = { ok: false, error: "invalid" };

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

describe("acciones de existencias: la forma se valida antes del contexto", () => {
  it("entradas mal formadas no llegan ni al contexto ni al servicio", async () => {
    const line = { itemId: ITEM, purchaseQty: "1", totalCostCents: 100 };
    expect(await recordPurchaseAction(null)).toEqual(INVALID);
    expect(await recordPurchaseAction({ lines: [line], requestId: "x" })).toEqual(INVALID);
    expect(await recordPurchaseAction({ lines: [], requestId: REQ })).toEqual(INVALID);
    expect(await recordPurchaseAction({ lines: [{ ...line, purchaseQty: "-1" }], requestId: REQ })).toEqual(INVALID);
    expect(await recordWasteAction({ itemId: ITEM, qty: "0", reason: "caduco", requestId: REQ })).toEqual(INVALID);
    expect(await recordWasteAction({ itemId: ITEM, qty: "5", reason: "robo", requestId: REQ })).toEqual(INVALID);
    expect(await recordCountAction({ lines: [{ itemId: ITEM, countedQty: "-2" }], requestId: REQ })).toEqual(INVALID);
    expect(await setLevelsAction({ itemId: "x", minQty: null, parQty: null })).toEqual(INVALID);
    expect(await setConsumeAction("si")).toEqual(INVALID);
    expect(await reverseItemAction({ orderItemId: OI, reason: "", requestId: REQ })).toEqual(INVALID);
    expect(h.require).not.toHaveBeenCalled();
    for (const fn of Object.values(h.service)) expect(fn).not.toHaveBeenCalled();
  });

  it("negocio o sucursal que no son texto: invalid", async () => {
    expect(await loadStockAction(5)).toEqual(INVALID);
    expect(await loadShoppingListAction(ORG, {})).toEqual(INVALID);
    expect(h.require).not.toHaveBeenCalled();
  });
});

describe("acciones de existencias: contexto, servicio y revalidación", () => {
  it("escribir pide contexto de escritura, llama al servicio con la forma limpia y revalida", async () => {
    h.service.recordPurchase.mockResolvedValue(okRes({ purchaseId: u(80) }));
    const input = { supplier: " Central ", lines: [{ itemId: ITEM.toUpperCase(), purchaseQty: "2", totalCostCents: 6400, extra: 1 }], requestId: REQ, org_id: u(2) };
    expect(await recordPurchaseAction(input, ORG, BRANCH)).toEqual({ ok: true, data: { purchaseId: u(80) } });
    expect(h.require).toHaveBeenCalledWith({ orgId: ORG, branchId: BRANCH, write: true });
    expect(h.service.recordPurchase).toHaveBeenCalledWith(ctx, {
      supplier: "Central",
      reference: null,
      lines: [{ itemId: ITEM, purchaseQty: "2", totalCostCents: 6400 }],
      requestId: REQ,
    });
    expect(h.revalidate).toHaveBeenCalledWith("/inventario", "layout");
  });

  it("cada escritura revalida; cada lectura no", async () => {
    await recordWasteAction({ itemId: ITEM, qty: "250", reason: "se_cayo", requestId: REQ });
    await recordCountAction({ lines: [{ itemId: ITEM, countedQty: "0" }], requestId: REQ });
    await setLevelsAction({ itemId: ITEM, minQty: "100", parQty: null });
    await setConsumeAction(true);
    await reverseItemAction({ orderItemId: OI, reason: "no se preparó", requestId: REQ });
    expect(h.revalidate).toHaveBeenCalledTimes(5);
    expect(h.service.setConsume).toHaveBeenCalledWith(ctx, true);
    expect(h.service.setLevels).toHaveBeenCalledWith(ctx, { itemId: ITEM, minQty: "100", parQty: null });
    h.revalidate.mockClear();
    await loadStockAction();
    await loadShoppingListAction(ORG);
    expect(h.require).toHaveBeenLastCalledWith({ orgId: ORG, branchId: null, write: false });
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it("si el contexto falla, esa es la respuesta; un error del servicio no revalida; si algo lanza, failed", async () => {
    h.require.mockResolvedValueOnce({ ok: false, error: "forbidden" });
    expect(await setConsumeAction(false)).toEqual({ ok: false, error: "forbidden" });
    expect(h.service.setConsume).not.toHaveBeenCalled();
    h.service.setConsume.mockResolvedValue({ ok: false, error: "not_found" });
    expect(await setConsumeAction(false)).toEqual({ ok: false, error: "not_found" });
    expect(h.revalidate).not.toHaveBeenCalled();
    h.service.reverseItem.mockRejectedValue(new Error("secreto interno"));
    const r = await reverseItemAction({ orderItemId: OI, reason: "x", requestId: REQ });
    expect(r).toEqual({ ok: false, error: "failed" });
    expect(JSON.stringify(r)).not.toContain("secreto");
  });
});
