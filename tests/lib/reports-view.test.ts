import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { canSeeReportsLink, REPORTS_PERMISSION } from "@/lib/auth/nav-links";
import { decideRoute, REPORTS_PATH } from "@/lib/auth/routing";
import { addDays } from "@/lib/reports/periods";
import type { DailyPoint, SummaryReport } from "@/lib/reports/service";
import {
  barLayout,
  bucketAxisLabel,
  bucketLongLabel,
  CHART_MIN_WIDTH_PX,
  chartBuckets,
  chartSpacing,
  comparisonNoteKey,
  compactMoney,
  dayAxisLabel,
  formatDelta,
  hasNextPeriod,
  isEmptySummary,
  labelEvery,
  niceCeil,
  parsePeriodParams,
  periodHeading,
  periodTitle,
  reportHref,
  splitTop,
  summaryCards,
} from "@/lib/reports/view";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";
import { ORDER_ERROR_KEYS } from "@/lib/orders/errors";

const TODAY = "2026-11-18";
const ORG = "5b0c1f0e-0000-4000-8000-000000000001";

describe("ruta /reportes (decideRoute)", () => {
  const base = { pathname: REPORTS_PATH, deviceOrgId: null };
  it("sin sesión, al login", () => {
    expect(decideRoute({ ...base, hasUser: false })).toEqual({ redirect: "/login" });
  });
  it("dueño o gerente con correo: pasa (la página y la base exigen el permiso)", () => {
    expect(decideRoute({ ...base, hasUser: true })).toBeNull();
    expect(decideRoute({ ...base, pathname: "/reportes/export", hasUser: true })).toBeNull();
  });
  it("cajero y mesero con PIN vuelven a la caja; cocina, a /cocina", () => {
    const staff = { ...base, hasUser: true, staffAccount: true, staffOrgId: ORG, deviceOrgId: ORG, deviceRegistered: true };
    expect(decideRoute({ ...staff, staffRole: "cashier" })).toEqual({ redirect: "/caja" });
    expect(decideRoute({ ...staff, staffRole: "waiter" })).toEqual({ redirect: "/caja" });
    expect(decideRoute({ ...staff, staffRole: "cook" })).toEqual({ redirect: "/cocina" });
  });
  it("el enlace solo se muestra con reports.view", () => {
    expect(REPORTS_PERMISSION).toBe("reports.view");
    expect(canSeeReportsLink(["reports.view"])).toBe(true);
    expect(canSeeReportsLink(["kitchen.manage"])).toBe(false);
    expect(canSeeReportsLink([])).toBe(false);
  });
});

describe("parsePeriodParams", () => {
  it("por omisión, la semana de hoy", () => {
    expect(parsePeriodParams({}, TODAY)).toEqual({ kind: "week", anchor: TODAY });
  });
  it("semana y mes con ancla", () => {
    expect(parsePeriodParams({ p: "week", d: "2026-11-02" }, TODAY)).toEqual({ kind: "week", anchor: "2026-11-02" });
    expect(parsePeriodParams({ p: "month", d: "2026-10-15" }, TODAY)).toEqual({ kind: "month", anchor: "2026-10-15" });
  });
  it("rango libre válido", () => {
    expect(parsePeriodParams({ p: "custom", from: "2026-11-01", to: "2026-11-10" }, TODAY)).toEqual({
      kind: "custom",
      anchor: "2026-11-10",
      custom: { from: "2026-11-01", to: "2026-11-10" },
    });
  });
  it("lo inválido cae a la semana de hoy", () => {
    expect(parsePeriodParams({ p: "year", d: "2026-11-02" }, TODAY).kind).toBe("week");
    expect(parsePeriodParams({ p: "week", d: "2026-02-30" }, TODAY)).toEqual({ kind: "week", anchor: TODAY });
    expect(parsePeriodParams({ p: "week", d: ["2026-11-02", "x"] }, TODAY).anchor).toBe("2026-11-02");
    expect(parsePeriodParams({ p: "custom", from: "2026-11-10", to: "2026-11-01" }, TODAY)).toEqual({ kind: "week", anchor: TODAY });
    expect(parsePeriodParams({ p: "custom", from: "2025-01-01", to: "2026-11-01" }, TODAY).kind).toBe("week");
    expect(parsePeriodParams({ p: "custom" }, TODAY).kind).toBe("week");
  });
});

