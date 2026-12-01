import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";
import DailyChart from "@/app/reportes/_components/DailyChart";
import NavSelect from "@/app/reportes/_components/NavSelect";
import PeriodBar from "@/app/reportes/_components/PeriodBar";
import SeriesExplorer from "@/app/reportes/_components/SeriesExplorer";
import SummaryCards from "@/app/reportes/_components/SummaryCards";
import { SERIES_KEYS } from "@/lib/reports/series";
import { StaffBlock } from "@/app/reportes/_components/Breakdown";
import type { DailyPoint, StaffRow, SummaryReport } from "@/lib/reports/service";

const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/reportes",
  useSearchParams: () => new URLSearchParams(nav.search),
}));

beforeEach(() => {
  nav.search = "";
});

const render = (el: unknown, props: Record<string, unknown>, locale: "es" | "en" = "es") =>
  renderToString(
    h(NextIntlClientProvider, { locale, messages: locale === "es" ? es : en, children: h(el as never, props) }),
  );

const summary = (over: Partial<SummaryReport> = {}): SummaryReport =>
  ({
    timezone: "America/Mexico_City",
    ordersCount: 5,
    grossCents: 16000,
    promotionsCents: 0,
    manualDiscountCents: 500,
    discountCents: 500,
    salesCents: 15001,
    taxCents: 2069,
    tipsCents: 1500,
    refundsCount: 2,
    refundsCents: 6000,
    refundsTaxCents: 0,
    refundsTipsCents: 100,
    netSalesCents: 9001,
    netTaxCents: 2069,
    netTipsCents: 1400,
    averageTicketCents: 3000,
    cancelledCount: 0,
    byKind: { dineIn: { ordersCount: 3, salesCents: 9000 }, takeout: { ordersCount: 2, salesCents: 6001 } },
    ...over,
  }) as unknown as SummaryReport;

const day = (date: string, over: Partial<DailyPoint> = {}): DailyPoint => ({
  date,
  ordersCount: 0,
  salesCents: 0,
  taxCents: 0,
  discountCents: 0,
  tipsCents: 0,
  refundsCents: 0,
  refundsTaxCents: 0,
  refundsTipsCents: 0,
  netSalesCents: 0,
  netTaxCents: 0,
  ...over,
});
const DAILY = [
  day("2026-11-02", { ordersCount: 3, salesCents: 10000, netSalesCents: 10000, tipsCents: 1200 }),
  day("2026-11-03"),
  day("2026-11-04", { ordersCount: 2, salesCents: 5001, netSalesCents: 3001, refundsCents: 2000 }),
];

