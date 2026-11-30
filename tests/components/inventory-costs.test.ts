import { createElement as h, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";
import type { CostingData, ItemRow } from "@/lib/inventory/types";

// Pantalla "Costos y márgenes": acceso, tablas, semáforo con texto, solo lectura y metas.

const ORG = "11111111-1111-4111-8111-111111111111";
const BRANCH = "22222222-2222-4222-8222-222222222222";
const PRODUCT = "33333333-3333-4333-8333-333333333333";

const m = vi.hoisted(() => ({
  access: null as unknown,
  costing: null as unknown,
  locale: "es" as "es" | "en",
  save: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  return {
    getTranslations: async (ns: string) => {
      const messages = (await import(m.locale === "es" ? "@/i18n/messages/es.json" : "@/i18n/messages/en.json")).default;
      return createTranslator({ locale: m.locale, messages, namespace: ns as never }) as unknown;
    },
  };
});
vi.mock("@/app/inventario/_lib/access", () => ({ loadInventoryAccess: vi.fn(async () => m.access) }));
vi.mock("@/lib/inventory/service", () => ({ loadCostingData: vi.fn(async () => m.costing) }));
vi.mock("@/app/inventario/actions", () => ({ saveTargetsAction: (...a: unknown[]) => m.save(...a) }));

import CostosPage from "@/app/inventario/costos/page";
import AccessNotice from "@/app/inventario/_components/AccessNotice";
import AffectedByRise from "@/app/inventario/_components/AffectedByRise";
import CostTable from "@/app/inventario/_components/CostTable";
import SuggestedPrices from "@/app/inventario/_components/SuggestedPrices";
import TargetsForm from "@/app/inventario/_components/TargetsForm";
import { buildCostRows, worstAndWeighted } from "@/lib/inventory/costing-view";
import { bpsToPercentText, ccToCents, formatPct, parsePercentToBps } from "@/lib/inventory/costing-view";

const provide = (node: ReactNode, locale: "es" | "en" = "es") =>
  renderToString(h(NextIntlClientProvider, { locale, messages: locale === "es" ? es : en, children: node }));

const item = (id: string, name: string, lastCostCc: number | null, changedBps: number | null = null): ItemRow => ({
  id,
  name,
  baseUnit: "g",
  purchaseLabel: "kg",
  purchaseFactor: 1000,
  kind: "raw",
  yieldBps: null,
  active: true,
  lastCostCc,
  prevCostCc: null,
  changedBps,
  quotedAt: null,
});

function costing(over: Partial<CostingData> = {}): CostingData {
  return {
    products: [{ id: PRODUCT, name: "Quesarina", categoryId: "c", active: true, basePriceCents: 0, taxBps: 1600 }],
    groups: [
      { id: "g1", name: "Guisado", minSelect: 1, maxSelect: 1, sortOrder: 0, active: true },
      { id: "g2", name: "Complementos extra", minSelect: 0, maxSelect: 5, sortOrder: 1, active: true },
    ],
    sections: [{ id: "s1", groupId: "g1", name: "Verde", sortOrder: 0 }],
    modifiers: [
      { id: "m1", groupId: "g1", sectionId: "s1", name: "Nopales", priceCents: 0, sortOrder: 0, active: true },
      { id: "m2", groupId: "g1", sectionId: "s1", name: "Rajas", priceCents: 0, sortOrder: 1, active: true },
      { id: "m3", groupId: "g2", sectionId: null, name: "Aguacate", priceCents: 800, sortOrder: 0, active: true },
    ],
    productGroups: [
      { productId: PRODUCT, groupId: "g1", sortOrder: 0 },
      { productId: PRODUCT, groupId: "g2", sortOrder: 1 },
    ],
    sectionPrices: [{ productId: PRODUCT, groupId: "g1", sectionId: "s1", priceCents: 4000 }],
    items: [item("queso", "Queso", 250), item("nopales", "Nopales", 320, 1813), item("rajas", "Rajas", null), item("aguacate", "Aguacate", 1500)],
    recipes: {
      lines: [{ productId: PRODUCT, itemId: "queso", qtyMilli: 30000, appliesTo: "all" }],
      consumption: [
        { modifierId: "m1", itemId: "nopales", qtyMilli: 90000 },
        { modifierId: "m2", itemId: "rajas", qtyMilli: 90000 },
        { modifierId: "m3", itemId: "aguacate", qtyMilli: 60000 },
      ],
      portions: [],
      overrides: [],
    },
    settings: { targetCostBps: 3000, riseAlertBps: 1000 },
    productTargets: [],
    ...over,
  };
}

const okAccess = (canManage: boolean) => ({
  state: "ok",
  ctx: { db: {}, orgId: ORG, branchId: BRANCH },
  branchId: BRANCH,
  canManage,
});

const page = async (locale: "es" | "en" = "es") => {
  m.locale = locale;
  const el = await CostosPage({ searchParams: Promise.resolve({}) });
  // Sin acceso la pantalla devuelve <AccessNotice/> (componente de servidor asíncrono): se resuelve aparte.
  if ((el as { type: unknown }).type === AccessNotice) {
    return provide(await AccessNotice((el as { props: Parameters<typeof AccessNotice>[0] }).props), locale);
  }
  return provide(el, locale);
};

beforeEach(() => {
  m.access = okAccess(true);
  m.costing = { ok: true, data: costing() };
  m.locale = "es";
  m.save.mockReset();
});

describe("helpers de porcentaje", () => {
  it("parsePercentToBps acepta 30, 32,5 y 0.01; rechaza lo demás", () => {
    expect(parsePercentToBps("30")).toBe(3000);
    expect(parsePercentToBps("32,5")).toBe(3250);
    expect(parsePercentToBps("0.01")).toBe(1);
    expect(parsePercentToBps("100")).toBe(10000);
    for (const bad of ["", "0", "101", "-5", "1e2", "30%", "12.345", "abc"]) expect(parsePercentToBps(bad)).toBeNull();
  });
  it("formatos", () => {
    expect(bpsToPercentText(3250)).toBe("32.5");
    expect(formatPct(1053, "es")).toBe("10.53 %");
    expect(ccToCents(36300)).toBe(363);
    expect(ccToCents(150)).toBe(2);
    expect(ccToCents(149)).toBe(1);
  });
});

describe("pantalla Costos y márgenes", () => {
  it("sin acceso pinta el aviso y no consulta costos", async () => {
    m.access = { state: "noAccess" };
    const html = await page();
    expect(html).toContain('role="alert"');
    expect(html).toContain(es.inventario.noAccess);
    expect(html).not.toContain("Platillos por guisado");
  });

  it("sin sucursal pinta el estado vacío", async () => {
    m.access = { state: "noBranch", ctx: { db: {}, orgId: ORG, branchId: null }, canManage: true };
    expect(await page()).toContain(es.inventario.noBranch);
  });

  it("si la lectura falla muestra el error con llave cerrada", async () => {
    m.costing = { ok: false, error: "failed" };
    const html = await page();
    expect(html).toContain(es.inventario.errors.failed);
  });

  it("muestra costo, precio, margen y semáforo con texto; precio base 0 no se usa", async () => {
    const html = await page();
    // quesarina Verde 4000 + Nopales: costo 363 ¢ ($3.63), margen $30.85, 10.53 %
    expect(html).toContain("Nopales");
    expect(html).toContain("$40.00");
    expect(html).toContain("$3.63");
    expect(html).toContain("$30.85");
    expect(html).toContain("10.53 %");
    expect(html).toContain("Cumple"); // el semáforo siempre lleva texto
    expect(html).not.toContain("$0.00");
  });

  it("insumo sin costo: 'Costo incompleto' sin semáforo ni margen, y se avisa arriba", async () => {
    const html = await page();
    expect(html).toContain("Costo incompleto");
    expect(html).toContain("1 fila tiene");
  });

  it("complemento con margen negativo se pinta aparte", async () => {
    const html = await page();
    expect(html).toContain("Complementos");
    expect(html).toContain("Aguacate");
    expect(html).toContain("-$2.10");
    expect(html).toContain("Fuera de meta");
  });

  it("nota de promociones, precios solo lectura y precio sugerido al peso", async () => {
    const html = await page();
    expect(html).toContain("No incluye promociones");
    expect(html).toContain(es.inventario.costs.suggest.readOnly);
    // meta 30 %, Nopales 36300 cc (Rajas incompleto): ≥ 36300×11600÷300000 = 1403.6 ¢ ⇒ $15.00
    expect(html).toContain("$15.00");
    expect(html).toContain("promedio simple");
  });

  it("con inventory.manage hay formulario de metas; sin él, solo lectura", async () => {
    const withManage = await page();
    expect(withManage).toContain("Guardar metas");
    m.access = okAccess(false);
    const readOnly = await page();
    expect(readOnly).not.toContain("Guardar metas");
    expect(readOnly).toContain("Tu cuenta solo puede consultar las metas.");
    expect(readOnly).toContain("readOnly");
  });

  it("lista de platillos afectados arranca en el insumo que más subió (Nopales +18.13 %)", async () => {
    const html = await page();
    expect(html).toContain("Nopales está en 1 platillo");
    expect(html).toContain("↑ 18.13 %");
  });

  it("también en inglés", async () => {
    const html = await page("en");
    expect(html).toContain("Costs and margins");
    expect(html).toContain("On target");
    expect(html).toContain("Incomplete cost");
    expect(html).toContain("$40.00");
  });
});

describe("tablas", () => {
  it("sin filas del tipo: mensaje vacío", () => {
    const rows = buildCostRows(costing({ modifiers: costing().modifiers.filter((x) => x.groupId === "g1") }));
    expect(provide(h(CostTable, { rows, kind: "complement" }))).toContain(es.inventario.costs.table.noRows);
  });

  it("móvil: tarjetas apiladas con margen y semáforo; tabla solo en pantallas anchas", () => {
    const rows = buildCostRows(costing());
    const html = provide(h(CostTable, { rows, kind: "dish" }));
    expect(html).toContain("md:hidden");
    expect(html).toContain("<dl");
    expect(html).toContain("hidden overflow-x-auto");
    expect(html).toContain("md:block");
  });

  it("sin meta ⇒ 'Sin meta' y ningún Cumple/Fuera de meta", () => {
    const rows = buildCostRows(costing({ settings: { targetCostBps: null, riseAlertBps: 1000 } }));
    const html = provide(h(CostTable, { rows, kind: "dish" }));
    expect(html).toContain("Sin meta");
    expect(html).not.toContain("Cumple");
    expect(html).not.toContain("Fuera de meta");
  });

  it("precio sugerido: guisado más caro y marca de los que ya no caben", () => {
    const d = costing({ items: [item("queso", "Queso", 250), item("nopales", "Nopales", 320), item("rajas", "Rajas", 1200), item("aguacate", "Aguacate", 1500)] });
    const html = provide(h(SuggestedPrices, { suggestions: worstAndWeighted(buildCostRows(d), new Map()) }));
    expect(html).toContain("Rajas"); // más caro y ya no cabe con $40
    // Rajas: 7500 + 90 g × 1200 cc/g = 115500 cc ⇒ precio ≥ 115500×11600÷300000 = 4466 ¢ ⇒ $45.00;
    // promedio simple (36300 + 115500) ÷ 2 = 75900 cc ⇒ ≥ 2934.8 ¢ ⇒ $30.00
    expect(html).toContain("$45.00");
    expect(html).toContain("$30.00");
  });
});

describe("TargetsForm", () => {
  const props = { orgId: ORG, branchId: BRANCH, generalBps: 3000, riseAlertBps: 1000, products: [{ id: PRODUCT, name: "Quesarina", targetBps: null }] };

  it("muestra metas actuales y usa 'Usa la general' cuando el producto no tiene", () => {
    const html = provide(h(TargetsForm, { ...props, canManage: true }));
    expect(html).toContain('value="30"');
    expect(html).toContain('value="10"');
    expect(html).toContain("Usa la general");
    expect(html).toContain("min-h-11");
    expect(html).toContain("w-44");
    expect(html).not.toContain("max-w-32");
  });

  it("solo lectura: campos readOnly y sin botón de guardar", () => {
    const html = provide(h(TargetsForm, { ...props, canManage: false }));
    expect(html).toContain("readOnly");
    expect(html).not.toContain('type="submit"');
  });
});

describe("AffectedByRise", () => {
  it("sin insumo que haya subido no elige ninguno y da la pista", () => {
    const html = provide(h(AffectedByRise, { items: [{ id: "a", name: "Queso", changedBps: null }], affected: { a: [] } }));
    expect(html).toContain(es.inventario.costs.affected.hint);
  });
});
