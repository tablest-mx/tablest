import { useLocale, useTranslations } from "next-intl";
import CountUp from "@/components/motion/CountUp";
import Reveal from "@/components/motion/Reveal";
import { formatCents } from "@/lib/catalog/money";
import type { SummaryReport } from "@/lib/reports/service";
import type { PeriodKind } from "@/lib/reports/periods";
import { comparisonNoteKey, summaryCards, type DeltaTone } from "@/lib/reports/view";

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
  kind,
  partial,
}: {
  summary: SummaryReport;
  previous: SummaryReport | null;
  kind: PeriodKind;
  /** El periodo sigue en curso: `previous` es el mismo tramo del periodo anterior. */
  partial: boolean;
}) {
  const t = useTranslations("reportes.summary");
  const locale = useLocale() === "en" ? "en" : "es";
  const cards = summaryCards(summary, previous, locale);
  const show = (c: { value: number; money: boolean }) => (c.money ? formatCents(c.value, locale) : String(c.value));
  const noteKey = comparisonNoteKey(kind, partial);
  const sr = (direction: "up" | "down" | "flat", percent: number) =>
    direction === "flat"
      ? t(partial ? "flatPartial" : "flat")
      : t(direction === "up" ? (partial ? "upPartial" : "up") : partial ? "downPartial" : "down", { percent });

  return (
    <section aria-labelledby="rep-summary" className="flex min-w-0 flex-col gap-3">
      <h2 id="rep-summary" className="text-xl font-semibold">
        {t("title")}
      </h2>
      {previous && noteKey ? <p className="text-sm font-medium text-ink-2">{t(noteKey)}</p> : null}
      <ul className="grid min-w-0 grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4">
        {cards.map((c, i) => (
          <Reveal as="li" index={i} key={c.key} className="flex min-w-0 flex-col gap-1 rounded-xl bg-surface-2 p-4">
            <p className="text-sm text-ink-2">{t(c.key)}</p>
            <p className="break-words text-2xl font-semibold">
              <CountUp value={c.value} kind={c.money ? "money" : "count"} />
            </p>
            {previous ? (
              c.delta.direction === "none" ? (
                <p className="text-sm text-ink-3">{t("noBase")}</p>
              ) : (
                <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
                  <span className={`tnum font-semibold ${TONE[c.delta.tone]}`}>
                    <span aria-hidden="true">{c.delta.text}</span>
                    <span className="sr-only">{sr(c.delta.direction === "flat" ? "flat" : c.delta.direction === "up" ? "up" : "down", c.delta.percent)}</span>
                  </span>
                  <span className="tnum break-words text-xs text-ink-3">
                    {t("previous", { amount: show({ value: c.previous, money: c.money }) })}
                  </span>
                </p>
              )
            ) : null}
          </Reveal>
        ))}
      </ul>
      <p className="text-sm text-ink-2">{t("note")}</p>
      {summary.cancelledCount > 0 && (
        <p className="text-sm text-ink-3">{t("cancelled", { count: summary.cancelledCount })}</p>
      )}
    </section>
  );
}
