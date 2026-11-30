import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";

// Pantalla "Conteos y mermas": conteo semanal/completo, conteo inicial, merma y reverso.

const ORG = "11111111-1111-4111-8111-111111111111";
const BRANCH = "22222222-2222-4222-8222-222222222222";

const m = vi.hoisted(() => ({
  access: null as unknown,
  stock: { ok: true, data: [] as unknown[] } as { ok: boolean; data?: unknown[]; error?: string },
  extra: { hasCount: true, voided: [] as unknown[] },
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
vi.mock("@/lib/inventory/service", () => ({ loadStock: vi.fn(async () => m.stock) }));
vi.mock("@/app/inventario/conteos/_lib/counts-data", () => ({ loadCountsContext: vi.fn(async () => m.extra) }));
vi.mock("@/app/inventario/actions", () => ({
  recordCountAction: vi.fn(),
  recordWasteAction: vi.fn(),
  reverseItemAction: vi.fn(),
}));

import CountsManager from "@/app/inventario/conteos/_components/CountsManager";
import CountPanel from "@/app/inventario/conteos/_components/CountPanel";
import ReversePanel, { reverseErrorKey } from "@/app/inventario/conteos/_components/ReversePanel";
import WastePanel from "@/app/inventario/conteos/_components/WastePanel";
import AccessNotice from "@/app/inventario/_components/AccessNotice";
import ConteosPage from "@/app/inventario/conteos/page";
import type { StockRow } from "@/lib/inventory/types";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const provide = (node: ReactNode, locale: "es" | "en" = "es") =>
  renderToString(h(NextIntlClientProvider, { locale, messages: locale === "es" ? es : en, children: node }));

const row = (over: Partial<StockRow> = {}): StockRow => ({
  itemId: "33333333-3333-4333-8333-333333333333",
  name: "Nopales",
  baseUnit: "g",
  qtyMilli: 2500,
  avgCostCc: 320,
  lastCostCc: 320,
  minQtyMilli: null,
  parQtyMilli: null,
  valueCc: 800,
  negative: false,
  low: false,
  ...over,
});

const manager = (over: Partial<Parameters<typeof CountsManager>[0]> = {}, locale: "es" | "en" = "es") =>
  provide(
    h(CountsManager, { orgId: ORG, branchId: BRANCH, rows: [row()], hasCount: true, voided: [], canManage: true, ...over }),
    locale,
  );

beforeEach(() => {
  m.access = { state: "ok", ctx: { db: {}, orgId: ORG, branchId: BRANCH }, branchId: BRANCH, canManage: true };
  m.stock = { ok: true, data: [row()] };
  m.extra = { hasCount: true, voided: [] };
});

describe("conteo semanal y completo", () => {
  it("lista cada insumo con su existencia calculada y un campo de conteo de 44 px", () => {
    const html = manager();
    expect(html).toContain("Nopales");
    expect(html).toContain("Calculado: 2.5 g");
    expect(html).toContain("Contado de Nopales (g)");
    expect(html).toContain("Revisar diferencias");
    expect(html).toContain("min-h-11");
  });

  it("el conteo completo (mensual) lista todos aunque no estén en la lista corta", () => {
    const rows = Array.from({ length: 20 }, (_, i) => row({ itemId: `00000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`, name: `Insumo ${i}`, valueCc: i * 10 }));
    const full = provide(h(CountPanel, { mode: "full", rows, orgId: ORG, branchId: BRANCH, canManage: true }));
    const week = provide(h(CountPanel, { mode: "week", rows, orgId: ORG, branchId: BRANCH, canManage: true }));
    expect((full.match(/Calculado:/g) ?? []).length).toBe(20);
    expect((week.match(/Calculado:/g) ?? []).length).toBe(15);
    expect(week).toContain("Elegir insumos de la lista");
  });

  it("sin permiso de escritura es de solo lectura: se ve lo calculado, sin campos ni botones de guardar", () => {
    const html = manager({ canManage: false });
    expect(html).toContain("solo puede consultar");
    expect(html).toContain("Calculado: 2.5 g");
    expect(html).not.toContain("Contado de Nopales");
    expect(html).not.toContain("Revisar diferencias");
    expect(html).not.toContain("Registrar merma");
  });

  it("sin insumos muestra el estado vacío", () => {
    expect(manager({ rows: [] })).toContain("Todavía no hay insumos para contar");
  });
});

describe("conteo inicial guiado", () => {
  it("sin conteo previo explica que es requisito para activar el descuento por venta", () => {
    const html = manager({ hasCount: false });
    expect(html).toContain("Conteo inicial pendiente");
    expect(html).toContain("requisito para activar el descuento por venta");
    expect(html).toContain('aria-pressed="true"');
    expect(manager({ hasCount: true })).not.toContain("Conteo inicial pendiente");
  });
});

describe("merma", () => {
  it("ofrece los motivos en lenguaje de cocina, nota y confirmación", () => {
    const html = provide(h(WastePanel, { rows: [row()], orgId: ORG, branchId: BRANCH }));
    for (const s of ["Se quemó", "Se cayó", "Caducó", "Sobró guisado", "Error de captura", "Nota (opcional)"]) expect(html).toContain(s);
    expect(html).toContain(">Nopales<");
    expect(html).toContain("Revisar merma");
  });
  it("los motivos existen en es y en", () => {
    for (const reason of ["se_quemo", "se_cayo", "caduco", "sobro_guisado", "error"]) {
      expect((es.inventario.counts.reasons as Record<string, string>)[reason]).toBeTruthy();
      expect((en.inventario.counts.reasons as Record<string, string>)[reason]).toBeTruthy();
    }
  });
});

describe("reverso manual", () => {
  it("sin líneas anuladas pendientes da instrucciones y deja escribir el código", () => {
    const html = provide(h(ReversePanel, { voided: [], orgId: ORG, branchId: BRANCH }));
    expect(html).toContain("No encontramos líneas anuladas pendientes");
    expect(html).toContain("Código de la línea");
    expect(html).toContain("Motivo");
  });
  it("lista las líneas anuladas para elegir una", () => {
    const html = provide(
      h(ReversePanel, { voided: [{ id: "44444444-4444-4444-8444-444444444444", name: "Taco de pastor", qty: 2, voidedAt: "2026-11-30T12:00:00Z" }], orgId: ORG, branchId: BRANCH }),
    );
    expect(html).toContain("2 × Taco de pastor");
    expect(html).toContain("Usar esta línea");
  });
  it("conflict (línea activa o ya revertida) y not_found tienen mensaje claro propio", () => {
    expect(reverseErrorKey("conflict")).toBe("reverseConflict");
    expect(reverseErrorKey("not_found")).toBe("reverseNotFound");
    expect(reverseErrorKey("failed")).toBeNull();
    expect(es.inventario.counts.reverseConflict).toContain("no está anulada");
  });
});

describe("página", () => {
  it("sin acceso pinta el aviso en lugar de la pantalla", async () => {
    m.access = { state: "noAccess" };
    const el = await ConteosPage({ searchParams: Promise.resolve({}) });
    expect((el as { type: unknown }).type).toBe(AccessNotice);
  });
  it("con una falla al leer existencias muestra un error cerrado", async () => {
    m.stock = { ok: false, error: "failed" };
    const html = renderToString((await ConteosPage({ searchParams: Promise.resolve({}) })) as never);
    expect(html).toContain("No se pudo completar");
  });
  it("entrega al gestor existencias, conteo previo y líneas anuladas", async () => {
    const el = (await ConteosPage({ searchParams: Promise.resolve({}) })) as { props: Record<string, unknown> };
    expect(el.props).toMatchObject({ orgId: ORG, branchId: BRANCH, hasCount: true, canManage: true });
    expect((el.props.rows as unknown[]).length).toBe(1);
  });
});

describe("textos y estructura", () => {
  const keys = (o: unknown, p = ""): string[] =>
    o && typeof o === "object" ? Object.entries(o).flatMap(([k, v]) => keys(v, `${p}${k}.`)) : [p];
  it("es y en tienen las mismas llaves en inventario.counts", () => {
    expect(keys(en.inventario.counts).sort()).toEqual(keys(es.inventario.counts).sort());
    expect(keys(es.inventario.counts).length).toBeGreaterThan(20);
  });
  it("en inglés se renderiza", () => {
    expect(manager({}, "en")).toContain("Counts and waste");
  });
  it("las acciones reutilizan el mismo requestId al reintentar (useAttempt) y no hay texto de base", () => {
    for (const f of ["CountPanel", "WastePanel", "ReversePanel"]) {
      const code = src(`src/app/inventario/conteos/_components/${f}.tsx`);
      expect(code).toContain("useAttempt");
      expect(code).toContain("catalogErrorKey");
    }
  });
});
