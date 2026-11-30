import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";
import type { CostingData } from "@/lib/inventory/types";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(900);
const BRANCH = id(901);

const m = vi.hoisted(() => ({
  locale: "es" as "es" | "en",
  access: null as unknown,
  costing: null as unknown,
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", async () => {
  const lookup = (root: unknown, key: string) =>
    key.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), root);
  return {
    getTranslations: async (ns: string) => {
      const messages = (await import(m.locale === "es" ? "@/i18n/messages/es.json" : "@/i18n/messages/en.json")).default;
      return (key: string, values?: Record<string, string | number>) => {
        let s = String(lookup(messages, `${ns}.${key}`));
        for (const [k, v] of Object.entries(values ?? {})) s = s.replaceAll(`{${k}}`, String(v));
        return s;
      };
    },
  };
});
vi.mock("@/app/inventario/_lib/access", () => ({
  loadInventoryAccess: async () => m.access,
  loadInventoryLayoutState: async () => ({ canView: true, canManage: true }),
}));
vi.mock("@/lib/inventory/service", () => ({ loadCostingData: async () => m.costing }));
vi.mock("@/app/inventario/actions", () => ({ saveRecipeAction: vi.fn() }));

import AccessNotice from "@/app/inventario/_components/AccessNotice";
import RecetasPage from "@/app/inventario/recetas/page";

const item = (n: number, name: string, baseUnit: "g" | "ml" | "pza", active = true) => ({
  id: id(n), name, baseUnit, purchaseLabel: "kg", purchaseFactor: 1000, kind: "raw" as const, yieldBps: null,
  active, lastCostCc: null, prevCostCc: null, changedBps: null, quotedAt: null,
});

const data = (): CostingData => ({
  products: [
    { id: id(10), name: "Quesarina", categoryId: id(99), active: true, basePriceCents: 0, taxBps: 0 },
    { id: id(11), name: "Agua fresca", categoryId: id(99), active: true, basePriceCents: 2000, taxBps: 0 },
  ],
  groups: [
    { id: id(20), name: "Guisado", minSelect: 1, maxSelect: 1, sortOrder: 0, active: true },
    { id: id(21), name: "Guisado extra", minSelect: 0, maxSelect: 1, sortOrder: 1, active: true },
    { id: id(22), name: "Complementos", minSelect: 0, maxSelect: 3, sortOrder: 2, active: true },
  ],
  sections: [
    { id: id(30), groupId: id(20), name: "Verde", sortOrder: 0 },
    { id: id(31), groupId: id(21), name: "Verde", sortOrder: 0 },
  ],
  modifiers: [
    { id: id(40), groupId: id(20), sectionId: id(30), name: "Nopales", priceCents: 0, sortOrder: 0, active: true },
    { id: id(41), groupId: id(20), sectionId: id(30), name: "Rajas", priceCents: 0, sortOrder: 1, active: true },
    { id: id(42), groupId: id(21), sectionId: id(31), name: "Nopales extra", priceCents: 0, sortOrder: 0, active: true },
    { id: id(43), groupId: id(22), sectionId: null, name: "Aguacate", priceCents: 1500, sortOrder: 0, active: true },
  ],
  productGroups: [
    { productId: id(10), groupId: id(20), sortOrder: 0 },
    { productId: id(10), groupId: id(21), sortOrder: 1 },
    { productId: id(10), groupId: id(22), sortOrder: 2 },
  ],
  sectionPrices: [],
  items: [item(1, "Nopales crudos", "g"), item(2, "Tortilla", "pza"), item(3, "Viejo", "g", false)],
  recipes: {
    lines: [{ productId: id(10), itemId: id(2), qtyMilli: 500, appliesTo: "all" }],
    consumption: [{ modifierId: id(40), itemId: id(1), qtyMilli: 80000 }],
    portions: [{ productId: id(10), groupId: id(20), factorBps: 15000 }],
    overrides: [],
  },
  settings: { targetCostBps: null, riseAlertBps: 1000 },
  productTargets: [],
});

const render = async (locale: "es" | "en" = "es") => {
  m.locale = locale;
  let el = await RecetasPage({ searchParams: Promise.resolve({}) } as never);
  // AccessNotice es un componente de servidor asíncrono: renderToString no lo espera, se resuelve a mano.
  if (el.type === AccessNotice) el = await (AccessNotice as unknown as (p: unknown) => Promise<typeof el>)(el.props);
  return renderToString(h(NextIntlClientProvider, { locale, messages: locale === "es" ? es : en, children: el }));
};