describe("reportHref / hasNextPeriod", () => {
  it("conserva negocio y sucursal", () => {
    expect(reportHref("o1", "b1", { kind: "week", anchor: "2026-11-02" })).toBe("/reportes?org=o1&branch=b1&p=week&d=2026-11-02");
    expect(reportHref("o1", null, { kind: "month", anchor: "2026-11-01" })).toBe("/reportes?org=o1&p=month&d=2026-11-01");
    expect(reportHref("o1", "b1", { kind: "custom", anchor: "x", custom: { from: "2026-11-01", to: "2026-11-07" } })).toBe(
      "/reportes?org=o1&branch=b1&p=custom&from=2026-11-01&to=2026-11-07",
    );
  });
  it("no hay siguiente cuando el periodo incluye hoy o el futuro", () => {
    expect(hasNextPeriod("2026-11-15", TODAY)).toBe(true);
    expect(hasNextPeriod("2026-11-18", TODAY)).toBe(false);
    expect(hasNextPeriod("2026-11-22", TODAY)).toBe(false);
  });
});

describe("formatDelta", () => {
  it("sube y baja con flecha en texto, además del color", () => {
    expect(formatDelta(112, 100, true, "es")).toMatchObject({ text: "▲ 12 %", direction: "up", tone: "good" });
    expect(formatDelta(112, 100, true, "en").text).toBe("▲ 12%");
    expect(formatDelta(50, 100, true, "es")).toMatchObject({ text: "▼ 50 %", direction: "down", tone: "bad" });
  });
  it("en reembolsos subir es malo; neutral no juzga", () => {
    expect(formatDelta(150, 100, false, "es").tone).toBe("bad");
    expect(formatDelta(50, 100, false, "es").tone).toBe("good");
    expect(formatDelta(150, 100, null, "es").tone).toBe("neutral");
  });
  it("sin cambio y sin base", () => {
    expect(formatDelta(100, 100, true, "es")).toMatchObject({ text: "= 0 %", direction: "flat", tone: "neutral" });
    expect(formatDelta(100.2, 100, true, "es").direction).toBe("flat");
    expect(formatDelta(100, 0, true, "es")).toMatchObject({ text: "", direction: "none" });
    expect(formatDelta(0, 0, true, "es").direction).toBe("none");
  });
  it("cambios enormes se topan", () => {
    expect(formatDelta(1_000_000, 100, true, "es").text).toBe("▲ 999+ %");
  });
});

const summary = (over: Partial<SummaryReport> = {}): SummaryReport => ({
  timezone: "America/Cancun",
  ordersCount: 0,
  grossCents: 0,
  promotionsCents: 0,
  manualDiscountCents: 0,
  rewardsCents: 0,
  rewardsCount: 0,
  discountCents: 0,
  salesCents: 0,
  taxCents: 0,
  tipsCents: 0,
  refundsCount: 0,
  refundsCents: 0,
  refundsTaxCents: 0,
  refundsTipsCents: 0,
  netSalesCents: 0,
  netTaxCents: 0,
  netTipsCents: 0,
  averageTicketCents: 0,
  cancelledCount: 0,
  byKind: { dineIn: { ordersCount: 0, salesCents: 0 }, takeout: { ordersCount: 0, salesCents: 0 } },
  ...over,
});

