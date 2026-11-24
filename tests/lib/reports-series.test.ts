import { describe, expect, it } from "vitest";
import { addDays } from "@/lib/reports/periods";
import {
  DEFAULT_SERIES,
  formatSeriesValue,
  hrefWithSeries,
  indexAtPosition,
  isMoneySeries,
  isSeriesKey,
  parseSeries,
  SERIES_KEYS,
  seriesBuckets,
  seriesFor,
  seriesTotal,
  stepIndex,
  type SeriesKey,
} from "@/lib/reports/series";
import type { DailyPoint } from "@/lib/reports/service";
import { barLayout, reportHref, summaryCards } from "@/lib/reports/view";
import type { SummaryReport } from "@/lib/reports/service";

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

const DAILY: DailyPoint[] = [
  day("2026-11-02", { ordersCount: 3, salesCents: 10000, taxCents: 1379, discountCents: 500, tipsCents: 1200, refundsCents: 0, refundsTipsCents: 0, netSalesCents: 10000, netTaxCents: 1379 }),
  day("2026-11-03"),
  day("2026-11-04", { ordersCount: 2, salesCents: 5001, taxCents: 690, discountCents: 0, tipsCents: 300, refundsCents: 2000, refundsTaxCents: 276, refundsTipsCents: 100, netSalesCents: 3001, netTaxCents: 414 }),
  day("2026-11-05", { ordersCount: 0, salesCents: 0, refundsCents: 4000, refundsTaxCents: 552, netSalesCents: -4000, netTaxCents: -552 }),
];

describe("claves y parámetro ?s=", () => {
  it("son siete y net es la de entrada", () => {
    expect([...SERIES_KEYS]).toEqual(["net", "orders", "average", "tax", "tips", "discounts", "refunds"]);
    expect(DEFAULT_SERIES).toBe("net");
  });

  it("las tarjetas del resumen salen en el mismo orden que las series", () => {
    const zero = { ordersCount: 0, netSalesCents: 0, averageTicketCents: 0, netTaxCents: 0, netTipsCents: 0, discountCents: 0, refundsCents: 0 } as SummaryReport;
    expect(summaryCards(zero, null, "es").map((c) => c.key)).toEqual([...SERIES_KEYS]);
  });

  it("parseSeries acepta solo claves válidas; lo demás cae a net", () => {
    for (const k of SERIES_KEYS) expect(parseSeries(k)).toBe(k);
    expect(parseSeries(["tips", "net"])).toBe("tips");
    for (const bad of [undefined, "", "NET", "ventas", "net;drop", "__proto__", "constructor", "toString"]) {
      expect(parseSeries(bad)).toBe("net");
    }
    expect(isSeriesKey("average")).toBe(true);
    expect(isSeriesKey("toString")).toBe(false);
    expect(isSeriesKey(3)).toBe(false);
  });

  it("hrefWithSeries pone ?s= conservando lo demás, sin duplicarlo", () => {
    expect(hrefWithSeries("/reportes?org=a&p=week", "orders")).toBe("/reportes?org=a&p=week&s=orders");
    expect(hrefWithSeries("/reportes?org=a&s=tips&p=week", "orders")).toBe("/reportes?org=a&s=orders&p=week");
    expect(hrefWithSeries("/reportes", "net")).toBe("/reportes?s=net");
    expect(hrefWithSeries("/reportes?s=tips", null)).toBe("/reportes");
    expect(hrefWithSeries("/reportes?x=1", null)).toBe("/reportes?x=1");
  });

  it("reportHref lleva la serie solo si se pide", () => {
    const params = { kind: "week", anchor: "2026-11-02" } as const;
    expect(reportHref("o1", "b1", params)).not.toContain("s=");
    expect(reportHref("o1", "b1", params, "/reportes", "orders")).toBe("/reportes?org=o1&branch=b1&p=week&d=2026-11-02&s=orders");
    expect(reportHref("o1", null, params, "/reportes", "net")).toContain("&s=net");
  });
});

