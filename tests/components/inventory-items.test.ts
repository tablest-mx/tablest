import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";

// Pantalla "Insumos y precios": lista, cotización rápida, formulario e historial.

const ORG = "11111111-1111-4111-8111-111111111111";
const BRANCH = "22222222-2222-4222-8222-222222222222";

const m = vi.hoisted(() => ({
  access: null as unknown,
  items: [] as unknown[],
  settings: { targetCostBps: null, riseAlertBps: 1000 },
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
  listItems: vi.fn(async () => ({ ok: true, data: m.items })),
  loadSettings: vi.fn(async () => ({ ok: true, data: m.settings })),
}));
vi.mock("@/app/inventario/actions", () => ({
  saveItemAction: vi.fn(),
  setItemActiveAction: vi.fn(),
  quotePriceAction: vi.fn(),
  priceHistoryAction: vi.fn(),
}));

import ItemsManager from "@/app/inventario/insumos/_components/ItemsManager";
import { QuoteFields, QuoteOutcome } from "@/app/inventario/insumos/_components/QuoteForm";
import { PriceHistoryView } from "@/app/inventario/insumos/_components/PriceHistory";
import InsumosPage from "@/app/inventario/insumos/page";
import {
  formatVariationPct,
  parseYieldPct,
  purchaseCostCents,
  validateItemForm,
  validateQuote,
} from "@/lib/inventory/item-view";
import type { ItemRow, PriceLogRow } from "@/lib/inventory/types";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const provide = (node: ReactNode, locale: "es" | "en" = "es") =>
  renderToString(h(NextIntlClientProvider, { locale, messages: locale === "es" ? es : en, children: node }));

const item = (over: Partial<ItemRow> = {}): ItemRow => ({
  id: "33333333-3333-4333-8333-333333333333",
  name: "Nopales",
  baseUnit: "g",
  purchaseLabel: "kg",
  purchaseFactor: 1000,
  kind: "raw",
  yieldBps: null,
  active: true,
  lastCostCc: null,
  prevCostCc: null,
  changedBps: null,
  quotedAt: null,
  ...over,
});

const manager = (items: ItemRow[], canManage: boolean, locale: "es" | "en" = "es") =>
  provide(h(ItemsManager, { orgId: ORG, branchId: BRANCH, items, riseAlertBps: 1000, canManage }), locale);

describe("cálculos de la pantalla (item-view)", () => {
  it("costo por presentación = costo por unidad base × factor, en centavos ($32.00 el kg)", () => {
    expect(purchaseCostCents(320, 1000)).toBe(3200);
    expect(purchaseCostCents(378, 1000)).toBe(3780);
    expect(purchaseCostCents(5, 24)).toBe(1); // 120 cc = 1.2 ¢ -> 1
    expect(purchaseCostCents(null, 1000)).toBeNull();
    expect(purchaseCostCents(Number.MAX_SAFE_INTEGER, 1_000_000)).toBeNull(); // no cabe: nunca un número falso
  });

  it("la variación se muestra en % entero desde 10 % y con un decimal por debajo", () => {
    expect(formatVariationPct(1813, "es")).toBe("18");
    expect(formatVariationPct(-1534, "es")).toBe("15");
    expect(formatVariationPct(530, "es")).toBe("5.3");
    expect(formatVariationPct(530, "en")).toBe("5.3");
  });

  it("valida la cotización: precio > 0 y cantidad > 0 con hasta 3 decimales", () => {
    expect(validateQuote("32", "1")).toEqual({ ok: true, purchaseCostCents: 3200, purchaseQty: "1" });
    expect(validateQuote("37.80", "1.5")).toEqual({ ok: true, purchaseCostCents: 3780, purchaseQty: "1.5" });
    expect(validateQuote("32", "0")).toEqual({ ok: false, totalInvalid: false, qtyInvalid: true });
    expect(validateQuote("32", "-1")).toMatchObject({ ok: false, qtyInvalid: true });
    expect(validateQuote("32", "1.0005")).toMatchObject({ ok: false, qtyInvalid: true });
    expect(validateQuote("0", "1")).toEqual({ ok: false, totalInvalid: true, qtyInvalid: false });
    expect(validateQuote("", "")).toEqual({ ok: false, totalInvalid: true, qtyInvalid: true });
  });

  it("el rendimiento va en % y se guarda en bps; vacío es sin merma", () => {
    expect(parseYieldPct("")).toEqual({ ok: true, bps: null });
    expect(parseYieldPct("80")).toEqual({ ok: true, bps: 8000 });
    expect(parseYieldPct("92,5")).toEqual({ ok: true, bps: 9250 });
    expect(parseYieldPct("0")).toEqual({ ok: false });
    expect(parseYieldPct("abc")).toEqual({ ok: false });
  });

  it("valida el formulario del insumo", () => {
    const base = { name: "Nopales", purchaseLabel: "kg", purchaseFactor: "1000", yieldPct: "80" };
    expect(validateItemForm(base)).toEqual({ ok: true, name: "Nopales", purchaseLabel: "kg", purchaseFactor: 1000, yieldBps: 8000 });
    expect(validateItemForm({ ...base, name: "  " })).toMatchObject({ ok: false, nameInvalid: true });
    expect(validateItemForm({ ...base, purchaseFactor: "0" })).toMatchObject({ ok: false, factorInvalid: true });
    expect(validateItemForm({ ...base, purchaseFactor: "1.5" })).toMatchObject({ ok: false, factorInvalid: true });
    expect(validateItemForm({ ...base, yieldPct: "x" })).toMatchObject({ ok: false, yieldInvalid: true });
  });
});

