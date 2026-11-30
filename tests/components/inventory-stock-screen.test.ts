import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";

// Pantalla "Existencias": lista, niveles, interruptor de descuento, lista de compras y valuación.

const ORG = "11111111-1111-4111-8111-111111111111";
const BRANCH = "22222222-2222-4222-8222-222222222222";

const m = vi.hoisted(() => ({
  access: null as unknown,
  stock: [] as unknown[],
  consume: false,
  stockFails: false,
}));

vi.mock("next-intl/server", async () => {
  const lookup = (root: unknown, key: string) =>
    key.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), root);
  return {
    getTranslations: async (ns: string) => {
      const messages = (await import("@/i18n/messages/es.json")).default;
      return (key: string) => String(lookup(messages, `${ns}.${key}`));
    },
  };
});
vi.mock("@/app/inventario/_lib/access", () => ({ loadInventoryAccess: vi.fn(async () => m.access) }));
vi.mock("@/lib/inventory/service", () => ({
  loadStock: vi.fn(async () => (m.stockFails ? { ok: false, error: "failed" } : { ok: true, data: m.stock })),
}));
vi.mock("@/app/inventario/existencias/_lib/consume", () => ({
  loadConsumeEnabled: vi.fn(async () => ({ ok: true, data: m.consume })),
}));
vi.mock("@/app/inventario/actions", () => ({ setLevelsAction: vi.fn(), setConsumeAction: vi.fn() }));

import StockManager from "@/app/inventario/existencias/_components/StockManager";
import ExistenciasPage from "@/app/inventario/existencias/page";
import { shoppingRowsOf, stockText, validateLevels } from "@/lib/inventory/stock-screen";
import type { StockRow } from "@/lib/inventory/types";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const provide = (node: ReactNode, locale: "es" | "en" = "es") =>
  renderToString(h(NextIntlClientProvider, { locale, messages: locale === "es" ? es : en, children: node }));

const row = (over: Partial<StockRow> = {}): StockRow => ({
  itemId: "33333333-3333-4333-8333-333333333333",
  name: "Nopales",
  baseUnit: "g",
  qtyMilli: 2_500_000,
  avgCostCc: 3200,
  lastCostCc: 3200,
  minQtyMilli: null,
  parQtyMilli: null,
  valueCc: 80_000,
  negative: false,
  low: false,
  ...over,
});

const manager = (rows: StockRow[], canManage: boolean, consumeEnabled = false, locale: "es" | "en" = "es") =>
  provide(h(StockManager, { orgId: ORG, branchId: BRANCH, rows, consumeEnabled, canManage }), locale);

describe("validateLevels", () => {
  it("vacío = sin nivel; acepta 0 y decimales", () => {
    expect(validateLevels("", "")).toEqual({ ok: true, minQty: null, parQty: null });
    expect(validateLevels("0", " 2.5 ")).toEqual({ ok: true, minQty: "0", parQty: "2.5" });
  });
  it("rechaza texto inválido y par menor que el mínimo", () => {
    expect(validateLevels("abc", "")).toMatchObject({ ok: false, minInvalid: true, parInvalid: false });
    expect(validateLevels("5", "3")).toMatchObject({ ok: false, orderInvalid: true });
    expect(validateLevels("5", "5")).toMatchObject({ ok: true });
  });
});

describe("shoppingRowsOf y stockText", () => {
  it("sugiere par - existencia solo bajo el mínimo estricto", () => {
    const rows = [
      row({ itemId: "a", name: "A", qtyMilli: 1000, minQtyMilli: 2000, parQtyMilli: 5000 }),
      row({ itemId: "b", name: "B", qtyMilli: 2000, minQtyMilli: 2000, parQtyMilli: 5000 }),
      row({ itemId: "c", name: "C", qtyMilli: -500, minQtyMilli: 1000, parQtyMilli: 3000, negative: true }),
    ];
    expect(shoppingRowsOf(rows).map((r) => [r.name, r.buyMilli])).toEqual([
      ["A", 4000],
      ["C", 3500],
    ]);
  });
  it("texto para WhatsApp con encabezado traducido y unidad", () => {
    const text = stockText("Shopping list", [{ itemId: "a", name: "Limón", buyMilli: 1500, unitLabel: "pza" }], (u) => (u === "pza" ? "pcs" : u));
    expect(text).toBe("Shopping list\n- Limón: 1.5 pcs");
    expect(stockText("x", [], (u) => u)).toBe("");
  });
});

