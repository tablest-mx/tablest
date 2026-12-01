import { readFileSync } from "node:fs";
import { createElement as h, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";
import CustomerPanel, {
  CustomerCheckoutSummary,
  CustomerRegisterForm,
} from "@/app/caja/cuenta/[id]/_components/CustomerPanel";
import type { CustomerSummary, OrderLoyaltyState } from "@/lib/customers/types";

// El diálogo del gerente importa acciones de servidor: aquí no se llaman.
vi.mock("@/components/manager-auth-actions", () => ({ listAuthorizersAction: vi.fn(), authorizeAction: vi.fn() }));

const provide = (node: ReactNode, locale: "es" | "en" = "es") =>
  renderToString(h(NextIntlClientProvider, { locale, messages: locale === "es" ? es : en, children: node }));
const read = (p: string) => readFileSync(p, "utf8");

const ana = (over: Partial<CustomerSummary> = {}): CustomerSummary => ({
  id: "11111111-1111-4111-8111-111111111111",
  displayName: "Ana",
  phoneLast4: "4567",
  isStaff: false,
  balance: 7,
  stamps: 7,
  stampsRequired: 10,
  programActive: true,
  ...over,
});
const state = (customer: CustomerSummary | null, programActive = true): OrderLoyaltyState => ({
  programActive,
  stampsRequired: 10,
  customer,
  redeem: null,
});
const never = () => new Promise<never>(() => {});
const panel = (s: OrderLoyaltyState, locale: "es" | "en" = "es", canAdjust = false) =>
  provide(
    h(CustomerPanel, {
      state: s,
      busy: false,
      canAdjust,
      onLookup: never,
      onRegister: never,
      onLink: never,
      onAdjust: never,
      onChanged: () => {},
    }),
    locale,
  );

describe("CustomerPanel (es)", () => {
  it("cliente ligado: nombre, ••••4567 y Sellos 7/10, sin el teléfono completo", () => {
    const html = panel(state(ana()));
    expect(html).toContain("Ana");
    expect(html).toContain("••••4567");
    expect(html).toContain("Sellos 7/10");
    expect(html).not.toContain("Premio disponible");
    expect(html).not.toContain("+52");
    expect(html).not.toContain("998");
    expect(html).toContain("Quitar");
    expect(html).toContain("Ajustar sellos");
  });
  it("12/10 muestra Premio disponible; personal muestra la insignia", () => {
    const html = panel(state(ana({ stamps: 12, balance: 12, isStaff: true })));
    expect(html).toContain("Sellos 12/10");
    expect(html).toContain("Premio disponible");
    expect(html).toContain("Personal");
  });
  it("programa apagado con cliente: resumen con aviso", () => {
    const html = panel(state(ana({ programActive: false }), false));
    expect(html).toContain("Ana");
    expect(html).toContain("Programa apagado");
  });
  it("sin cliente: campo de teléfono y botón Buscar", () => {
    const html = panel(state(null));
    expect(html).toContain('inputMode="tel"');
    expect(html).toContain("Buscar");
    expect(html).not.toContain("Quitar");
  });
  it("programa apagado y sin cliente: no pinta nada", () => {
    expect(panel(state(null, false))).toBe("");
  });
});

describe("CustomerRegisterForm", () => {
  it("Registrar sin la casilla del aviso queda deshabilitado", () => {
    const html = provide(
      h(CustomerRegisterForm, { phone: "998 123 4567", busy: false, onSubmit: never, onCancel: () => {} }),
    );
    expect(html).toContain("El cliente conoce el aviso de privacidad");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""[^>]*>Registrar<\/button>/);
  });
});

describe("CustomerCheckoutSummary", () => {
  it("resumen de solo lectura en el cobro", () => {
    const html = provide(h(CustomerCheckoutSummary, { state: state(ana()) }));
    expect(html).toContain("Cliente: Ana ••••4567 · Sellos 7/10");
    expect(html).not.toContain("<button");
  });
  it("sin cliente no pinta nada", () => {
    expect(provide(h(CustomerCheckoutSummary, { state: state(null) }))).toBe("");
  });
});

describe("CustomerPanel (en)", () => {
  it("Stamps 7/10 y Reward available", () => {
    expect(panel(state(ana()), "en")).toContain("Stamps 7/10");
    expect(panel(state(ana({ stamps: 12 })), "en")).toContain("Reward available");
  });
});

describe("integración en las pantallas", () => {
  const account = read("src/app/caja/cuenta/[id]/_components/AccountScreen.tsx");
  const page = read("src/app/caja/cuenta/[id]/page.tsx");
  it("la cuenta pinta el panel solo abierta y carga el estado del programa", () => {
    expect(account).toMatch(/isOpen && loyalty && \(\s*<CustomerPanel/);
    expect(page).toContain("getOrderLoyalty");
    expect(page).toContain('"loyalty.adjust"');
  });
  it("el cobro muestra el resumen del cliente", () => {
    expect(read("src/app/caja/cuenta/[id]/cobrar/_components/CheckoutScreen.tsx")).toContain("CustomerCheckoutSummary");
    expect(read("src/app/caja/cuenta/[id]/cobrar/page.tsx")).toContain("getOrderLoyalty");
  });
  it("el campo de teléfono toma el foco sin desplazar la cuenta (nada de autoFocus)", () => {
    const panelSrc = read("src/app/caja/cuenta/[id]/_components/CustomerPanel.tsx");
    expect(panelSrc).not.toMatch(/\bautoFocus\b/);
    expect(panelSrc).toContain("focus({ preventScroll: true })");
  });
  it("es y en tienen las mismas llaves del panel y el error rate_limited", () => {
    expect(Object.keys(es.caja.customerPanel).sort()).toEqual(Object.keys(en.caja.customerPanel).sort());
    expect(es.caja.errors.rate_limited).toBe("Demasiadas búsquedas; espera unos minutos.");
  });
});
