import { useLocale, useTranslations } from "next-intl";
import { btn, btnPrimary, field } from "@/components/ui/classes";
import { shiftAnchor, type Period, type PeriodKind } from "@/lib/reports/periods";
import { hasNextPeriod, periodHeading, periodTitle, reportHref, type PeriodParams } from "@/lib/reports/view";
import KeepSeriesInput from "./KeepSeriesInput";
import KeepSeriesLink from "./KeepSeriesLink";
import NavSelect from "./NavSelect";

/**
 * Barra de periodo: menú desplegable Semana / Mes / Rango, anterior y siguiente, y el título del
 * periodo. La URL manda (`?p=week&d=YYYY-MM-DD`): el menú navega al confirmar (Ir o Enter) y anterior/siguiente son
 * enlaces; el rango libre es un formulario GET. La serie de la gráfica (`?s=`) se conserva al navegar.
 */
export default function PeriodBar({
  orgId,
  branchId,
  params,
  period,
  today,
  timezone,
}: {
  orgId: string;
  branchId: string;
  params: PeriodParams;
  period: Period;
  today: string;
  timezone: string;
}) {
  const t = useTranslations("reportes.period");
  const locale = useLocale() === "en" ? "en" : "es";
  const href = (p: PeriodParams) => reportHref(orgId, branchId, p);
  const kinds: { kind: PeriodKind; label: string; target: PeriodParams }[] = [
    { kind: "week", label: t("week"), target: { kind: "week", anchor: params.anchor } },
    { kind: "month", label: t("month"), target: { kind: "month", anchor: params.anchor } },
    {
      kind: "custom",
      label: t("custom"),
      target: { kind: "custom", anchor: period.toDate, custom: { from: period.fromDate, to: period.toDate } },
    },
  ];
  const step = (direction: -1 | 1): PeriodParams | null => {
    try {
      const s = shiftAnchor(params.kind, params.anchor, direction, params.custom);
      return { kind: params.kind, anchor: s.anchor, custom: s.custom };
    } catch {
      return null;
    }
  };
  const prev = step(-1);
  const next = hasNextPeriod(period.toDate, today) ? step(1) : null;
  const previousRange = periodTitle(
    params.kind,
    period.previous.fromDate,
    period.previous.toDate,
    locale,
  );

  return (
    <section aria-label={t("nav")} className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        <NavSelect
          label={t("nav")}
          options={kinds.map((k) => ({ href: href(k.target), label: k.label }))}
          value={href(kinds.find((k) => k.kind === params.kind)?.target ?? kinds[0].target)}
        />
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {prev ? (
          <KeepSeriesLink href={href(prev)} className={btn} rel="prev">
            <span aria-hidden="true">‹&nbsp;</span>
            {t("prev")}
          </KeepSeriesLink>
        ) : null}
        <h2 className="min-w-0 flex-1 basis-40 break-words text-center text-lg font-semibold">
          {periodHeading(params.kind, period.fromDate, period.toDate, locale)}
        </h2>
        {next ? (
          <KeepSeriesLink href={href(next)} className={btn} rel="next">
            {t("next")}
            <span aria-hidden="true">&nbsp;›</span>
          </KeepSeriesLink>
        ) : (
          <span aria-disabled="true" className={`${btn} opacity-50`}>
            {t("next")}
            <span aria-hidden="true">&nbsp;›</span>
          </span>
        )}
      </div>

      {params.kind === "custom" && (
        <form method="get" action="/reportes" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="org" value={orgId} />
          <input type="hidden" name="branch" value={branchId} />
          <input type="hidden" name="p" value="custom" />
          <KeepSeriesInput />
          <label className="flex min-w-0 grow basis-36 flex-col gap-1 text-sm font-medium">
            {t("from")}
            <input type="date" name="from" required defaultValue={period.fromDate} max={today} className={field} />
          </label>
          <label className="flex min-w-0 grow basis-36 flex-col gap-1 text-sm font-medium">
            {t("to")}
            <input type="date" name="to" required defaultValue={period.toDate} max={today} className={field} />
          </label>
          <button type="submit" className={btnPrimary}>
            {t("apply")}
          </button>
          <p className="basis-full text-sm text-ink-2">{t("customHint")}</p>
        </form>
      )}

      <p className="text-sm text-ink-2">
        {t("previous", { range: previousRange })} · {t("timezone", { tz: timezone })}
      </p>
    </section>
  );
}
