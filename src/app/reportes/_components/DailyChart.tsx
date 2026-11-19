import { useLocale, useTranslations } from "next-intl";
import { formatCents } from "@/lib/catalog/money";
import type { DailyPoint } from "@/lib/reports/service";
import { barLayout, compactMoney, dayAxisLabel, dayLongLabel, labelEvery } from "@/lib/reports/view";

/** Hasta cuántos días la gráfica escribe el valor sobre cada barra (en pantallas medianas y grandes). */
const LABELED_BARS = 7;

/**
 * Ventas netas por día: barras con CSS propio. La escala parte SIEMPRE del cero (los días sin
 * ventas miden cero y un día con más reembolsos que ventas baja de la línea). Los valores van en
 * texto: sobre las barras en pantallas anchas con una semana, y siempre en la tabla alternativa
 * (abierta de entrada con una semana, plegada con un mes).
 */
export default function DailyChart({ rows }: { rows: DailyPoint[] }) {
  const t = useTranslations("reportes.daily");
  const locale = useLocale() === "en" ? "en" : "es";
  const values = rows.map((r) => r.netSalesCents);
  const layout = barLayout(values);
  const n = rows.length;
  const every = labelEvery(n);
  const labeled = n <= LABELED_BARS;
  const total = values.reduce((sum, v) => sum + v, 0);

  return (
    <section aria-labelledby="rep-daily" className="flex min-w-0 flex-col gap-3">
      <h2 id="rep-daily" className="text-xl font-semibold">
        {t("title")}
      </h2>
      <div role="img" aria-label={t("chart", { total: formatCents(total, locale) })} className="min-w-0 rounded-xl bg-surface-2 p-4">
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
          <div className="absolute inset-0 grid gap-1" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
            {layout.bars.map((bar, i) => (
              <div key={rows[i].date} className="relative min-w-0">
                {bar.heightPct > 0 && (
                  <div
                    className={`absolute inset-x-[12%] rounded-t-lg ${bar.negative ? "bg-danger" : "bg-accent"}`}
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
        <div className="mt-1 grid gap-1" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
          {rows.map((r, i) => (
            <span key={r.date} className="min-w-0 text-center text-xs text-ink-2">
              {i % every === 0 ? dayAxisLabel(r.date, n, locale) : ""}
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
                {t("date")}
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
            {rows.map((r) => (
              <tr key={r.date} className="border-t border-line">
                <th scope="row" className="py-2 pr-2 text-left font-normal">
                  {dayLongLabel(r.date, locale)}
                </th>
                <td className="tnum py-2 pr-2 text-right">{formatCents(r.netSalesCents, locale)}</td>
                <td className="tnum py-2 text-right">{r.ordersCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