describe("summaryCards", () => {
  it("compara contra el periodo anterior con los importes del neto", () => {
    const cards = summaryCards(
      summary({ ordersCount: 10, netSalesCents: 112000, averageTicketCents: 11200, refundsCents: 3000 }),
      summary({ ordersCount: 10, netSalesCents: 100000, averageTicketCents: 10000, refundsCents: 1000 }),
      "es",
    );
    expect(cards.map((c) => c.key)).toEqual(["net", "orders", "average", "tax", "tips", "discounts", "refunds"]);
    const by = Object.fromEntries(cards.map((c) => [c.key, c]));
    expect(by.net.delta.text).toBe("▲ 12 %");
    expect(by.orders.delta.direction).toBe("flat");
    expect(by.orders.money).toBe(false);
    expect(by.refunds.delta).toMatchObject({ text: "▲ 200 %", tone: "bad" });
    expect(by.tax.delta.direction).toBe("none");
  });
  it("periodo vacío: sin base, sin errores", () => {
    const cards = summaryCards(summary(), summary(), "es");
    expect(cards.every((c) => c.delta.direction === "none")).toBe(true);
    expect(isEmptySummary(summary())).toBe(true);
    expect(isEmptySummary(summary({ ordersCount: 1 }))).toBe(false);
    expect(isEmptySummary(summary({ refundsCount: 1 }))).toBe(false);
  });
});

describe("barLayout (escala de la gráfica)", () => {
  it("niceCeil redondea a 1, 2, 5 por potencia de diez", () => {
    expect([0, -5, 1, 3, 7, 12, 23, 51, 99900].map(niceCeil)).toEqual([0, 0, 1, 5, 10, 20, 50, 100, 100000]);
  });

  it("días en cero miden cero; el mayor llega cerca del tope", () => {
    const l = barLayout([0, 50000, 0, 25000, 0, 0, 100000]);
    expect(l.zeroPct).toBe(0);
    expect(l.bars.map((b) => b.heightPct)).toEqual([0, 50, 0, 25, 0, 0, 100]);
    expect(l.bars.every((b) => b.bottomPct === 0 && !b.negative)).toBe(true);
    expect(l.ticks.map((t) => t.value)).toEqual([0, 50000, 100000]);
    expect(l.ticks.map((t) => t.pct)).toEqual([0, 50, 100]);
  });

  it("la escala siempre parte de cero: la proporción es fiel, no relativa al mínimo", () => {
    const l = barLayout([90000, 100000]);
    expect(l.bars[0].heightPct).toBe(90);
    expect(l.bars[1].heightPct).toBe(100);
  });

  it("todo en cero: sin barras y sin dividir entre cero", () => {
    const l = barLayout([0, 0, 0]);
    expect(l.bars.every((b) => b.heightPct === 0)).toBe(true);
    expect(l.ticks).toEqual([{ value: 0, pct: 0 }]);
    expect(barLayout([]).bars).toEqual([]);
  });

  it("un día con poca venta sigue visible", () => {
    const l = barLayout([1, 1_000_000]);
    expect(l.bars[0].heightPct).toBeGreaterThanOrEqual(1.5);
  });

  it("día con reembolsos mayores que las ventas baja de la línea del cero", () => {
    const l = barLayout([100000, -50000]);
    expect(l.zeroPct).toBeCloseTo(33.333, 2);
    expect(l.bars[1].negative).toBe(true);
    expect(l.bars[1].bottomPct + l.bars[1].heightPct).toBeCloseTo(l.zeroPct, 5);
    expect(l.bars[1].bottomPct).toBeGreaterThanOrEqual(0);
    expect(l.ticks.some((t) => t.value === -50000)).toBe(true);
  });
});

