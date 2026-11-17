"use client";

import { useLocale, useTranslations } from "next-intl";
import { useCallback, useRef, useState } from "react";
import { btn, card, errorText, field } from "@/app/caja/_components/ui";
import { todayLocal } from "@/lib/clock/entries-view";
import {
  applySlot,
  buildGrid,
  copyPlan,
  crossesMidnight,
  dayLabel,
  nextWeekStart,
  previousWeekStart,
  slotChange,
  slotLabel,
  weekLoadRange,
  weekRangeLabel,
} from "@/lib/clock/schedule-view";
import type { AttendanceSettings } from "@/lib/clock/attendance";
import type { AttendanceData } from "@/lib/clock/service";
import { weekStartOf } from "@/lib/clock/time";
import { teamErrorKey } from "@/lib/clock/team-view";
import { attendanceAction, copyWeekAction, setSlotAction } from "../../actions";
import RulesForm from "./RulesForm";

type Cell = { state: "saving" } | { state: "error"; text: string };
type Notice = { kind: "ok" | "error"; text: string };

const CELL_ERRORS = ["forbidden", "invalid", "conflict", "not_found"] as const;

const cellKey = (staffId: string, date: string) => `${staffId}|${date}`;

function without<T>(o: Record<string, T>, key: string): Record<string, T> {
  const rest = { ...o };
  delete rest[key];
  return rest;
}

/**
 * Horario de una semana: personas activas × siete días. Cada casilla se guarda sola al salir de
 * ella (nada se pierde por no pulsar un botón) y muestra su propio error. En pantalla angosta
 * cada persona es una tarjeta con sus siete días en lista (sin desplazamiento horizontal); desde
 * 1024 px es una cuadrícula. Las reglas de asistencia viven debajo.
 */