beforeEach(() => {
  m.locale = "es";
  m.access = { state: "ok", ctx: { db: {}, orgId: ORG, branchId: BRANCH }, branchId: BRANCH, canManage: true };
  m.costing = { ok: true, data: data() };
});

describe("pantalla Recetas", () => {
  it("sin acceso pinta el aviso en lugar de la pantalla", async () => {
    m.access = { state: "noAccess" };
    const html = await render();
    expect(html).toContain("No tienes permiso para ver el inventario");
    expect(html).not.toContain("Huecos");
  });

  it("sin sucursal elegible es un estado vacío, no un error", async () => {
    m.access = { state: "noBranch", ctx: { db: {}, orgId: ORG, branchId: null }, canManage: true };
    const html = await render();
    expect(html).toContain('role="status"');
    expect(html).toContain("No hay una sucursal elegida");
  });

  it("si la lectura falla muestra un error cerrado", async () => {
    m.costing = { ok: false, error: "failed" };
    const html = await render();
    expect(html).toContain('role="alert"');
    expect(html).toContain("No se pudieron leer las recetas");
  });

  it("lista los huecos: la opción sin consumo y el producto sin receta", async () => {
    const html = await render();
    const gaps = html.slice(html.indexOf("recipe-gaps-title"), html.indexOf("recipes-products"));
    expect(gaps).toContain("Productos sin receta (1)");
    expect(gaps).toContain("Agua fresca");
    expect(gaps).toContain("Opciones sin consumo (3)");
    expect(gaps).toContain("Rajas");
    expect(gaps).toContain("Nopales extra");
    expect(gaps).toContain("Aguacate");
    expect(gaps).not.toContain("Nopales</li>"); // el guisado con consumo no es un hueco
  });

  it("muestra lo guardado en g/ml/pza normales y la porción en %", async () => {
    const html = await render();
    expect(html).toContain('value="80"'); // 80000 milésimas = 80 g
    expect(html).toContain('value="0.5"'); // media pieza de tortilla
    expect(html).toContain('value="150"'); // 15000 bps = 150 %
    expect(html).toContain('aria-label="Porción de Guisado en %"');
    expect(html).toContain('aria-label="Porción de Guisado extra en %"');
    expect(html).not.toContain("Guisado (Guisado)");
    expect(html).not.toContain("Guisado extra (Guisado extra)");
    expect(html).not.toContain("Porción de Complementos");
  });

  it("el ayudante de copia solo aparece en los guisados extra, con los guisados de origen", async () => {
    const html = await render();
    expect(html.match(/Copiar al 50 %/g)).toHaveLength(1);
    const at = html.indexOf("Guisado de origen");
    expect(html.slice(at, at + 600)).toContain("Nopales");
    expect(html.slice(at, at + 600)).toContain("Rajas");
  });

  it("con inventory.manage hay Guardar y reemplazos; sin él todo es de solo lectura", async () => {
    const withManage = await render();
    expect(withManage).toContain("Guardar");
    expect(withManage).toContain("Agregar reemplazo para");
    m.access = { state: "ok", ctx: { db: {}, orgId: ORG, branchId: BRANCH }, branchId: BRANCH, canManage: false };
    const readOnly = await render();
    expect(readOnly).not.toContain("Guardar");
    expect(readOnly).not.toContain("Agregar insumo");
    expect(readOnly).not.toContain("Copiar al 50 %");
    expect(readOnly).toContain("disabled");
    expect(readOnly).toContain("80");
  });

  it("controles táctiles de 44 px", async () => {
    const html = await render();
    expect(html).toContain("min-h-11");
    expect(html).not.toMatch(/\bmin-h-(?:[0-9]|10)\b/);
  });

  it("sin insumos avisa; sin productos ni opciones muestra estados vacíos", async () => {
    m.costing = { ok: true, data: { ...data(), items: [], products: [], modifiers: [], productGroups: [] } };
    const html = await render();
    expect(html).toContain("Aún no hay insumos");
    expect(html).toContain("No hay productos activos");
    expect(html).toContain("No hay opciones activas");
    expect(html).toContain("Todo lo activo tiene receta o consumo");
  });

  it("también en inglés", async () => {
    const html = await render("en");
    expect(html).toContain("Gaps");
    expect(html).toContain("Products without a recipe (1)");
    expect(html).toContain("Copy at 50 %");
    expect(html).toContain("Portion of Guisado in %");
  });

  it("es y en tienen las mismas llaves de recetas", () => {
    const flat = (o: Record<string, unknown>, p = ""): string[] =>
      Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? flat(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`]));
    expect(flat(es.inventario.recipes as Record<string, unknown>).sort()).toEqual(flat(en.inventario.recipes as Record<string, unknown>).sort());
  });
});