describe("lista de insumos", () => {
  it("insumo sin cotización: 'Costo incompleto' y no inventa un costo en cero", () => {
    const html = manager([item()], true);
    expect(html).toContain("Costo incompleto");
    expect(html).not.toContain("$0.00");
  });

  it("muestra el costo por presentación y el alza en alerta: 3200 → 3780 es '↑ 18 %'", () => {
    const html = manager([item({ lastCostCc: 378, prevCostCc: 320, changedBps: 1813, quotedAt: "2026-11-29T15:00:00Z" })], true);
    expect(html).toContain("$37.80");
    expect(html).toContain("↑ 18 %");
    expect(html).toContain('data-alert="true"');
    expect(html).not.toContain("Costo incompleto");
  });

  it("un alza menor al umbral se ve pero no está en alerta; la baja es neutra", () => {
    const small = manager([item({ lastCostCc: 330, prevCostCc: 320, changedBps: 313 })], true);
    expect(small).toContain("↑ 3.1 %");
    expect(small).not.toContain('data-alert="true"');
    const down = manager([item({ lastCostCc: 272, prevCostCc: 320, changedBps: -1500 })], true);
    expect(down).toContain("↓ 15 %");
    expect(down).not.toContain('data-alert="true"');
  });

  it("alza exactamente igual al umbral sí avisa (inclusivo)", () => {
    const html = manager([item({ lastCostCc: 352, prevCostCc: 320, changedBps: 1000 })], true);
    expect(html).toContain('data-alert="true"');
  });

  it("estado vacío con instrucciones", () => {
    expect(manager([], true)).toContain(es.inventario.items.empty);
  });

  it("insumo inactivo lleva su etiqueta", () => {
    expect(manager([item({ active: false })], true)).toContain("Inactivo");
  });

  it("con inventory.manage hay botones de escribir de 44 px", () => {
    const html = manager([item({ lastCostCc: 320 })], true);
    expect(html).toContain(">Cotizar<");
    expect(html).toContain("Agregar insumo");
    expect(html).toContain(">Editar<");
    expect(html).toContain(">Desactivar<");
    expect(html).toContain(">Historial<");
    expect(html).toMatch(/<button[^>]*min-h-11/);
  });

  it("sin inventory.manage no hay ningún botón de escribir, pero sí el historial", () => {
    const html = manager([item({ lastCostCc: 320 })], false);
    for (const word of [">Cotizar<", "Agregar insumo", ">Editar<", ">Desactivar<", ">Activar<", "Guardar"]) {
      expect(html).not.toContain(word);
    }
    expect(html).toContain(">Historial<");
    expect(html).not.toContain("<form");
  });

  it("también en inglés", () => {
    const html = manager(
      [item(), item({ id: "44444444-4444-4444-8444-444444444444", name: "Salt", lastCostCc: 8, prevCostCc: 5, changedBps: 6000 })],
      true,
      "en",
    );
    expect(html).toContain("Incomplete cost");
    expect(html).toContain("↑ 60 %");
    expect(html).toContain(">Quote<");
  });
});

