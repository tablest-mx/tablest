"use client";

import { useLocale, useTranslations } from "next-intl";
import { useCallback, useId, useRef, useState } from "react";
import { btn, card, errorText, field } from "@/app/caja/_components/ui";
import {
  canCorrectEntry,
  dayRows,
  formatDuration,
  shiftDay,
  slotText,
  todayLocal,
  type ShownEntry,
} from "@/lib/clock/entries-view";
import { formatClockTime } from "@/lib/clock/pad-state";
import type { AttendanceData, StaffRow } from "@/lib/clock/service";
import { teamErrorKey } from "@/lib/clock/team-view";
import { attendanceAction, clockPhotoUrlAction, forgetClockPhotoAction } from "../../actions";
import CorrectionDialog, { type CorrectionTarget } from "./CorrectionDialog";

type PhotoState = { state: "loading" } | { state: "shown"; url: string } | { state: "error" };

const small =
  "inline-flex min-h-11 items-center justify-center rounded-md border border-foreground/40 px-3 py-2 text-sm disabled:opacity-50";

/**
 * Checadas de un día (en la zona de la sucursal). Lo corregido se muestra tachado, nunca se
 * oculta. La foto se pide solo al tocar "Ver foto" (URL firmada de 60 s) y no se precarga.
 */
