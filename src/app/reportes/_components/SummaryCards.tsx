import { useLocale, useTranslations } from "next-intl";
import { formatCents } from "@/lib/catalog/money";
import type { SummaryReport } from "@/lib/reports/service";
import { summaryCards, type DeltaTone } from "@/lib/reports/view";

const TONE: Record<DeltaTone, string> = {
  good: "text-accent",
  bad: "text-danger",
  neutral: "text-ink-2",
};

/**
 * Tarjetas del resumen con la comparación contra el periodo anterior. El cambio va SIEMPRE con
 * flecha y porcentaje en texto (no solo color) y con una frase para lectores de pantalla. Sin
 * `previous` (no cargó) se muestran las cifras sin comparación.
 */
export default function SummaryCards({
  summary,
  previous,
}: {
  summary: SummaryReport;
  previous: SummaryReport | null;
}) {
  const t = useTranslations("reportes.summary");
  const locale = useLocale() === "en" ? "en" : "es";
  const cards = summaryCards(summary, previous, locale);
  const show = (c: { value: number; money: boolean }) => (c.money ? formatCents(c.value, locale) : String(c.value));

  return (
    <section aria-labelledby="rep-summary" className="flex min-w-0 flex-col gap-3">
      <h2 id="rep-summary" className="text-xl font-semibold">
        {t("title")}
      </h2>
      <ul className="grid min-w-0 grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4">
        {cards.map((c) => (
          <li key={c.key} className="flex min-w-0 flex-col gap-1 rounded-xl bg-surface-2 p-4">
            <p className="text-sm text-ink-2">{t(c.key)}</p>
            <p className="tnum break-words text-2xl font-semibold">{show(c)}</p>
            {previous ? (
              c.delta.direction === "none" ? (
                <p className="text-sm text-ink-3">{t("noBase")}</p>
              ) : (
                <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
                  <span className={`tnum font-semibold ${TONE[c.delta.tone]}`}>
                    <span aria-hidden="true">{c.delta.text}</span>
                    <span className="sr-only">
                      {c.delta.direction === "flat"
                        ? t("flat")
                        : t(c.delta.direction === "up" ? "up" : "down", { percent: c.delta.percent })}
                    </span>
                  </span>
                  <span className="tnum break-words text-xs text-ink-3">
                    {t("previous", { amount: show({ value: c.previous, money: c.money }) })}
                  </span>
                </p>
              )
            ) : null}
          </li>
        ))}
      </ul>
      <p className="text-sm text-ink-2">{t("note")}</p>
      {summary.cancelledCount > 0 && (
        <p className="text-sm text-ink-3">{t("cancelled", { count: summary.cancelledCount })}</p>
      )}
    </section>
  );
}