describe("gráfica con rangos largos (no se desborda a 320 px)", () => {
  const days = (from: string, n: number): DailyPoint[] =>
    Array.from({ length: n }, (_, i) => ({
      date: addDays(from, i),
      ordersCount: 1,
      salesCents: 100 + i,
      taxCents: 0,
      discountCents: 0,
      tipsCents: 0,
      refundsCents: 0,
      refundsTaxCents: 0,
      refundsTipsCents: 0,
      netSalesCents: 100 + i,
      netTaxCents: 0,
    }));
  const total = (rows: { netSalesCents: number }[]) => rows.reduce((s, r) => s + r.netSalesCents, 0);

  it("hasta 62 días: un día por barra", () => {
    for (const n of [1, 7, 31, 62]) {
      const r = chartBuckets(days("2026-11-01", n));
      expect(r.granularity).toBe("day");
      expect(r.buckets).toHaveLength(n);
    }
  });
  it("de 63 a 186 días: por semana (lunes a domingo, recortada al periodo); conserva las sumas", () => {
    const rows = days("2026-11-04", 100); // miércoles
    const r = chartBuckets(rows);
    expect(r.granularity).toBe("week");
    expect(r.buckets[0]).toMatchObject({ key: "2026-11-02", from: "2026-11-04", to: "2026-11-08" });
    expect(r.buckets[1]).toMatchObject({ key: "2026-11-09", from: "2026-11-09", to: "2026-11-15" });
    expect(r.buckets.length).toBeLessThanOrEqual(16);
    expect(total(r.buckets)).toBe(total(rows));
    expect(r.buckets.reduce((s, b) => s + b.ordersCount, 0)).toBe(100);
  });
  it("366 días: por mes, a lo más 13 barras", () => {
    const rows = days("2025-11-18", 366);
    const r = chartBuckets(rows);
    expect(r.granularity).toBe("month");
    expect(r.buckets.length).toBeLessThanOrEqual(13);
    expect(r.buckets[0]).toMatchObject({ key: "2025-11", from: "2025-11-18", to: "2025-11-30" });
    expect(total(r.buckets)).toBe(total(rows));
  });
  it("toda cantidad posible de barras cabe en 256 px útiles (320 − márgenes) con ≥ 2 px por barra", () => {
    for (const n of [1, 7, 31, 62, 63, 120, 186, 187, 366]) {
      const count = chartBuckets(days("2026-01-01", n)).buckets.length;
      const { gapPx } = chartSpacing(count);
      expect(count * 2 + (count - 1) * gapPx, `n=${n}`).toBeLessThanOrEqual(CHART_MIN_WIDTH_PX);
    }
    expect(chartSpacing(31).gapPx).toBe(4);
    expect(chartSpacing(32)).toMatchObject({ gapPx: 0, gapClass: "gap-0" });
  });
  it("etiquetas claras por semana y por mes", () => {
    const week = { key: "2026-11-16", from: "2026-11-16", to: "2026-11-22", netSalesCents: 0, ordersCount: 0 };
    expect(bucketLongLabel(week, "week", "es")).toBe("16–22 de nov");
    expect(bucketAxisLabel(week, "week", 14, "es")).toBe("16");
    const month = { key: "2026-11", from: "2026-11-01", to: "2026-11-30", netSalesCents: 0, ordersCount: 0 };
    expect(bucketLongLabel(month, "month", "es")).toBe("noviembre de 2026");
    expect(bucketAxisLabel(month, "month", 12, "es")).toBe("nov");
    expect(bucketAxisLabel(month, "month", 12, "en")).toBe("Nov");
  });
  it("textos de la gráfica agrupada en es y en", () => {
    for (const m of [es, en]) {
      const d = m.reportes.daily as Record<string, string>;
      for (const s of ["Week", "Month"]) {
        for (const k of ["per", "grouped", "chart", "date"]) expect(typeof d[`${k}${s}`], `${k}${s}`).toBe("string");
      }
    }
  });
  it("la gráfica usa la agrupación y la separación de la lógica (sin gap fijo)", () => {
    const src = readFileSync(path.resolve(__dirname, "../../src/app/reportes/_components/DailyChart.tsx"), "utf8");
    expect(src).toContain("chartBuckets(");
    expect(src).toContain("chartSpacing(");
    expect(src).not.toMatch(/\bgap-1\b/);
  });
});