describe("cotización rápida", () => {
  const fields = (over: Record<string, unknown> = {}) =>
    provide(
      h(QuoteFields, {
        idPrefix: "q",
        label: "kg",
        total: "32",
        qty: "1",
        totalInvalid: false,
        qtyInvalid: false,
        onTotal: () => {},
        onQty: () => {},
        ...over,
      }),
    );

  it("cantidad ≤ 0: el campo queda aria-invalid con su mensaje enlazado", () => {
    const html = fields({ qty: "0", qtyInvalid: true });
    expect(html).toMatch(/<input[^>]*id="q-qty"[^>]*aria-invalid="true"/);
    expect(html).toContain('aria-describedby="q-qty-error"');
    expect(html).toContain('id="q-qty-error"');
    expect(html).toContain(es.inventario.items.invalidQty);
  });

  it("campos válidos no marcan error", () => {
    const html = fields();
    expect(html).not.toContain('aria-invalid="true"');
    expect(html).not.toContain('role="alert"');
  });

  it("el resultado se anuncia en una región aria-live: 3200 → 3780 muestra '↑ 18 %' y el costo nuevo", () => {
    const html = provide(
      h(QuoteOutcome, { result: { costCc: 378, prevCostCc: 320, changedBps: 1813 }, item: item(), riseAlertBps: 1000 }),
    );
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("↑ 18 %");
    expect(html).toContain("$37.80");
    expect(html).toContain("$32.00");
  });

  it("la región aria-live existe aunque aún no haya resultado", () => {
    const html = provide(h(QuoteOutcome, { result: null, item: item(), riseAlertBps: 1000 }));
    expect(html).toContain('aria-live="polite"');
  });
});

describe("historial de precios", () => {
  const rows: PriceLogRow[] = [
    { id: "a", costCc: 378, prevCostCc: 320, changedBps: 1813, source: "quote", note: "Mercado de abasto", createdAt: "2026-11-29T15:00:00Z", createdByName: "Luis" },
    { id: "b", costCc: 320, prevCostCc: null, changedBps: null, source: "purchase", note: null, createdAt: "2026-11-20T15:00:00Z", createdByName: null },
  ];
  const view = (state: unknown) => provide(h(PriceHistoryView, { state: state as never, item: item(), riseAlertBps: 1000 }));

  it("lista cada cotización con costo por presentación, variación, origen y nota", () => {
    const html = view({ status: "ready", rows });
    expect(html).toContain("$37.80");
    expect(html).toContain("$32.00");
    expect(html).toContain("↑ 18 %");
    expect(html).toContain("Cotización");
    expect(html).toContain("Compra");
    expect(html).toContain("Mercado de abasto");
    expect(html).toContain("Luis");
  });

  it("estados cargando, vacío y error", () => {
    expect(view({ status: "loading" })).toContain(es.inventario.items.historyLoading);
    expect(view({ status: "ready", rows: [] })).toContain(es.inventario.items.historyEmpty);
    const err = view({ status: "error", error: "forbidden" });
    expect(err).toContain('role="alert"');
    expect(err).toContain(es.inventario.errors.forbidden);
  });
});

describe("página", () => {
  const ok = { state: "ok", ctx: { db: {}, orgId: ORG, branchId: BRANCH }, branchId: BRANCH, canManage: true };

  // AccessNotice es un componente de servidor asíncrono: se resuelve a mano antes de pintarlo.
  const renderNotice = async () => {
    const el = (await InsumosPage({ searchParams: Promise.resolve({}) })) as { type: (p: unknown) => Promise<ReactNode>; props: unknown };
    return renderToString((await el.type(el.props)) as never);
  };

  beforeEach(() => {
    m.access = ok;
    m.items = [item({ lastCostCc: 320 })];
    m.settings = { targetCostBps: null, riseAlertBps: 1000 };
  });

  it("sin acceso pinta el aviso en lugar de la pantalla", async () => {
    m.access = { state: "noAccess" };
    const html = await renderNotice();
    expect(html).toContain(es.inventario.noAccess);
    expect(html).not.toContain("Nopales");
  });

  it("sin sucursal elegible explica por qué (sin cotizaciones)", async () => {
    m.access = { state: "noBranch", ctx: { db: {}, orgId: ORG, branchId: null }, canManage: true };
    const html = await renderNotice();
    expect(html).toContain(es.inventario.noBranch);
  });

  it("con acceso muestra los insumos", async () => {
    const el = await InsumosPage({ searchParams: Promise.resolve({}) });
    const html = provide(el as ReactNode);
    expect(html).toContain("Nopales");
    expect(html).toContain("$32.00");
  });

  it("canManage de la sesión llega a la pantalla", async () => {
    m.access = { ...ok, canManage: false };
    const html = provide((await InsumosPage({ searchParams: Promise.resolve({}) })) as ReactNode);
    expect(html).not.toContain(">Cotizar<");
  });

  it("usa loadInventoryAccess y AccessNotice (contrato de la tarea 5B)", () => {
    const code = src("src/app/inventario/insumos/page.tsx");
    expect(code).toContain("loadInventoryAccess(await searchParams)");
    expect(code).toContain("AccessNotice");
  });
});

describe("textos", () => {
  it("es y en tienen las mismas llaves en inventario.items", () => {
    const flat = (o: Record<string, unknown>, p = ""): string[] =>
      Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? flat(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`]));
    expect(flat(es.inventario.items).sort()).toEqual(flat(en.inventario.items).sort());
    expect(flat(es.inventario.items).length).toBeGreaterThan(30);
  });
});
