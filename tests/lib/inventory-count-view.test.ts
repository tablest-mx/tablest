import { describe, expect, it } from "vitest";
import {
  buildCountLines,
  defaultShortList,
  formatDiff,
  parseCountQty,
  validateReverse,
  validateWaste,
  WEEKLY_LIST_SIZE,
} from "@/lib/inventory/count-view";
import type { StockRow } from "@/lib/inventory/types";

const row = (id: string, over: Partial<StockRow> = {}): StockRow => ({
  itemId: id,
  name: id,
  baseUnit: "g",
  qtyMilli: 10_000,
  avgCostCc: 100,
  lastCostCc: 100,
  minQtyMilli: null,
  parQtyMilli: null,
  valueCc: 1000,
  negative: false,
  low: false,
  ...over,
});

describe("conteo: cantidad contada", () => {
  it("vacío es 'sin contar'; 0 vale; decimales hasta 3; lo demás es inválido", () => {
    expect(parseCountQty("")).toEqual({ state: "blank" });
    expect(parseCountQty("  ")).toEqual({ state: "blank" });
    expect(parseCountQty("0")).toEqual({ state: "ok", milli: 0 });
    expect(parseCountQty("1.5")).toEqual({ state: "ok", milli: 1500 });
    expect(parseCountQty("2,5")).toEqual({ state: "ok", milli: 2500 });
    expect(parseCountQty("-1")).toEqual({ state: "invalid" });
    expect(parseCountQty("abc")).toEqual({ state: "invalid" });
    expect(parseCountQty("1.0005")).toEqual({ state: "invalid" });
  });
});

describe("conteo: diferencia contra la existencia calculada", () => {
  it("arma renglones solo con lo contado y calcula contado − calculado", () => {
    const rows = [row("a", { qtyMilli: 10_000 }), row("b", { qtyMilli: 500 }), row("c"), row("d", { qtyMilli: -2000 })];
    const r = buildCountLines(rows, { a: "8", b: "0", c: "", d: "1" });
    expect(r.invalid).toEqual([]);
    expect(r.lines.map((l) => [l.itemId, l.countedQty, l.diffMilli])).toEqual([
      ["a", "8", -2000],
      ["b", "0", -500],
      ["d", "1", 3000],
    ]);
  });
  it("reporta los inválidos y no los incluye", () => {
    const r = buildCountLines([row("a"), row("b")], { a: "x", b: "2" });
    expect(r.invalid).toEqual(["a"]);
    expect(r.lines.map((l) => l.itemId)).toEqual(["b"]);
  });
  it("ignora capturas de insumos que ya no están en la lista", () => {
    expect(buildCountLines([row("a")], { zzz: "3" }).lines).toEqual([]);
  });
  it("formatea la diferencia con signo", () => {
    expect(formatDiff(-2000)).toBe("-2");
    expect(formatDiff(1500)).toBe("+1.5");
    expect(formatDiff(0)).toBe("0");
  });
});

describe("conteo semanal: lista corta", () => {
  it("sugiere ~15 insumos, los de más valor primero y los sin costo fuera", () => {
    const rows = Array.from({ length: 20 }, (_, i) => row(`i${i}`, { valueCc: i === 3 ? null : i * 10 }));
    const list = defaultShortList(rows);
    expect(WEEKLY_LIST_SIZE).toBe(15);
    expect(list).toHaveLength(WEEKLY_LIST_SIZE);
    expect(list[0]).toBe("i19");
    expect(list).not.toContain("i3");
  });
  it("con menos de 15 insumos los trae todos", () => {
    expect(defaultShortList([row("a"), row("b")])).toHaveLength(2);
  });
});

describe("merma y reverso: validación", () => {
  it("la merma pide cantidad > 0 y motivo; la nota es opcional y máx. 200", () => {
    expect(validateWaste("250", "se_quemo", "")).toEqual({ ok: true, qty: "250", reason: "se_quemo", note: null });
    expect(validateWaste("0", "se_quemo", "")).toMatchObject({ ok: false, qtyInvalid: true });
    expect(validateWaste("5", "", "")).toMatchObject({ ok: false, reasonInvalid: true });
    expect(validateWaste("5", "otro", "")).toMatchObject({ ok: false, reasonInvalid: true });
    expect(validateWaste("5", "caduco", "x".repeat(201))).toMatchObject({ ok: false, noteInvalid: true });
    expect(validateWaste("5", "caduco", " se echó a perder ")).toMatchObject({ ok: true, note: "se echó a perder" });
  });
  it("el reverso pide una línea (uuid) y un motivo de 1 a 200", () => {
    const id = "33333333-3333-4333-8333-333333333333";
    expect(validateReverse(id, " no se preparó ")).toEqual({ ok: true, orderItemId: id, reason: "no se preparó" });
    expect(validateReverse("abc", "x")).toMatchObject({ ok: false, lineInvalid: true });
    expect(validateReverse(id, "")).toMatchObject({ ok: false, reasonInvalid: true });
    expect(validateReverse(id, "x".repeat(201))).toMatchObject({ ok: false, reasonInvalid: true });
  });
});