describe("SummaryCards seleccionables", () => {
  const html = render(SummaryCards, {
    summary: summary(),
    previous: summary({ netSalesCents: 4000 }),
    kind: "week",
    partial: false,
    selected: "orders",
    onSelect: () => {},
  });

  it("siete botones con aria-pressed; solo la serie elegida está en true", () => {
    const buttons = [...html.matchAll(/<button\b[^>]*aria-pressed="(true|false)"[^>]*>/g)];
    expect(buttons).toHaveLength(SERIES_KEYS.length);
    expect(buttons.filter((b) => b[1] === "true")).toHaveLength(1);
    expect(buttons[1][0]).toContain('aria-pressed="true"'); // orders es la segunda
    for (const b of buttons) expect(b[0]).toContain('type="button"');
  });

  it("cada botón mide al menos 44 px y no usa colores sueltos ni sombras", () => {
    const classes = [...html.matchAll(/<button\b[^>]*class="([^"]*)"/g)].map((m) => m[1]);
    for (const c of classes) {
      expect(c).toMatch(/min-h-11/);
      expect(c).not.toMatch(/(?<![\w-])shadow-(?!\[inset_)/);
    }
  });

  it("sigue la comparación en texto (flecha, porcentaje y frase para lectores) y la nota", () => {
    expect(html).toContain("▲");
    expect(html).toContain("Subió");
    expect(html).toContain("Antes: ");
    expect(html).toContain("Ventas netas: lo cobrado");
  });

  it("los números van como CountUp: el valor final queda en texto", () => {
    expect(html).toContain("$90.01");
  });

  it("explica qué hacer con las tarjetas", () => {
    expect(html).toContain(es.reportes.summary.hint);
  });

  it("sin periodo anterior no hay comparación pero sí botones", () => {
    const out = render(SummaryCards, { summary: summary(), previous: null, kind: "week", partial: false, selected: "net", onSelect: () => {} });
    expect(out).not.toContain("▲");
    expect(out.match(/aria-pressed/g)).toHaveLength(7);
  });
});

describe("DailyChart interactiva", () => {
  it("cambia de serie: título, etiqueta y tabla hablan de la serie elegida", () => {
    const net = render(DailyChart, { rows: DAILY, series: "net" });
    const orders = render(DailyChart, { rows: DAILY, series: "orders" });
    expect(net).toContain("Ventas netas por día");
    expect(orders).toContain("Cuentas por día");
    expect(orders).toContain("Total del periodo: 5");
    expect(net).toContain("Total del periodo: $130.01");
  });

  it("el área de la gráfica es un grupo con foco por teclado y un aviso con el valor", () => {
    const html = render(DailyChart, { rows: DAILY, series: "net" });
    expect(html).toMatch(/<div[^>]*role="group"[^>]*tabindex="0"/);
    expect(html).toMatch(/aria-roledescription/);
    expect(html).toMatch(/<p[^>]*role="status"[^>]*>/);
    expect(html).toContain(es.reportes.daily.readoutHint);
    // Ya no es una imagen opaca: el contenido interactivo no puede ir dentro de role="img".
    expect(html).not.toContain('role="img"');
  });

  it("la tabla alternativa trae fecha, ventas netas, cuentas y la serie elegida", () => {
    const html = render(DailyChart, { rows: DAILY, series: "tips" });
    const table = html.slice(html.indexOf("<table"));
    expect(table).toContain("Ventas netas");
    expect(table).toContain("Cuentas");
    expect(table).toContain("Propinas");
    expect(table).toContain("$12.00");
  });

  it("con la serie por omisión no repite columnas", () => {
    const html = render(DailyChart, { rows: DAILY, series: "net" });
    const table = html.slice(html.indexOf("<table"));
    expect(table.match(/<th scope="col"/g)).toHaveLength(3);
  });

  it("serie en cero o con negativos se pinta sin romperse", () => {
    const rows = [day("2026-11-02", { refundsCents: 500, netSalesCents: -500 }), day("2026-11-03")];
    for (const series of SERIES_KEYS) {
      const html = render(DailyChart, { rows, series });
      expect(html).not.toContain("NaN");
      expect(html).not.toContain("Infinity");
    }
  });

  it("en inglés usa los textos en inglés", () => {
    const html = render(DailyChart, { rows: DAILY, series: "orders" }, "en");
    expect(html).toContain("Accounts per day");
  });
});

describe("SeriesExplorer", () => {
  const props = {
    summary: summary(),
    previous: summary(),
    kind: "week",
    partial: false,
    daily: DAILY,
    initialSeries: "average",
    sectionError: "No pudimos cargar esta sección.",
  };

  it("arranca con la serie de la URL y gráfica y tarjetas de acuerdo", () => {
    const html = render(SeriesExplorer, props);
    expect(html).toMatch(/aria-pressed="true"[^>]*>(?:(?!<button)[\s\S])*Ticket promedio/);
    expect(html).toContain("Ticket promedio por día");
  });

  it("si la gráfica no cargó muestra el aviso en su lugar", () => {
    const html = render(SeriesExplorer, { ...props, daily: null });
    expect(html).toContain("No pudimos cargar esta sección.");
    expect(html).not.toContain("<table");
    expect(html.match(/aria-pressed/g)).toHaveLength(7);
  });

  it("guarda la selección en la URL con la API nativa del historial (sin recargar)", () => {
    const src = readFileSync("src/app/reportes/_components/SeriesExplorer.tsx", "utf8");
    expect(src).toContain("history.replaceState");
    expect(src).toContain("hrefWithSeries");
  });
});

describe("filtros como menús desplegables nativos", () => {
  const options = [
    { href: "/reportes?org=o&branch=b1", label: "Centro" },
    { href: "/reportes?org=o&branch=b2", label: "Norte" },
  ];

  it("NavSelect es un select nativo con etiqueta visible, 44 px y la opción actual", () => {
    const html = render(NavSelect, { label: "Sucursal", options, value: options[1].href });
    expect(html).toMatch(/<label[^>]*>[\s\S]*Sucursal[\s\S]*<select/);
    expect(html).toContain("<select");
    expect(html).toMatch(/<option[^>]*selected[^>]*>Norte<\/option>|<option[^>]*value="[^"]*b2"[^>]*selected/);
    expect(html).toMatch(/<select[^>]*class="[^"]*min-h-11/);
  });

  it("navega solo al confirmar: botón Ir de 44 px (es/en) o Enter, nunca al cambiar con flechas", () => {
    const html = render(NavSelect, { label: "Sucursal", options, value: options[0].href });
    expect(html).toMatch(/<form\b/);
    const go = html.match(/<button\b[^>]*type="submit"[^>]*>[\s\S]*?<\/button>/)![0];
    expect(go).toContain(">Ir<");
    expect(go).toMatch(/min-h-11/);
    expect(go).toContain('aria-label="Ir: Sucursal"');
    const goEn = render(NavSelect, { label: "Branch", options, value: options[0].href }, "en");
    expect(goEn).toMatch(/<button\b[^>]*type="submit"[^>]*aria-label="Go: Branch"[^>]*>Go<\/button>|<button\b[^>]*aria-label="Go: Branch"[^>]*type="submit"[^>]*>Go<\/button>/);
    const src = readFileSync("src/app/reportes/_components/NavSelect.tsx", "utf8");
    // El cambio de opción solo actualiza la elección; la navegación vive en el envío y en Enter.
    const onChange = src.match(/onChange=\{([^}]*)\}/)![1];
    expect(onChange).not.toMatch(/router|push|navigate|go\(/);
    expect(src).toMatch(/key === "Enter"/);
    expect(src).toContain("onSubmit");
  });

  it("conserva la serie elegida (?s=) en el destino", () => {
    nav.search = "s=orders";
    const html = render(NavSelect, { label: "Sucursal", options, value: options[0].href });
    expect(html).toContain('value="/reportes?org=o&amp;branch=b2&amp;s=orders"');
  });

  const period = {
    fromDate: "2026-11-02",
    toDate: "2026-11-08",
    previous: { fromDate: "2026-10-26", toDate: "2026-11-01" },
  };
  const bar = (over: Record<string, unknown> = {}) =>
    render(PeriodBar, {
      orgId: "o1",
      branchId: "b1",
      params: { kind: "week", anchor: "2026-11-02" },
      period,
      today: "2026-11-18",
      timezone: "America/Mexico_City",
      ...over,
    });

  it("el periodo (Semana, Mes, Rango) es un menú desplegable, no tres botones", () => {
    const html = bar();
    expect(html).toContain("<select");
    for (const label of ["Semana", "Mes", "Rango"]) expect(html).toContain(`>${label}</option>`);
    expect(html).toMatch(/<option[^>]*selected[^>]*>Semana<\/option>|<option[^>]*value="[^"]*p=week[^"]*"[^>]*selected/);
  });

  it("anterior y siguiente siguen siendo enlaces y el rango libre sigue con su formulario", () => {
    const html = bar({ params: { kind: "custom", anchor: "2026-11-08", custom: { from: "2026-11-02", to: "2026-11-08" } } });
    expect(html).toContain('rel="prev"');
    expect(html).toContain('rel="next"');
    expect(html).toContain('type="date"');
    expect(html).toContain('action="/reportes"');
  });

  it("conserva la serie en los enlaces anterior y siguiente", () => {
    nav.search = "s=tips";
    const html = bar();
    expect(html).toMatch(/href="[^"]*s=tips[^"]*"[^>]*rel="prev"|rel="prev"[^>]*href="[^"]*s=tips/);
  });
});