describe("seriesFor", () => {
  const values = (key: SeriesKey) => seriesFor(DAILY, key).map((p) => p.value);

  it("conserva fechas y orden de los días", () => {
    expect(seriesFor(DAILY, "net").map((p) => p.date)).toEqual(DAILY.map((d) => d.date));
    expect(seriesFor([], "net")).toEqual([]);
  });

  it("net: ventas netas del día (puede ser negativo)", () => {
    expect(values("net")).toEqual([10000, 0, 3001, -4000]);
  });

  it("orders: cuentas cobradas", () => {
    expect(values("orders")).toEqual([3, 0, 2, 0]);
  });

  it("average: ventas / cuentas por día, 0 sin cuentas, redondeado como la base", () => {
    // 10000/3 = 3333.33 -> 3333; 5001/2 = 2500.5 -> 2501 (mismo (v + n/2)/n entero que la base)
    expect(values("average")).toEqual([3333, 0, 2501, 0]);
  });

  it("tax, tips, discounts, refunds", () => {
    // IVA neto del día: el cobrado menos el reembolsado (igual que la tarjeta de IVA del resumen).
    expect(values("tax")).toEqual([1379, 0, 414, -552]);
    expect(values("tips")).toEqual([1200, 0, 200, 0]); // propina neta: cobrada − reembolsada
    expect(values("discounts")).toEqual([500, 0, 0, 0]);
    expect(values("refunds")).toEqual([0, 0, 2000, 4000]);
  });

  it("todo valor es un entero finito", () => {
    for (const k of SERIES_KEYS) for (const v of values(k)) expect(Number.isInteger(v)).toBe(true);
  });

  it("solo el conteo no es dinero", () => {
    expect(SERIES_KEYS.filter((k) => !isMoneySeries(k))).toEqual(["orders"]);
  });
});

describe("seriesTotal y seriesBuckets", () => {
  it("el total del periodo: suma de días, y el ticket promedio sale de las sumas (no promedio de promedios)", () => {
    expect(seriesTotal(DAILY, "net")).toBe(9001);
    expect(seriesTotal(DAILY, "orders")).toBe(5);
    expect(seriesTotal(DAILY, "average")).toBe(Math.floor((15001 + 2) / 5)); // (15001 + 5/2) / 5 en enteros
    expect(seriesTotal([], "average")).toBe(0);
    // Con reembolsos, el total del IVA es el neto: el mismo número que la tarjeta (net_tax_cents).
    const cobrado = DAILY.reduce((s, d) => s + d.taxCents, 0);
    const reembolsado = DAILY.reduce((s, d) => s + d.refundsTaxCents, 0);
    expect(seriesTotal(DAILY, "tax")).toBe(cobrado - reembolsado);
    expect(seriesTotal(DAILY, "tax")).toBe(1241);
  });

  it("hasta 62 días va día por día con el valor de la serie", () => {
    const { granularity, buckets } = seriesBuckets(DAILY, "orders");
    expect(granularity).toBe("day");
    expect(buckets.map((b) => b.value)).toEqual([3, 0, 2, 0]);
    expect(buckets[0].from).toBe("2026-11-02");
  });

  function longPeriod(days: number): DailyPoint[] {
    return Array.from({ length: days }, (_, i) =>
      day(addDays("2026-01-05", i), { ordersCount: 2, salesCents: 1001, netSalesCents: 1001, tipsCents: 100, refundsTipsCents: 10, taxCents: 138, refundsTaxCents: 14, netTaxCents: 124 }),
    );
  }

  it("en periodos largos (semanas y meses) las sumas se conservan en cada serie aditiva", () => {
    for (const days of [90, 200]) {
      const rows = longPeriod(days);
      for (const key of ["net", "orders", "tax", "tips", "discounts", "refunds"] as const) {
        const { buckets } = seriesBuckets(rows, key);
        expect(buckets.reduce((s, b) => s + b.value, 0)).toBe(seriesTotal(rows, key));
      }
    }
    expect(seriesBuckets(longPeriod(90), "net").granularity).toBe("week");
    expect(seriesBuckets(longPeriod(200), "net").granularity).toBe("month");
  });

  it("el ticket promedio de una semana o mes sale de sus sumas", () => {
    const rows = longPeriod(90);
    const { buckets } = seriesBuckets(rows, "average");
    // Cada día: 1001 / 2 = 500.5 -> 501; la semana completa: 7007 / 14 = 500.5 -> 501
    for (const b of buckets) expect(b.value).toBe(501);
  });
});