export default function WeekGrid({
  initial,
  initialWeekStart,
  canEdit,
}: {
  initial: AttendanceData;
  initialWeekStart: string;
  canEdit: boolean;
}) {
  const t = useTranslations("equipo.horarios");
  const te = useTranslations("equipo.errors");
  const locale = useLocale() === "en" ? "en" : "es";
  const [data, setData] = useState(initial);
  const [weekStart, setWeekStart] = useState(initialWeekStart);
  /** Semana cuyos datos están en `data`: la cuadrícula solo se pinta cuando coincide con la elegida. */
  const [loadedWeek, setLoadedWeek] = useState<string | null>(initialWeekStart);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [cells, setCells] = useState<Record<string, Cell>>({});
  const [copying, setCopying] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const seq = useRef(0);

  const tz = data.timezone;
  const restWord = t("restWord");

  /** Lee la semana anterior y la actual; solo cuenta la última respuesta (si se cambia de semana a media carga). */
  const load = useCallback(async (week: string): Promise<boolean> => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const r = await attendanceAction(weekLoadRange(week));
      if (mine !== seq.current) return false;
      if (!r.ok) {
        setLoadError(r.error);
        return false;
      }
      setData(r.data);
      setLoadedWeek(week);
      setLoadError(null);
      return true;
    } catch {
      if (mine === seq.current) setLoadError("failed");
      return false;
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, []);

  const goTo = (week: string) => {
    setWeekStart(week);
    setLoadedWeek(null);
    setDrafts({});
    setCells({});
    setNotice(null);
    void load(week);
  };

  const ready = loadedWeek === weekStart;
  const grid = buildGrid(data.staff, data.slots, weekStart);
  const plan = copyPlan(data.staff, data.slots, weekStart);
  const editable = canEdit && ready;

  const commit = async (staffId: string, date: string) => {
    const key = cellKey(staffId, date);
    const text = drafts[key];
    if (text === undefined || cells[key]?.state === "saving") return;
    const current = data.slots.find((s) => s.staff_id === staffId && s.work_date === date) ?? null;
    const change = slotChange(current, text, staffId, date);
    if (change.status === "same") {
      setDrafts((d) => without(d, key));
      setCells((c) => without(c, key));
      return;
    }
    if (change.status === "invalid") {
      setCells((c) => ({ ...c, [key]: { state: "error", text: t("cellInvalid") } }));
      return;
    }
    // Un aviso anterior (p. ej. "se copiaron N turnos") ya no aplica: no se juntan dos avisos.
    setNotice(null);
    setCells((c) => ({ ...c, [key]: { state: "saving" } }));
    const fail = (error: string) =>
      setCells((c) => ({
        ...c,
        [key]: {
          state: "error",
          text: t(`cellErrors.${(CELL_ERRORS as readonly string[]).includes(error) ? error : "failed"}` as "cellErrors.failed"),
        },
      }));
    try {
      const r = await setSlotAction(change.input);
      if (!r.ok) {
        fail(r.error);
        return;
      }
      setData((d) => ({ ...d, slots: applySlot(d.slots, staffId, date, r.data.slot) }));
      setDrafts((d) => without(d, key));
      setCells((c) => without(c, key));
    } catch {
      fail("failed");
    }
  };

  const copy = async () => {
    if (!plan.canCopy || copying) return;
    setCopying(true);
    setNotice(null);
    try {
      const r = await copyWeekAction({ fromWeekStart: plan.fromWeekStart, toWeekStart: plan.toWeekStart });
      if (r.ok) {
        setNotice({ kind: "ok", text: t("copy.done", { count: r.data.copied }) });
        await load(weekStart);
      } else if (r.error === "conflict") {
        setNotice({ kind: "error", text: t("copy.conflict") });
        await load(weekStart);
      } else if (r.error === "not_found") {
        setNotice({ kind: "error", text: t("copy.notFound") });
        await load(weekStart);
      } else if (r.error === "forbidden") {
        setNotice({ kind: "error", text: t("cellErrors.forbidden") });
      } else {
        setNotice({ kind: "error", text: t("copy.failed") });
      }
    } catch {
      setNotice({ kind: "error", text: t("copy.failed") });
    }
    setCopying(false);
  };

  /** Reglas guardadas: si cambió el inicio de semana (solo se puede sin semanas creadas), la semana en pantalla se realinea. */
  const rulesSaved = (settings: AttendanceSettings) => {
    setData((d) => ({ ...d, settings }));
    if (settings.week_starts_on !== data.settings.week_starts_on) {
      goTo(weekStartOf(weekStart, settings.week_starts_on));
    }
  };

  const thisWeek = () => goTo(weekStartOf(todayLocal(new Date(), tz), data.settings.week_starts_on));

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btn} aria-label={t("prevWeek")} onClick={() => goTo(previousWeekStart(weekStart))}>
            ‹
          </button>
          <p aria-live="polite" className="min-w-0 flex-1 text-center font-medium sm:flex-none sm:px-2">
            <span className="sr-only">{t("week")}: </span>
            {weekRangeLabel(weekStart, locale)}
          </p>
          <button type="button" className={btn} aria-label={t("nextWeek")} onClick={() => goTo(nextWeekStart(weekStart))}>
            ›
          </button>
          <button type="button" className={btn} onClick={thisWeek}>
            {t("thisWeek")}
          </button>
          <button type="button" className={btn} disabled={loading} onClick={() => void load(weekStart)}>
            {t("refresh")}
          </button>
        </div>

        {canEdit && (
          <div className="flex min-w-0 flex-col items-start gap-2">
            <button type="button" className={btn} disabled={!ready || !plan.canCopy || copying} onClick={() => void copy()}>
              {copying ? t("copy.busy") : t("copy.button")}
            </button>
            {ready && plan.targetCount > 0 && <p className="text-sm text-ink-2">{t("copy.targetFull")}</p>}
            {ready && plan.targetCount === 0 && plan.sourceCount === 0 && (
              <p className="text-sm text-ink-2">{t("copy.noSource")}</p>
            )}
          </div>
        )}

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
        {notice && (
          <p
            role={notice.kind === "error" ? "alert" : "status"}
            className={notice.kind === "error" ? errorText : "text-sm font-medium"}
          >
            {notice.text}
          </p>
        )}
        {canEdit && <p className="text-sm text-ink-2">{t("formatHint")}</p>}

        {ready &&
          (grid.rows.length === 0 ? (
            <p>{t("noStaff")}</p>
          ) : (
            <div className="flex min-w-0 flex-col gap-2">
              <div
                aria-hidden="true"
                className="hidden gap-3 text-sm font-medium lg:grid lg:grid-cols-[8rem_minmax(0,1fr)]"
              >
                <span />
                <div className="grid grid-cols-7 gap-1.5">
                  {grid.days.map((d) => (
                    <span key={d} className="truncate">
                      {dayLabel(d, locale)}
                    </span>
                  ))}
                </div>
              </div>
              <ul aria-label={t("grid")} className="flex min-w-0 flex-col gap-3">
                {grid.rows.map((row) => (
                  <li
                    key={row.staff.id}
                    className={`${card} flex min-w-0 flex-col gap-3 lg:grid lg:grid-cols-[8rem_minmax(0,1fr)] lg:items-start lg:gap-3 lg:p-3`}
                  >
                    <div className="min-w-0">
                      <h3 className="min-w-0 break-words text-lg font-medium lg:text-base">{row.staff.name}</h3>
                      {!row.staff.active && <span className="text-xs text-ink-2">{t("inactiveTag")}</span>}
                    </div>
                    <div className="grid min-w-0 grid-cols-1 gap-2 lg:grid-cols-7 lg:gap-1.5">
                      {row.cells.map((cell) => {
                        const key = cellKey(row.staff.id, cell.date);
                        const state = cells[key];
                        const value = drafts[key] ?? slotLabel(cell.slot, restWord);
                        const label = dayLabel(cell.date, locale);
                        const errorId = `${key}-err`;
                        return (
                          <div key={cell.date} className="flex min-w-0 flex-col gap-1">
                            <label className="grid min-w-0 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2 lg:block">
                              <span aria-hidden="true" className="text-sm lg:hidden">
                                {label}
                              </span>
                              <input
                                type="text"
                                className={`${field} lg:px-1.5 lg:text-[13px]`}
                                value={value}
                                placeholder="9:00-17:00"
                                autoComplete="off"
                                autoCapitalize="off"
                                spellCheck={false}
                                aria-label={t("dayCell", { name: row.staff.name, day: label })}
                                aria-invalid={state?.state === "error" ? true : undefined}
                                aria-describedby={state?.state === "error" ? errorId : undefined}
                                disabled={!row.editable || !editable}
                                readOnly={state?.state === "saving"}
                                onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
                                onBlur={() => void commit(row.staff.id, cell.date)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") e.currentTarget.blur();
                                }}
                              />
                            </label>
                            {state?.state === "saving" && (
                              <p role="status" className="text-xs text-ink-2">
                                {t("saving")}
                              </p>
                            )}
                            {state?.state === "error" && (
                              <p id={errorId} role="alert" className={`${errorText} text-xs`}>
                                {state.text}
                              </p>
                            )}
                            {drafts[key] === undefined && crossesMidnight(cell.slot) && (
                              <p className="text-xs text-ink-3">{t("nextDayTag")}</p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
      </div>

      <RulesForm settings={data.settings} canEdit={canEdit} onSaved={rulesSaved} onAttempt={() => setNotice(null)} />
    </div>
  );
}