describe("pantalla de existencias", () => {
  it("lista con cantidad, valor total y sin escritura para quien solo ve", () => {
    const html = manager([row()], false);
    expect(html).toContain("Nopales");
    expect(html).toContain("2500 g");
    expect(html).toContain("$8.00"); // 80 000 cc = $8.00
    expect(html).not.toContain("<form");
    expect(html).not.toContain(es.inventario.stock.consume.enable);
    expect(html).toContain(es.inventario.stock.readOnly);
  });
  it("marca faltante (negativo) y bajo mínimo", () => {
    const html = manager(
      [
        row({ itemId: "a", name: "Aguacate", qtyMilli: -2000, negative: true, valueCc: 0 }),
        row({ itemId: "b", name: "Cilantro", qtyMilli: 100, low: true, minQtyMilli: 500, parQtyMilli: 2000 }),
      ],
      false,
    );
    expect(html).toContain(es.inventario.stock.statusNegative);
    expect(html).toContain(es.inventario.stock.statusLow);
  });
  it("sin costo no inventa valor", () => {
    expect(manager([row({ avgCostCc: null, valueCc: null })], false)).toContain(es.inventario.stock.noCost);
  });
  it("estado vacío", () => {
    expect(manager([], true)).toContain(es.inventario.stock.empty);
  });
  it("quien administra ve botones de niveles y el interruptor con aviso", () => {
    const html = manager([row()], true);
    expect(html).toContain(es.inventario.stock.consume.enable);
    expect(html).toContain(es.inventario.stock.editLevels);
    expect(html).toContain(es.inventario.stock.consume.requirements);
  });
  it("lista de compras copiable cuando hay faltantes y vacía si no", () => {
    const low = manager([row({ qtyMilli: 1000, low: true, minQtyMilli: 2000, parQtyMilli: 5000 })], false);
    expect(low).toContain("Lista de compras\n- Nopales: 4 g");
    expect(low).toContain(es.inventario.stock.shopping.copy);
    expect(manager([row()], false)).toContain(es.inventario.stock.shopping.empty);
  });
  it("en inglés usa los textos en", () => {
    const html = manager([row({ qtyMilli: 1000, low: true, minQtyMilli: 2000, parQtyMilli: 5000 })], true, false, "en");
    expect(html).toContain(en.inventario.stock.consume.enable);
    expect(html).toContain("Shopping list\n- Nopales: 4 g");
  });
  it("interruptor activo muestra desactivar", () => {
    expect(manager([row()], true, true)).toContain(es.inventario.stock.consume.disable);
  });
  it("botones táctiles: usa las clases de 44 px", () => {
    const code = src("src/app/inventario/existencias/_components/StockManager.tsx");
    expect(code).toContain("@/components/ui/classes");
  });
});

describe("page", () => {
  beforeEach(() => {
    m.access = { state: "ok", ctx: { orgId: ORG, branchId: BRANCH }, branchId: BRANCH, canManage: true };
    m.stock = [row()];
    m.consume = false;
    m.stockFails = false;
  });
  const render = async () => provide((await ExistenciasPage({ searchParams: Promise.resolve({}) })) as ReactNode);
  it("pinta la lista", async () => {
    expect(await render()).toContain("Nopales");
  });
  it("sin acceso pinta el aviso", async () => {
    m.access = { state: "noAccess" };
    // AccessNotice es un componente de servidor asíncrono: se resuelve a mano antes de pintarlo.
    const el = (await ExistenciasPage({ searchParams: Promise.resolve({}) })) as { type: (p: unknown) => Promise<ReactNode>; props: unknown };
    const html = renderToString((await el.type(el.props)) as never);
    expect(html).toContain(es.inventario.noAccess);
    expect(html).not.toContain("Nopales");
  });
  it("error de lectura pinta alerta", async () => {
    m.stockFails = true;
    expect(await render()).toContain(es.inventario.errors.failed);
  });
});
