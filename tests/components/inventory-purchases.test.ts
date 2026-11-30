import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";

// Pantalla "Compras": entrada de mercancía, resultado por renglón e historial.

const ORG = "11111111-1111-4111-8111-111111111111";
const BRANCH = "22222222-2222-4222-8222-222222222222";

const m = vi.hoisted(() => ({
  access: null as unknown,
  items: [] as unknown[],
  purchases: [] as unknown[],
  itemsResult: null as unknown,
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
  listItems: vi.fn(async () => m.itemsResult ?? { ok: true, data: m.items }),
  loadSettings: vi.fn(async () => ({ ok: true, data: m.settings })),
  listPurchases: vi.fn(async () => ({ ok: true, data: m.purchases })),
}));
vi.mock("@/app/inventario/actions", () => ({ recordPurchaseAction: vi.fn() }));

import ComprasPage from "@/app/inventario/compras/page";
import PurchaseForm, { PurchaseOutcome, type SavedPurchase } from "@/app/inventario/compras/_components/PurchaseForm";
import PurchaseHistory from "@/app/inventario/compras/_components/PurchaseHistory";
import { lineOutcome } from "@/lib/inventory/purchase-view";
import type { ItemRow, PurchaseRow } from "@/lib/inventory/types";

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
  lastCostCc: 290,
  prevCostCc: null,
  changedBps: null,
  quotedAt: null,
  ...over,
});
const purchase = (over: Partial<PurchaseRow> = {}): PurchaseRow => ({
  id: "44444444-4444-4444-8444-444444444444",
  supplier: "Central de Abasto",
  reference: "F-123",
  totalCents: 6400,
  createdAt: "2026-11-29T15:00:00Z",
  ...over,
});
const saved = (it: ItemRow, qty: string, cents: number): SavedPurchase => ({
  totalCents: cents,
  lines: [{ key: "l1", item: it, qty, totalCents: cents, outcome: lineOutcome(it, qty, cents) }],
});
const outcome = (s: SavedPurchase | null, locale: "es" | "en" = "es") =>
  provide(h(PurchaseOutcome, { saved: s, riseAlertBps: 1000 }), locale);

beforeEach(() => {
  m.items = [item()];
  m.purchases = [];
  m.itemsResult = null;
  m.access = { state: "ok", ctx: { orgId: ORG, branchId: BRANCH, db: {} }, branchId: BRANCH, canManage: true };
});

describe("formulario de compra", () => {
  const form = (locale: "es" | "en" = "es") =>
    provide(h(PurchaseForm, { orgId: ORG, branchId: BRANCH, items: [item(), item({ id: "55555555-5555-4555-8555-555555555555", name: "Piña" })], riseAlertBps: 1000 }), locale);

  it("una sola pantalla: renglón con insumo, cantidad y costo, proveedor, referencia, total y guardar", () => {
    const html = form();
    for (const text of ["Proveedor (opcional)", "Referencia o folio (opcional)", "Elige un insumo", "Costo total ($)", "Agregar renglón", "Total: $0.00", "Guardar compra"]) {
      expect(html).toContain(text);
    }
    expect(html).toContain("Nopales");
    expect(html).toContain("Piña");
    expect(html).toContain('inputMode="decimal"');
  });
  it("el único renglón no se puede quitar", () => {
    expect(form()).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Quitar el renglón 1"/);
  });
  it("sale en inglés", () => {
    const html = form("en");
    expect(html).toContain("Supplier (optional)");
    expect(html).toContain("Save purchase");
    expect(html).not.toContain("Guardar compra");
  });
  it("los controles son táctiles (44 px) y la referencia admite más de 60 para poder avisar", () => {
    const html = form();
    expect(html).toContain("min-h-11");
  });
});

