import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { btn, btnPrimary, field } from "@/components/ui/classes";
import { shiftAnchor, type Period, type PeriodKind } from "@/lib/reports/periods";
import { hasNextPeriod, periodHeading, periodTitle, reportHref, type PeriodParams } from "@/lib/reports/view";

const pill = (active: boolean) =>
  `inline-flex min-h-11 max-w-full items-center justify-center break-words rounded-full border px-4 text-sm font-semibold ${
    active ? "border-accent text-accent" : "border-line text-ink"
  }`;

/**
 * Barra de periodo: Semana / Mes / Rango, anterior y siguiente, y el título del periodo. Todo son
 * enlaces (la URL manda: `?p=week&d=YYYY-MM-DD`); el rango libre es un formulario GET. Sin JavaScript.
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
      <nav aria-label={t("nav")} className="flex flex-wrap gap-2">
        {kinds.map((k) => (
          <Link key={k.kind} href={href(k.target)} aria-current={params.kind === k.kind ? "page" : undefined} className={pill(params.kind === k.kind)}>
            {k.label}
          </Link>
        ))}
      </nav>

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {prev ? (
          <Link href={href(prev)} className={btn} rel="prev">
            <span aria-hidden="true">‹&nbsp;</span>
            {t("prev")}
          </Link>
        ) : null}
        <h2 className="min-w-0 flex-1 basis-40 break-words text-center text-lg font-semibold">
          {periodHeading(params.kind, period.fromDate, period.toDate, locale)}
        </h2>
        {next ? (
          <Link href={href(next)} className={btn} rel="next">
            {t("next")}
            <span aria-hidden="true">&nbsp;›</span>
          </Link>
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
