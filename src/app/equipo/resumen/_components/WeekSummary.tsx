"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useCallback, useId, useMemo, useRef, useState } from "react";
import { btn, card, errorText } from "@/app/caja/_components/ui";
import { currentMs, formatDuration, slotText, todayLocal } from "@/lib/clock/entries-view";
import { formatClockTime } from "@/lib/clock/pad-state";
import { dayLabel, nextWeekStart, previousWeekStart, weekRangeLabel } from "@/lib/clock/schedule-view";
import type { AttendanceData } from "@/lib/clock/service";
import { buildSummary, isAlignedWeek, summaryRange } from "@/lib/clock/summary-view";
import { teamErrorKey } from "@/lib/clock/team-view";
import { weekStartOf } from "@/lib/clock/time";
import { attendanceAction, exportEntriesCsvAction, exportSummaryCsvAction } from "../../actions";

type Notice = { kind: "ok" | "error"; text: string };

/** Baja el CSV como archivo. La BOM va dentro del texto: `Blob` la codifica como EF BB BF. */
function downloadCsv(filename: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Resumen de una semana por persona: horas, retardos, extras, faltas y días incompletos. Cada
 * persona es una tarjeta (sin desplazamiento horizontal a 375 px) con el detalle por día al
 * tocarla. Los días incompletos o sin salida se marcan con texto y no suman horas.
 */
export default function WeekSummary({
  initial,
  initialWeekStart,
  canExport,
}: {
  initial: AttendanceData;
  initialWeekStart: string;
  canExport: boolean;
}) {
  const t = useTranslations("equipo.resumen");
  const te = useTranslations("equipo.errors");
  const tu = useTranslations("equipo.units");
  const units = { h: tu("h"), min: tu("min") };
  const locale = useLocale() === "en" ? "en" : "es";
  const listId = useId();
  const [data, setData] = useState(initial);
  const [now, setNow] = useState(() => new Date(currentMs()));
  const [weekStart, setWeekStart] = useState(initialWeekStart);
  /** Semana cuyos datos están en `data`: solo se pinta cuando coincide con la elegida. */
  const [loadedWeek, setLoadedWeek] = useState<string | null>(initialWeekStart);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [exporting, setExporting] = useState<"summary" | "entries" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const seq = useRef(0);

  const tz = data.timezone;
  const ready = loadedWeek === weekStart;
  const summary = useMemo(
    () => (ready && isAlignedWeek(weekStart, data.settings) ? buildSummary(data, weekStart, now) : null),
    [ready, data, weekStart, now],
  );

  /** Lee la semana; solo cuenta la última respuesta (si se cambia de semana a media carga). */
  const load = useCallback(async function load(week: string): Promise<void> {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const r = await attendanceAction(summaryRange(week));
      if (mine !== seq.current) return;
      if (!r.ok) {
        setLoadError(r.error);
        return;
      }
      // Si las reglas cambiaron el inicio de semana, se realinea (si no, la semana se partiría en dos).
      const aligned = weekStartOf(week, r.data.settings.week_starts_on);
      if (aligned !== week) {
        setWeekStart(aligned);
        setLoading(false);
        void load(aligned);
        return;
      }
      setData(r.data);
      setNow(new Date(currentMs()));
      setLoadedWeek(week);
      setLoadError(null);
    } catch {
      if (mine === seq.current) setLoadError("failed");
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, []);

  const goTo = (week: string) => {
    setWeekStart(week);
    setLoadedWeek(null);
    setOpen(new Set());
    setNotice(null);
    void load(week);
  };

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const doExport = async (kind: "summary" | "entries") => {
    if (exporting || !ready) return;
    setExporting(kind);
    setNotice(null);
    try {
      const r =
        kind === "summary"
          ? await exportSummaryCsvAction({ weekStart })
          : await exportEntriesCsvAction(summaryRange(weekStart));
      if (!r.ok) {
        setNotice({ kind: "error", text: te(teamErrorKey(r.error)) });
      } else {
        downloadCsv(r.data.filename, r.data.csv);
        setNotice({ kind: "ok", text: t("export.done", { name: r.data.filename }) });
      }
    } catch {
      setNotice({ kind: "error", text: te("failed") });
    }
    setExporting(null);
  };

  const time = (iso: string) => formatClockTime(iso, locale, tz);
  const week = data.settings.week_starts_on;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn} aria-label={t("prevWeek")} onClick={() => goTo(previousWeekStart(weekStart))}>
          ‹
        </button>
        <p className="min-w-0 flex-1 text-center font-medium" aria-live="polite">
          <span className="sr-only">{t("weekLabel")}: </span>
          {weekRangeLabel(weekStart, locale)}
        </p>
        <button type="button" className={btn} aria-label={t("nextWeek")} onClick={() => goTo(nextWeekStart(weekStart))}>
          ›
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={btn}
          onClick={() => goTo(weekStartOf(todayLocal(new Date(currentMs()), tz), week))}
        >
          {t("thisWeek")}
        </button>
        <button type="button" className={btn} onClick={() => void load(weekStart)}>
          {t("refresh")}
        </button>
      </div>

      {loading && (
        <p role="status" className="text-sm">
          {t("loading")}
        </p>
      )}
      {loadError && (
        <p role="alert" className={errorText}>
          {t("loadError")} {te(teamErrorKey(loadError))}
        </p>
      )}

      {summary && summary.noClockOut.length > 0 && (
        <div role="alert" className={`${card} flex min-w-0 flex-col gap-2 border-red-700 dark:border-red-400`}>
          <p className="font-medium text-red-700 dark:text-red-400">
            {t("warning.title", { count: summary.noClockOut.length })}
          </p>
          <ul className="flex flex-col gap-1 text-sm">
            {summary.noClockOut.map((m) => (
              <li key={`${m.staffId}|${m.date}`} className="min-w-0 break-words">
                {t("warning.item", { name: m.name, date: dayLabel(m.date, locale) })}
              </li>
            ))}
          </ul>
          <Link href="/equipo/checadas" className={`${btn} self-start`}>
            {t("warning.link")}
          </Link>
        </div>
      )}

      {summary &&
        (summary.people.length === 0 ? (
          <p>{t("noStaff")}</p>
        ) : (
          <ul aria-label={t("list")} className="flex flex-col gap-3">
            {summary.people.map(({ staff, week: w, days, flagged }) => {
              const expanded = open.has(staff.id);
              const panel = `${listId}-${staff.id}`;
              return (
                <li key={staff.id} className={`${card} flex min-w-0 flex-col gap-3`}>
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h3 className="min-w-0 break-words text-lg font-medium">{staff.name}</h3>
                    {staff.role_title && <span className="min-w-0 break-words text-sm opacity-80">{staff.role_title}</span>}
                    {!staff.active && (
                      <span className="rounded-md border border-foreground/40 px-2 py-0.5 text-xs">{t("inactiveTag")}</span>
                    )}
                    {flagged > 0 && (
                      <span className="text-sm font-medium text-red-700 dark:text-red-400">{t("flagged", { count: flagged })}</span>
                    )}
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-5">
                    <Stat label={t("worked")} value={formatDuration(w.workedMin, units)} />
                    <Stat
                      label={t("late")}
                      value={w.lateMin > 0 ? t("lateValue", { min: w.lateMin, days: w.lateDays }) : t("noLate")}
                    />
                    <Stat label={t("overtime")} value={formatDuration(w.overtimeMin, units)} />
                    <Stat label={t("absences")} value={String(w.absences)} />
                    <Stat label={t("incomplete")} value={String(w.incompleteDays)} />
                  </dl>
                  <button
                    type="button"
                    className={`${btn} w-full sm:w-auto sm:self-start`}
                    aria-expanded={expanded}
                    aria-controls={panel}
                    onClick={() => toggle(staff.id)}
                  >
                    {expanded ? t("hideDays") : t("showDays")}
                  </button>
                  {expanded && (
                    <div id={panel} role="region" aria-label={t("daysOf", { name: staff.name })}>
                      {days.length === 0 ? (
                        <p className="text-sm">{t("noDays")}</p>
                      ) : (
                        <ul className="flex flex-col gap-2">
                          {days.map((d) => {
                            const slot = slotText(d.slot);
                            const bad = d.status === "incomplete" || d.status === "no_clock_out" || d.status === "absent";
                            return (
                              <li key={d.date} className="min-w-0 border-t border-foreground/20 pt-2 text-sm">
                                <p className="font-medium">
                                  {dayLabel(d.date, locale)}
                                  {": "}
                                  <span className={bad ? "text-red-700 dark:text-red-400" : undefined}>
                                    {t(`status.${d.status}`)}
                                  </span>
                                </p>
                                <p className="min-w-0 break-words opacity-90">
                                  {slot && <span>{t("day.shift", { slot })}. </span>}
                                  {d.pairs.map((p, i) => (
                                    <span key={`${p.in}|${i}`}>
                                      {t("day.in", { time: time(p.in) })}
                                      {", "}
                                      {p.out ? t("day.out", { time: time(p.out) }) : t("day.open")}
                                      {". "}
                                    </span>
                                  ))}
                                  {d.workedMin > 0 && <span>{t("day.worked", { hours: formatDuration(d.workedMin, units) })}. </span>}
                                  {d.lateMin > 0 && <span>{t("day.late", { min: d.lateMin })}. </span>}
                                  {d.overtimeMin > 0 && <span>{t("day.overtime", { hours: formatDuration(d.overtimeMin, units) })}.</span>}
                                </p>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ))}

      <div className="flex flex-col gap-2 border-t border-foreground/20 pt-4">
        {canExport ? (
          <>
            <p className="text-sm opacity-80">{t("export.hint")}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btn} disabled={!ready || exporting !== null} onClick={() => void doExport("summary")}>
                {t("export.summary")}
              </button>
              <button type="button" className={btn} disabled={!ready || exporting !== null} onClick={() => void doExport("entries")}>
                {t("export.entries")}
              </button>
            </div>
          </>
        ) : (
          <p className="text-sm opacity-80">{t("export.noPermission")}</p>
        )}
        {exporting && (
          <p role="status" className="text-sm">
            {t("export.working")}
          </p>
        )}
        {notice && (
          <p
            role={notice.kind === "error" ? "alert" : "status"}
            className={notice.kind === "error" ? errorText : "text-sm font-medium"}
          >
            {notice.text}
          </p>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs opacity-70">{label}</dt>
      <dd className="min-w-0 break-words font-medium">{value}</dd>
    </div>
  );
}