describe("StaffBlock: canjes por empleado", () => {
  const staff = (over: Partial<StaffRow> = {}): StaffRow => ({
    membershipId: "m1",
    displayName: "Pepe",
    role: "cashier",
    openedCount: 2,
    openedSalesCents: 14000,
    closedCount: 1,
    closedSalesCents: 7000,
    closedTipsCents: 0,
    rewardsCount: 0,
    rewardsCents: 0,
    ...over,
  });
  it("con canjes muestra Canjes: {count} · {amount} (es y en)", () => {
    const rows = [staff({ rewardsCount: 2, rewardsCents: 14000 })];
    expect(render(StaffBlock, { rows })).toContain("Canjes: 2 · $140.00");
    expect(render(StaffBlock, { rows }, "en")).toContain("Rewards: 2 · MX$140.00");
  });
  it("sin canjes no muestra la línea", () => {
    expect(render(StaffBlock, { rows: [staff()] })).not.toContain("Canjes");
    expect(render(StaffBlock, { rows: [staff()] }, "en")).not.toContain("Rewards");
  });
});

describe("i18n del reporte interactivo", () => {
  it("es y en traen los textos nuevos", () => {
    for (const m of [es, en]) {
      expect(typeof m.reportes.summary.hint).toBe("string");
      expect(typeof m.reportes.daily.readoutHint).toBe("string");
      expect(typeof m.reportes.daily.perDay).toBe("string");
      expect(typeof m.reportes.branchLabel).toBe("string");
    }
  });
});