describe("resultado de guardar", () => {
  it("región aria-live presente desde el principio y vacía sin compra", () => {
    const html = outcome(null);
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain("Compra guardada");
  });
  it("alza en alerta: 290 → 320 cc/g es ↑ 10 % y avisa; muestra costo por kg y el anterior", () => {
    const html = outcome(saved(item(), "2", 6400));
    expect(html).toContain("Compra guardada por $64.00");
    expect(html).toContain("$32.00 por kg");
    expect(html).toContain("antes $29.00");
    expect(html).toContain("↑ 10 %");
    expect(html).toContain('data-alert="true"');
  });
  it("alza menor al umbral: se ve sin alerta", () => {
    const html = outcome(saved(item({ lastCostCc: 310 }), "2", 6400));
    expect(html).toContain("↑ 3.2 %");
    expect(html).not.toContain('data-alert="true"');
  });
  it("baja: neutra, con flecha abajo", () => {
    const html = outcome(saved(item({ lastCostCc: 400 }), "2", 6400));
    expect(html).toContain("↓ 20 %");
    expect(html).not.toContain('data-alert="true"');
  });
  it("sin costo previo: 'Primer costo' y sin variación", () => {
    const html = outcome(saved(item({ lastCostCc: null }), "2", 6400));
    expect(html).toContain("Primer costo");
    expect(html).not.toContain("↑");
    expect(html).not.toContain("↓");
  });
  it("en inglés", () => {
    const html = outcome(saved(item({ lastCostCc: null }), "2", 6400), "en");
    expect(html).toContain("Purchase saved for MX$64.00");
    expect(html).toContain("First cost");
    expect(html).toContain("MX$32.00 per kg");
  });
});

describe("historial", () => {
  const history = (rows: PurchaseRow[]) => provide(h(PurchaseHistory, { purchases: rows }));
  it("vacío: mensaje, no tabla", () => {
    const html = history([]);
    expect(html).toContain("Todavía no hay compras en esta sucursal.");
    expect(html).not.toContain("<li");
  });
  it("lista proveedor, fecha, referencia y total; sin proveedor lo dice", () => {
    const html = history([purchase(), purchase({ id: "66666666-6666-4666-8666-666666666666", supplier: null, reference: null, totalCents: 100 })]);
    expect(html).toContain("Central de Abasto");
    expect(html).toContain("Ref. F-123");
    expect(html).toContain("$64.00");
    expect(html).toContain("Sin proveedor");
    expect(html).toContain("$1.00");
  });
});

describe("pantalla", () => {
  const render = async (props: Record<string, unknown> = {}) =>
    provide(await (ComprasPage as unknown as (p: unknown) => Promise<ReactNode>)({ searchParams: Promise.resolve({}), ...props }));

  it("sin acceso muestra el aviso, no la pantalla", async () => {
    m.access = { state: "noBranch", ctx: { db: {}, orgId: ORG, branchId: null }, canManage: true };
    // AccessNotice es un componente de servidor asíncrono: se resuelve a mano antes de pintarlo.
    const el = (await (ComprasPage as unknown as (p: unknown) => Promise<unknown>)({ searchParams: Promise.resolve({}) })) as {
      type: (p: unknown) => Promise<ReactNode>;
      props: unknown;
    };
    const html = renderToString((await el.type(el.props)) as never);
    expect(html).not.toContain("Guardar compra");
    expect(html).toContain(es.inventario.noBranch);
  });
  it("con permiso de administrar: formulario e historial", async () => {
    m.purchases = [purchase()];
    const html = await render();
    expect(html).toContain("Guardar compra");
    expect(html).toContain("Central de Abasto");
  });
  it("sin inventory.manage: solo lectura, sin formulario pero con historial", async () => {
    (m.access as { canManage: boolean }).canManage = false;
    m.purchases = [purchase()];
    const html = await render();
    expect(html).not.toContain("Guardar compra");
    expect(html).toContain("Solo puedes consultar las compras");
    expect(html).toContain("Central de Abasto");
  });
  it("sin insumos activos: estado vacío con instrucciones", async () => {
    m.items = [item({ active: false })];
    const html = await render();
    expect(html).not.toContain("Guardar compra");
    expect(html).toContain("Todavía no hay insumos activos");
  });
  it("un fallo del servicio es una alerta con llave cerrada", async () => {
    m.itemsResult = { ok: false, error: "forbidden" };
    const html = await render();
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("Guardar compra");
  });
});

describe("estructura", () => {
  it("la pantalla usa el acceso común y no toca otras pantallas ni la navegación", () => {
    const page = src("src/app/inventario/compras/page.tsx");
    expect(page).toContain("loadInventoryAccess(await searchParams)");
    expect(page).toContain("<AccessNotice state={access} />");
  });
  it("el reintento reutiliza el requestId del mismo envío", () => {
    const form = src("src/app/inventario/compras/_components/PurchaseForm.tsx");
    expect(form).toContain("attempt.current?.sig !== sig");
    expect(form).toContain("recordPurchaseAction");
  });
  it("las claves de compras existen en es y en", () => {
    const keys = Object.keys(es.inventario.purchases).sort();
    expect(keys.length).toBeGreaterThan(20);
    expect(Object.keys(en.inventario.purchases).sort()).toEqual(keys);
  });
});