describe("etiquetas", () => {
  it("el eje no se llena: a lo más ~8 etiquetas", () => {
    expect(labelEvery(7)).toBe(1);
    expect(labelEvery(8)).toBe(1);
    expect(labelEvery(31)).toBe(4);
    expect(Math.ceil(366 / labelEvery(366))).toBeLessThanOrEqual(8);
  });
  it("semana con día de la semana; periodos largos solo el día", () => {
    expect(dayAxisLabel("2026-11-02", 7, "es")).toBe("lun 2");
    expect(dayAxisLabel("2026-11-02", 7, "en")).toBe("Mon 2");
    expect(dayAxisLabel("2026-11-02", 30, "es")).toBe("2");
  });
  it("título del periodo", () => {
    expect(periodTitle("month", "2026-11-01", "2026-11-30", "es").toLowerCase()).toContain("noviembre");
    expect(periodTitle("week", "2026-11-02", "2026-11-08", "es")).toMatch(/2.*8.*nov.*2026/);
    expect(periodTitle("week", "2026-11-02", "2026-11-02", "en")).toContain("Nov");
  });
  it("título sin mayúsculas indebidas ('De Nov De'): solo la primera letra del encabezado", () => {
    expect(periodTitle("week", "2026-11-16", "2026-11-22", "es")).toBe("16–22 de nov de 2026");
    expect(periodTitle("month", "2026-11-01", "2026-11-30", "es")).toBe("noviembre de 2026");
    expect(periodHeading("week", "2026-11-16", "2026-11-22", "es")).toBe("16–22 de nov de 2026");
    expect(periodHeading("month", "2026-11-01", "2026-11-30", "es")).toBe("Noviembre de 2026");
    expect(periodHeading("month", "2026-11-01", "2026-11-30", "en")).toBe("November 2026");
    expect(periodHeading("week", "2026-11-16", "2026-11-22", "en")).toMatch(/^Nov 16\s?–\s?22, 2026$/);
  });
  it("el encabezado no usa la clase CSS `capitalize` (pondría 'De Nov De')", () => {
    const src = readFileSync(path.resolve(__dirname, "../../src/app/reportes/_components/PeriodBar.tsx"), "utf8");
    expect(src).not.toMatch(/\bcapitalize\b/);
  });
  it("importe corto no pierde el signo ni truena en cero", () => {
    expect(compactMoney(0, "es")).toMatch(/0/);
    expect(compactMoney(-150000, "en")).toContain("-");
  });
  it("top N con el resto aparte", () => {
    const { top, rest } = splitTop([1, 2, 3, 4, 5], 3);
    expect(top).toEqual([1, 2, 3]);
    expect(rest).toEqual([4, 5]);
    expect(splitTop([1], 10)).toEqual({ top: [1], rest: [] });
  });
});

describe("comparación del periodo en curso", () => {
  it("rótulo: mismo tramo del periodo anterior solo cuando el periodo sigue en curso", () => {
    expect(comparisonNoteKey("week", true)).toBe("partial.week");
    expect(comparisonNoteKey("month", true)).toBe("partial.month");
    expect(comparisonNoteKey("custom", true)).toBe("partial.custom");
    expect(comparisonNoteKey("week", false)).toBeNull();
  });
  it("los rótulos existen en es y en", () => {
    for (const m of [es, en]) {
      const s = m.reportes.summary as unknown as { partial: Record<string, string> } & Record<string, unknown>;
      for (const k of ["week", "month", "custom"]) expect(typeof s.partial[k], k).toBe("string");
      for (const k of ["upPartial", "downPartial", "flatPartial"]) expect(typeof s[k], k).toBe("string");
    }
    expect(es.reportes.summary.partial.week).toBe("Comparado con el mismo tramo de la semana anterior");
  });
});

describe("productos y categorías: antes de reembolsos (G4)", () => {
  it("nota en es y en, y la pantalla la muestra en ambos bloques", () => {
    expect(es.reportes.products.note).toBe(
      "Antes de reembolsos; los reembolsos se descuentan por monto, no por producto.",
    );
    expect(en.reportes.products.note).toBe("Before refunds; refunds are taken off by amount, not by product.");
    const src = readFileSync(path.resolve(__dirname, "../../src/app/reportes/_components/Breakdown.tsx"), "utf8");
    expect(src).toContain('t("note")'); // bloque de productos
    expect(src).toContain('t("categories.note")');
    expect(es.reportes.categories.note).toBe(es.reportes.products.note);
    expect(en.reportes.categories.note).toBe(en.reportes.products.note);
  });
});

describe("mensajes de /reportes", () => {
  it("cada error de la capa de cuentas tiene texto en es y en", () => {
    for (const m of [es, en]) {
      const errors = m.reportes.errors as Record<string, string>;
      for (const key of ORDER_ERROR_KEYS) expect(typeof errors[key], key).toBe("string");
    }
  });
});
