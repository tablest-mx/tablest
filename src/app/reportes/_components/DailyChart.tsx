"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "@/components/ui/cn";
import { formatCents } from "@/lib/catalog/money";
import {
  compactValue,
  formatSeriesValue,
  indexAtPosition,
  seriesBuckets,
  seriesTotal,
  stepIndex,
  type SeriesKey,
} from "@/lib/reports/series";
import type { DailyPoint } from "@/lib/reports/service";
import {
  barLayout,
  bucketAxisLabel,
  bucketLongLabel,
  chartBuckets,
  chartSpacing,
  labelEvery,
} from "@/lib/reports/view";

/** Hasta cuántas barras la gráfica escribe el valor sobre cada una (en pantallas medianas y grandes). */
const LABELED_BARS = 7;

const SUFFIX = { day: "", week: "Week", month: "Month" } as const;
const PER = { day: "perDay", week: "perWeek", month: "perMonth" } as const;

/**
 * Gráfica por día (por semana o por mes en rangos largos, para que las barras quepan sin
 * desplazamiento horizontal a 320 px) de la serie elegida en las tarjetas del resumen. Barras con
 * CSS propio. La escala parte SIEMPRE del cero (los días sin movimiento miden cero y uno con más
 * reembolsos que ventas baja de la línea). El valor de una barra sale al tocarla o pasar el
 * puntero (y con las flechas del teclado) en un aviso que leen los lectores de pantalla; además
 * los valores van en texto: sobre las barras en pantallas anchas con pocas barras, y siempre en la
 * tabla alternativa (abierta de entrada con pocas barras, plegada con muchas).
 */
export default function DailyChart({ rows, series }: { rows: DailyPoint[]; series: SeriesKey }) {
  const t = useTranslations("reportes.daily");
  const tSeries = useTranslations("reportes.summary");
  const locale = useLocale() === "en" ? "en" : "es";
  const { granularity, buckets } = seriesBuckets(rows, series);
  const base = chartBuckets(rows).buckets; // ventas netas y cuentas de cada barra, para la tabla
  const values = buckets.map((b) => b.value);
  const layout = barLayout(values);
  const n = buckets.length;
  const every = labelEvery(n);
  const labeled = n <= LABELED_BARS;
  const spacing = chartSpacing(n);
  const s = SUFFIX[granularity];
  const seriesName = tSeries(series);
  const columns = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` };
  // Barra marcada (puntero, toque o teclado). Si el periodo cambia y deja de existir, no hay ninguna.
  const [picked, setPicked] = useState<number | null>(null);
  const active = picked !== null && picked < n ? picked : null;

  function pointAt(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const i = indexAtPosition(e.clientX - box.left, box.width, n);
    if (i !== null) setPicked(i);
  }
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const move = ({ ArrowLeft: "left", ArrowRight: "right", Home: "home", End: "end" } as const)[e.key as "ArrowLeft"];
    if (move) {
      e.preventDefault();
      setPicked(stepIndex(active, move, n));
    } else if (e.key === "Escape") {
      setPicked(null);
    }
  }

  const readout =
    active !== null
      ? t("readout", {
          label: bucketLongLabel(buckets[active], granularity, locale),
          series: seriesName,
          value: formatSeriesValue(values[active], series, locale),
        })
      : t("readoutHint");

  // La tabla trae siempre ventas netas y cuentas, y la serie elegida si es otra.
  const extra = series !== "net" && series !== "orders";

  return (
    <section aria-labelledby="rep-daily" className="flex min-w-0 flex-col gap-3">
      <h2 id="rep-daily" className="text-xl font-semibold">
        {t(PER[granularity], { series: seriesName })}
      </h2>
      {granularity !== "day" && <p className="text-sm text-ink-2">{t(`grouped${s}`)}</p>}
      <p role="status" className="min-h-5 text-sm font-medium text-ink-2">
        <span className="tnum">{readout}</span>
      </p>
      <div className="min-w-0 overflow-hidden rounded-xl bg-surface-2 p-4">
        <div
          role="group"
          tabIndex={0}
          aria-roledescription={t("roleDescription")}
          aria-label={t(`chart${s}`, { series: seriesName, total: formatSeriesValue(seriesTotal(rows, series), series, locale) })}
          onKeyDown={onKeyDown}
          onPointerDown={pointAt}
          onPointerMove={(e) => e.pointerType === "mouse" && pointAt(e)}
          onPointerLeave={(e) => e.pointerType === "mouse" && setPicked(null)}
          className="relative mt-6 h-44 touch-pan-y rounded-lg outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent"
        >
          {layout.ticks.map((tick) => (
            <div
              key={`${tick.value}:${tick.pct}`}
              className="pointer-events-none absolute inset-x-0 border-t border-line"
              style={{ bottom: `${tick.pct}%` }}
            >
              <span className="tnum absolute left-0 bottom-0 text-xs text-ink-3">{compactValue(tick.value, series, locale)}</span>
            </div>
          ))}
          <div className={`pointer-events-none absolute inset-0 grid ${spacing.gapClass}`} style={columns}>
            {layout.bars.map((bar, i) => (
              <div key={buckets[i].key} className="relative min-w-0">
                {active === i && <div aria-hidden="true" className="absolute inset-y-0 inset-x-0 rounded-lg bg-line" />}
                {bar.heightPct > 0 && (
                  <div
                    className={cn(
                      `absolute ${spacing.insetClass} rounded-t-lg ${bar.negative ? "bg-danger" : "bg-accent"}`,
                      active === i && "outline outline-2 outline-ink",
                    )}
                    style={{ bottom: `${bar.bottomPct}%`, height: `${bar.heightPct}%` }}
                  />
                )}
                {labeled && (
                  <span
                    className="tnum absolute inset-x-0 hidden text-center text-xs font-medium whitespace-nowrap sm:block"
                    style={{ bottom: `${bar.bottomPct + bar.heightPct}%` }}
                  >
                    {compactValue(values[i], series, locale)}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
        <div aria-hidden="true" className={`mt-1 grid ${spacing.gapClass}`} style={columns}>
          {buckets.map((b, i) => (
            <span key={b.key} className="min-w-0 text-center text-xs text-ink-2">
              {i % every === 0 ? bucketAxisLabel(b, granularity, n, locale) : ""}
            </span>
          ))}
        </div>
      </div>

      <details open={n <= LABELED_BARS} className="min-w-0">
        <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold underline">
          {t("table")}
        </summary>
        <table className="w-full min-w-0 text-sm">
          <thead>
            <tr className="text-left text-ink-2">
              <th scope="col" className="py-2 pr-2 font-medium">
                {t(`date${s}`)}
              </th>
              <th scope="col" className="py-2 pr-2 text-right font-medium">
                {t("net")}
              </th>
              <th scope="col" className={cn("py-2 text-right font-medium", extra && "pr-2")}>
                {t("orders")}
              </th>
              {extra && (
                <th scope="col" className="py-2 text-right font-medium">
                  {seriesName}
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {buckets.map((b, i) => (
              <tr key={b.key} className={cn("border-t border-line", active === i && "bg-surface-2 font-semibold")}>
                <th scope="row" className="py-2 pr-2 text-left font-normal">
                  {bucketLongLabel(b, granularity, locale)}
                </th>
                <td className="tnum py-2 pr-2 text-right">{formatCents(base[i]?.netSalesCents ?? 0, locale)}</td>
                <td className={cn("tnum py-2 text-right", extra && "pr-2")}>{base[i]?.ordersCount ?? 0}</td>
                {extra && <td className="tnum py-2 text-right">{formatSeriesValue(b.value, series, locale)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