export default function EntriesDay({
  initial,
  initialDate,
  canForgetPhoto,
}: {
  initial: AttendanceData;
  initialDate: string;
  canForgetPhoto: boolean;
}) {
  const t = useTranslations("equipo.checadas");
  const te = useTranslations("equipo.errors");
  const tu = useTranslations("equipo.units");
  const units = { h: tu("h"), min: tu("min") };
  const locale = useLocale() === "en" ? "en" : "es";
  const dateId = useId();
  const [data, setData] = useState(initial);
  const [date, setDate] = useState(initialDate);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<CorrectionTarget | null>(null);
  const [photos, setPhotos] = useState<Record<string, PhotoState>>({});
  const [forgetting, setForgetting] = useState<{ id: string; step: "ask" | "busy" } | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const seq = useRef(0);

  const tz = data.timezone;
  const time = (iso: string) => formatClockTime(iso, locale, tz);

  /** Lee el día; solo cuenta la última respuesta (si se cambia de día a media carga). */
  const load = useCallback(async (day: string): Promise<boolean> => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const r = await attendanceAction({ from: day, to: day });
      if (mine !== seq.current) return false;
      if (!r.ok) {
        setLoadError(r.error);
        return false;
      }
      setData(r.data);
      setLoadError(null);
      return true;
    } catch {
      if (mine === seq.current) setLoadError("failed");
      return false;
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, []);

  const goTo = (day: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
    setDate(day);
    setNotice(null);
    setPhotos({});
    setForgetting(null);
    void load(day);
  };

  const viewPhoto = async (id: string) => {
    setPhotos((p) => ({ ...p, [id]: { state: "loading" } }));
    try {
      const r = await clockPhotoUrlAction(id);
      setPhotos((p) => ({ ...p, [id]: r.ok ? { state: "shown", url: r.data.url } : { state: "error" } }));
    } catch {
      setPhotos((p) => ({ ...p, [id]: { state: "error" } }));
    }
  };

  const hidePhoto = (id: string) =>
    setPhotos((p) => {
      const rest = { ...p };
      delete rest[id];
      return rest;
    });

  const forget = async (id: string) => {
    setForgetting({ id, step: "busy" });
    setNotice(null);
    try {
      const r = await forgetClockPhotoAction(id);
      if (r.ok) {
        hidePhoto(id);
        setNotice({ kind: "ok", text: t("photo.forgotten") });
        await load(date);
      } else {
        setNotice({ kind: "error", text: te(teamErrorKey(r.error)) });
      }
    } catch {
      setNotice({ kind: "error", text: te("failed") });
    }
    setForgetting(null);
  };

  const rows = dayRows(data, date);
  const open = (staff: StaffRow, entry: ShownEntry | null, mode: CorrectionTarget["mode"]) => {
    setNotice(null);
    setDialog({ mode, staff, entry });
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-end gap-2">
        <button type="button" className={btn} aria-label={t("prevDay")} onClick={() => goTo(shiftDay(date, -1))}>
          ‹
        </button>
        <label htmlFor={dateId} className="flex min-w-0 flex-col gap-1 text-sm">
          {t("day")}
          <input
            id={dateId}
            type="date"
            className={`${field} w-auto`}
            value={date}
            onChange={(e) => goTo(e.target.value)}
          />
        </label>
        <button type="button" className={btn} aria-label={t("nextDay")} onClick={() => goTo(shiftDay(date, 1))}>
          ›
        </button>
        <button type="button" className={btn} onClick={() => goTo(todayLocal(new Date(), tz))}>
          {t("today")}
        </button>
        <button type="button" className={btn} onClick={() => void load(date)}>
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
      {notice && (
        <p
          role={notice.kind === "error" ? "alert" : "status"}
          className={notice.kind === "error" ? errorText : "text-sm font-medium"}
        >
          {notice.text}
        </p>
      )}

      {rows.length === 0 ? (
        <p>{t("noStaff")}</p>
      ) : (
        <ul aria-label={t("list")} className="flex flex-col gap-3">
          {rows.map(({ staff, entries, day }) => {
            const slot = slotText(day?.slot ?? null);
            return (
              <li key={staff.id} className={`${card} flex min-w-0 flex-col gap-2`}>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h3 className="min-w-0 break-words text-lg font-medium">{staff.name}</h3>
                  {!staff.active && (
                    <span className="rounded-md border border-foreground/40 px-2 py-0.5 text-xs">{t("inactiveTag")}</span>
                  )}
                  {day && <span className="text-sm opacity-80">{t(`status.${day.status}`)}</span>}
                </div>
                {day && (
                  <p className="min-w-0 break-words text-sm">
                    {slot && <span className="opacity-80">{t("shift", { slot })} · </span>}
                    {day.workedMin > 0 && <span>{t("summary.worked", { hours: formatDuration(day.workedMin, units) })}</span>}
                    {day.lateMin > 0 && (
                      <span className="font-medium text-red-700 dark:text-red-400">
                        {" · "}
                        {t("summary.late", { min: day.lateMin })}
                      </span>
                    )}
                    {day.overtimeMin > 0 && (
                      <span>
                        {" · "}
                        {t("summary.overtime", { hours: formatDuration(day.overtimeMin, units) })}
                      </span>
                    )}
                  </p>
                )}

                {entries.length === 0 ? (
                  <p className="text-sm opacity-80">{t("noEntries")}</p>
                ) : (
                  <ul aria-label={t("entries", { name: staff.name })} className="flex flex-col gap-2">
                    {entries.map((e) => {
                      const photo = photos[e.id];
                      const correctable = canCorrectEntry(data, e.id);
                      return (
                        <li key={e.id} className="flex min-w-0 flex-col gap-1 rounded-md border border-foreground/20 p-3">
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                            <span className={`font-medium ${e.superseded ? "line-through opacity-60" : ""}`}>
                              {t(`kind.${e.kind}`)} {time(e.occurred_at)}
                            </span>
                            <span className="text-xs opacity-70">{t(`source.${e.source}`)}</span>
                            {e.superseded && (
                              <span className="text-xs font-medium">
                                {e.correctedBy ? t("replacedBy", { name: e.correctedBy }) : t("superseded")}
                              </span>
                            )}
                          </div>
                          {e.source === "correction" && (
                            <div className="min-w-0 break-words text-sm">
                              {e.reason && <p>{t("reason", { reason: e.reason })}</p>}
                              {e.corrected_by_name && <p>{t("correctedBy", { name: e.corrected_by_name })}</p>}
                              {e.authorized_by_name && <p>{t("authorizedBy", { name: e.authorized_by_name })}</p>}
                            </div>
                          )}

                          {e.has_photo ? (
                            <div className="flex flex-col items-start gap-2">
                              <div className="flex flex-wrap gap-2">
                                {photo?.state === "shown" ? (
                                  <button type="button" className={small} onClick={() => hidePhoto(e.id)}>
                                    {t("photo.hide")}
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className={small}
                                    disabled={photo?.state === "loading"}
                                    onClick={() => void viewPhoto(e.id)}
                                  >
                                    {photo?.state === "loading" ? t("photo.loading") : t("photo.view")}
                                  </button>
                                )}
                                {canForgetPhoto && forgetting?.id !== e.id && (
                                  <button
                                    type="button"
                                    className={small}
                                    onClick={() => setForgetting({ id: e.id, step: "ask" })}
                                  >
                                    {t("photo.forget")}
                                  </button>
                                )}
                              </div>
                              {photo?.state === "error" && (
                                <p role="alert" className={errorText}>
                                  {t("photo.error")}
                                </p>
                              )}
                              {photo?.state === "shown" && (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={photo.url}
                                  alt={t("photo.alt", { name: staff.name })}
                                  className="h-auto max-h-80 w-full max-w-xs rounded-md border border-foreground/30 object-contain"
                                  onError={() => setPhotos((p) => ({ ...p, [e.id]: { state: "error" } }))}
                                />
                              )}
                              {forgetting?.id === e.id && (
                                <div role="alert" className="flex flex-col items-start gap-2">
                                  <p className="text-sm">{t("photo.forgetAsk")}</p>
                                  <div className="flex flex-wrap gap-2">
                                    <button
                                      type="button"
                                      className={small}
                                      disabled={forgetting.step === "busy"}
                                      onClick={() => void forget(e.id)}
                                    >
                                      {forgetting.step === "busy" ? t("photo.forgetting") : t("photo.forgetYes")}
                                    </button>
                                    <button
                                      type="button"
                                      className={small}
                                      disabled={forgetting.step === "busy"}
                                      onClick={() => setForgetting(null)}
                                    >
                                      {t("photo.forgetNo")}
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          ) : (
                            e.source === "pin" &&
                            (e.photo_status === "declined" || e.photo_status === "failed") && (
                              <p className="text-xs opacity-70">{t(`photo.${e.photo_status}`)}</p>
                            )
                          )}

                          {correctable && (
                            <div className="flex flex-wrap gap-2">
                              {e.kind !== "void" && (
                                <button type="button" className={small} onClick={() => open(staff, e, "replace")}>
                                  {t("edit")}
                                </button>
                              )}
                              <button type="button" className={small} onClick={() => open(staff, e, "void")}>
                                {t("void")}
                              </button>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}

                <div>
                  <button type="button" className={btn} onClick={() => open(staff, null, "add")}>
                    {t("add")}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {dialog && (
        <CorrectionDialog
          key={`${dialog.mode}:${dialog.staff.id}:${dialog.entry?.id ?? "new"}`}
          target={dialog}
          date={date}
          data={data}
          onChanged={() => load(date)}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