describe("escala de la gráfica por serie (ceros y negativos)", () => {
  const SCENARIOS: Record<string, DailyPoint[]> = {
    vacío: [],
    "todo en cero": [day("2026-11-02"), day("2026-11-03")],
    "con negativos": DAILY,
    "un solo día": [day("2026-11-02", { ordersCount: 1, salesCents: 100, netSalesCents: 100 })],
  };
  for (const [name, rows] of Object.entries(SCENARIOS)) {
    it(`${name}: siempre parte del cero, sin NaN ni barras fuera de 0–100`, () => {
      for (const key of SERIES_KEYS) {
        const values = seriesBuckets(rows, key).buckets.map((b) => b.value);
        const l = barLayout(values);
        expect(l.bars).toHaveLength(values.length);
        expect(l.ticks.some((t) => t.value === 0)).toBe(true);
        for (const b of l.bars) {
          for (const n of [b.bottomPct, b.heightPct]) {
            expect(Number.isFinite(n)).toBe(true);
          }
          expect(b.bottomPct).toBeGreaterThanOrEqual(-1e-9);
          expect(b.bottomPct + b.heightPct).toBeLessThanOrEqual(100 + 1e-9);
        }
        values.forEach((v, i) => {
          if (v === 0) expect(l.bars[i].heightPct).toBe(0);
          if (v < 0) expect(l.bars[i].negative).toBe(true);
          if (v > 0) expect(l.bars[i].negative).toBe(false);
        });
      }
    });
  }
});

describe("formatSeriesValue", () => {
  it("dinero con signo de pesos y cuentas como entero", () => {
    expect(formatSeriesValue(123456, "net", "es")).toBe("$1,234.56");
    expect(formatSeriesValue(-4000, "net", "en")).toBe("-MX$40.00");
    expect(formatSeriesValue(7, "orders", "es")).toBe("7");
  });
});

describe("interacción con la gráfica (puro)", () => {
  it("indexAtPosition: la barra bajo el puntero, sin salirse de rango", () => {
    expect(indexAtPosition(0, 100, 4)).toBe(0);
    expect(indexAtPosition(24.9, 100, 4)).toBe(0);
    expect(indexAtPosition(25, 100, 4)).toBe(1);
    expect(indexAtPosition(99.9, 100, 4)).toBe(3);
    expect(indexAtPosition(100, 100, 4)).toBe(3);
    expect(indexAtPosition(-30, 100, 4)).toBe(0);
    expect(indexAtPosition(500, 100, 4)).toBe(3);
  });

  it("indexAtPosition con datos inválidos devuelve null", () => {
    expect(indexAtPosition(10, 0, 4)).toBeNull();
    expect(indexAtPosition(10, 100, 0)).toBeNull();
    expect(indexAtPosition(Number.NaN, 100, 4)).toBeNull();
  });

  it("stepIndex: flechas, inicio y fin, sin salirse", () => {
    expect(stepIndex(null, "right", 5)).toBe(0);
    expect(stepIndex(null, "left", 5)).toBe(4);
    expect(stepIndex(1, "right", 5)).toBe(2);
    expect(stepIndex(4, "right", 5)).toBe(4);
    expect(stepIndex(0, "left", 5)).toBe(0);
    expect(stepIndex(3, "home", 5)).toBe(0);
    expect(stepIndex(1, "end", 5)).toBe(4);
    expect(stepIndex(2, "right", 0)).toBeNull();
  });
});

describe("líneas de referencia con conteos pequeños", () => {
  it("cada línea está en la altura de su valor, sin repetir valores", () => {
    for (const values of [[1, 0, 1], [5, 3, 0], [3], [2, 7, 1], [1_000_000, 3]]) {
      const l = barLayout(values);
      const top = Math.max(...l.ticks.map((t) => t.value));
      const seen = new Set<number>();
      for (const t of l.ticks) {
        expect(seen.has(t.value)).toBe(false);
        seen.add(t.value);
        expect(Number.isInteger(t.value)).toBe(true);
        expect(t.pct).toBeCloseTo(l.zeroPct + (t.value / (top - Math.min(0, ...l.ticks.map((x) => x.value)))) * 100, 6);
      }
    }
  });
});
