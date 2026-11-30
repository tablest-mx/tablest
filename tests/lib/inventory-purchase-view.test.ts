import { describe, expect, it } from "vitest";
import { lineOutcome, purchaseTotalCents, validatePurchaseForm, type PurchaseDraftLine } from "@/lib/inventory/purchase-view";
import type { ItemRow } from "@/lib/inventory/types";

const item = (over: Partial<ItemRow> = {}): ItemRow => ({
  id: "a0000000-0000-4000-8000-000000000001",
  name: "Nopales",
  baseUnit: "g",
  purchaseLabel: "kg",
  purchaseFactor: 1000,
  kind: "raw",
  yieldBps: null,
  active: true,
  lastCostCc: 320,
  prevCostCc: null,
  changedBps: null,
  quotedAt: null,
  ...over,
});
const line = (over: Partial<PurchaseDraftLine> = {}): PurchaseDraftLine => ({ key: "k1", itemId: item().id, qty: "2", total: "64", ...over });

describe("purchaseTotalCents", () => {
  it("suma solo los renglones con total válido", () => {
    expect(
      purchaseTotalCents([line({ total: "64" }), line({ key: "k2", total: "10.50" }), line({ key: "k3", total: "x" }), line({ key: "k4", total: "" })]),
    ).toBe(7450);
  });
  it("sin renglones: 0", () => expect(purchaseTotalCents([])).toBe(0));
});

describe("lineOutcome", () => {
  it("costo por unidad base y variación contra el último costo (alza)", () => {
    expect(lineOutcome(item({ lastCostCc: 290 }), "2", 6400)).toEqual({ costCc: 320, prevCostCc: 290, bps: 1034 });
  });
  it("baja", () => {
    expect(lineOutcome(item({ lastCostCc: 400 }), "2", 6400)).toEqual({ costCc: 320, prevCostCc: 400, bps: -2000 });
  });
  it("sin costo previo: bps null", () => {
    expect(lineOutcome(item({ lastCostCc: null }), "2", 6400)).toEqual({ costCc: 320, prevCostCc: null, bps: null });
  });
  it("cantidad inválida: null", () => {
    expect(lineOutcome(item(), "0", 6400)).toBeNull();
  });
});

describe("validatePurchaseForm", () => {
  const items = [item()];
  it("arma la entrada del servicio", () => {
    const r = validatePurchaseForm({ lines: [line()], supplier: " Central ", reference: " F-1 ", items });
    expect(r).toEqual({
      ok: true,
      supplier: "Central",
      reference: "F-1",
      lines: [{ itemId: item().id, purchaseQty: "2", totalCostCents: 6400 }],
    });
  });
  it("proveedor y referencia vacíos van null", () => {
    const r = validatePurchaseForm({ lines: [line()], supplier: "", reference: "  ", items });
    expect(r).toMatchObject({ ok: true, supplier: null, reference: null });
  });
  it("marca insumo faltante, cantidad y total inválidos por renglón", () => {
    const r = validatePurchaseForm({ lines: [line({ itemId: "", qty: "0", total: "0" })], supplier: "", reference: "", items });
    expect(r).toEqual({
      ok: false,
      noLines: false,
      supplierInvalid: false,
      referenceInvalid: false,
      lines: { k1: { itemInvalid: true, qtyInvalid: true, totalInvalid: true } },
    });
  });
  it("rechaza insumo repetido, referencia de más de 60 y proveedor de más de 80", () => {
    const r = validatePurchaseForm({
      lines: [line(), line({ key: "k2" })],
      supplier: "x".repeat(81),
      reference: "y".repeat(61),
      items,
    });
    expect(r).toMatchObject({ ok: false, supplierInvalid: true, referenceInvalid: true });
    expect(r.ok === false && r.lines.k2).toMatchObject({ itemInvalid: true });
  });
  it("sin renglones", () => {
    expect(validatePurchaseForm({ lines: [], supplier: "", reference: "", items })).toMatchObject({ ok: false, noLines: true });
  });
});
