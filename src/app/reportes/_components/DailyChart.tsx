import { useLocale, useTranslations } from "next-intl";
import { formatCents } from "@/lib/catalog/money";
import type { DailyPoint } from "@/lib/reports/service";
import {
  barLayout,
  bucketAxisLabel,
  bucketLongLabel,
  chartBuckets,
  chartSpacing,
  compactMoney,
  labelEvery,
} from "@/lib/reports/view";

/** Hasta cuántas barras la gráfica escribe el valor sobre cada una (en pantallas medianas y grandes). */
const LABELED_BARS = 7;

const SUFFIX = { day: "", week: "Week", month: "Month" } as const;

/**
 * Ventas netas por día (por semana o por mes en rangos largos, para que las barras quepan sin
 * desplazamiento horizontal a 320 px). Barras con CSS propio. La escala parte SIEMPRE del cero
 * (los días sin ventas miden cero y uno con más reembolsos que ventas baja de la línea). Los
 * valores van en texto: sobre las barras en pantallas anchas con pocas barras, y siempre en la
 * tabla alternativa (abierta de entrada con pocas barras, plegada con muchas).
 */
export default function DailyChart({ rows }: { rows: DailyPoint[] }) {
  const t = useTranslations("reportes.daily");
  const locale = useLocale() === "en" ? "en" : "es";
  const { granularity, buckets } = chartBuckets(rows);
  const values = buckets.map((b) => b.netSalesCents);
  const layout = barLayout(values);
  const n = buckets.length;
  const every = labelEvery(n);
  const labeled = n <= LABELED_BARS;
  const spacing = chartSpacing(n);
  const total = values.reduce((sum, v) => sum + v, 0);
  const s = SUFFIX[granularity];
  const columns = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` };

  return (
    <section aria-labelledby="rep-daily" className="flex min-w-0 flex-col gap-3">
      <h2 id="rep-daily" className="text-xl font-semibold">
        {t(`title${s}`)}
      </h2>
      {granularity !== "day" && <p className="text-sm text-ink-2">{t(`grouped${s}`)}</p>}
      <div
        role="img"
        aria-label={t(`chart${s}`, { total: formatCents(total, locale) })}
        className="min-w-0 overflow-hidden rounded-xl bg-surface-2 p-4"
      >
        <div className="relative mt-6 h-44">
          {layout.ticks.map((tick) => (
            <div
              key={`${tick.value}:${tick.pct}`}
              className="absolute inset-x-0 border-t border-line"
              style={{ bottom: `${tick.pct}%` }}
            >
              <span className="tnum absolute left-0 bottom-0 text-xs text-ink-3">{compactMoney(tick.value, locale)}</span>
            </div>
          ))}
          <div className={`absolute inset-0 grid ${spacing.gapClass}`} style={columns}>
            {layout.bars.map((bar, i) => (
              <div key={buckets[i].key} className="relative min-w-0">
                {bar.heightPct > 0 && (
                  <div
                    className={`absolute ${spacing.insetClass} rounded-t-lg ${bar.negative ? "bg-danger" : "bg-accent"}`}
                    style={{ bottom: `${bar.bottomPct}%`, height: `${bar.heightPct}%` }}
                  />
                )}
                {labeled && (
                  <span
                    className="tnum absolute inset-x-0 hidden text-center text-xs font-medium whitespace-nowrap sm:block"
                    style={{ bottom: `${bar.bottomPct + bar.heightPct}%` }}
                  >
                    {compactMoney(values[i], locale)}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
        <div className={`mt-1 grid ${spacing.gapClass}`} style={columns}>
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
              <th scope="col" className="py-2 text-right font-medium">
                {t("orders")}
              </th>
            </tr>
          </thead>
          <tbody>
            {buckets.map((b) => (
              <tr key={b.key} className="border-t border-line">
                <th scope="row" className="py-2 pr-2 text-left font-normal">
                  {bucketLongLabel(b, granularity, locale)}
                </th>
                <td className="tnum py-2 pr-2 text-right">{formatCents(b.netSalesCents, locale)}</td>
                <td className="tnum py-2 text-right">{b.ordersCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
