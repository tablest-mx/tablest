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
import OrderLines from "@/app/caja/cuenta/[id]/_components/OrderLines";
import type { CustomerSummary, OrderLoyaltyState } from "@/lib/customers/types";
import type { OrderDetail, OrderLine } from "@/lib/orders/service";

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

describe("CustomerPanel: canje", () => {
  const redeemState = (over: Partial<NonNullable<OrderLoyaltyState["redeem"]>> = {}): OrderLoyaltyState => ({
    ...state(ana()),
    redeem: {
      available: 7,
      reserved: 0,
      rewardsInOrder: 0,
      maxRewardsPerOrder: 1,
      canRedeem: false,
      options: [],
      ...over,
    },
  });
  it("Disponibles para canjear: nunca negativo", () => {
    expect(panel(redeemState({ available: -3 }))).toContain("Disponibles para canjear: 0");
    expect(panel(redeemState({ available: 12 }))).toContain("Disponibles para canjear: 12");
    expect(panel(redeemState({ available: 12 }), "en")).toContain("Available to redeem: 12");
  });
  it("sin estado de canje no se muestra la línea de disponibles", () => {
    expect(panel(state(ana()))).not.toContain("Disponibles para canjear");
  });
  it("con canjes en la cuenta, Quitar cliente queda deshabilitado con el motivo", () => {
    const html = panel(redeemState({ rewardsInOrder: 1 }));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Quitar<\/button>/);
    expect(html).toContain("Quita el canje para cambiar de cliente");
    expect(panel(redeemState({ rewardsInOrder: 1 }), "en")).toContain("Remove the reward to change the customer");
  });
  it("sin canjes, Quitar sigue habilitado y sin el motivo", () => {
    const html = panel(redeemState());
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Quitar<\/button>/);
    expect(html).not.toContain("Quita el canje para cambiar de cliente");
  });
});

describe("OrderLines: botón Canjear premio por línea", () => {
  const L1 = "55555555-5555-4555-8555-555555555555";
  const L2 = "66666666-6666-4666-8666-666666666666";
  const line = (id: string, name: string): OrderLine => ({
    id,
    product_id: "p1",
    name_snapshot: name,
    base_price_cents: 7000,
    tax_rate_bps: 1600,
    tax_kind: "rate",
    qty: 1,
    note: null,
    status: "active",
    round: null,
    sent_at: null,
    line_total_cents: 7000,
    discount_cents: 0,
    tax_cents: 966,
    void_reason: null,
    voided_at: null,
    created_at: "2026-12-01T10:00:00Z",
    modifiers: [],
  });
  const order: OrderDetail = {
    id: "o1",
    shift_id: "s1",
    kind: "takeout",
    table_id: null,
    takeout_number: 1,
    customer_name: null,
    customer_id: ana().id,
    status: "open",
    version: 3,
    gross_cents: 10500,
    discount_cents: 0,
    subtotal_cents: 0,
    tax_cents: 0,
    total_cents: 10500,
    opened_by: "m1",
    opened_at: "2026-12-01T09:00:00Z",
    cancel_reason: null,
    lines: [line(L1, "Pambazo"), line(L2, "Refresco")],
    adjustments: [],
  };
  const lines = (locale: "es" | "en" = "es", withOption = true) =>
    provide(
      h(OrderLines, {
        order,
        groupOf: new Map(),
        productOf: () => undefined,
        kitchen: null,
        busyKind: null,
        onUpdate: never,
        onRemove: never,
        onVoid: never,
        onReprint: () => {},
        printStatusOf: () => null,
        onRetryPrint: () => {},
        printBusy: false,
        redeemOptionOf: (id: string) => (withOption && id === L1 ? { itemId: L1, amountCents: 7000 } : null),
        redeemStamps: 10,
        needsManagerToRedeem: false,
        onRedeem: never,
      }),
      locale,
    );
  it("solo la línea con opción ofrece el canje, con el importe", () => {
    const html = lines();
    expect(html.match(/>Canjear premio</g)?.length).toBe(1);
    expect(html).toContain('aria-label="Canjear premio: Pambazo, gratis −$70.00"');
    expect(html).toContain("Gratis −$70.00");
    expect(lines("en")).toContain("Redeem reward");
    expect(lines("en")).toContain("Free −MX$70.00");
  });
  it("sin opción no hay botón", () => {
    expect(lines("es", false)).not.toContain("Canjear premio");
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
  it("la cuenta canjea premios: permiso reward.redeem, PIN de gerente si falta y quitar canje", () => {
    expect(page).toContain('"reward.redeem"');
    expect(account).toContain("redeemRewardAction");
    expect(account).toContain("removeRewardAction");
    expect(account).toContain('"reward.redeem"');
    expect(account).toMatch(/onRemoveReward=\{/);
    expect(account).toContain("redeemOptionFor");
    expect(account).toContain("rewardScope");
    // requestId estable por intento: el mismo en el reintento, nuevo tras un resultado definitivo.
    expect(account).toContain("createRedeemRequests");
    expect(account).toContain("settlesRedeemRequest");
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
