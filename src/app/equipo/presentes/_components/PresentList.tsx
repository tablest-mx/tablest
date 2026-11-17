"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { btn, card, errorText } from "@/app/caja/_components/ui";
import { formatClockTime } from "@/lib/clock/pad-state";
import type { PresentList as PresentData } from "@/lib/clock/service";
import { presentLate, presentSort } from "@/lib/clock/team-view";
import { usePolling } from "@/lib/orders/use-polling";
import { listPresentAction } from "../../actions";

const POLL_MS = 30_000;

/** Lista de quien está dentro; se refresca sola cada 30 s. Las horas van en la zona de la sucursal. */
export default function PresentList({ initial }: { initial: PresentData }) {
  const t = useTranslations("equipo.present");
  const locale = useLocale() === "en" ? "en" : "es";
  const [data, setData] = useState(initial);
  const [stale, setStale] = useState(false);

  const { refreshNow } = usePolling(async () => {
    // Lanza ante un `!ok` para que el sondeo cuente el fallo y aplique el retroceso.
    const r = await listPresentAction();
    if (!r.ok) {
      setStale(true);
      throw new Error("refresh");
    }
    setStale(false);
    setData(r.data);
  }, POLL_MS);

  const rows = presentSort(data.rows);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={btn} onClick={refreshNow}>
          {t("refresh")}
        </button>
        {stale && (
          <p role="alert" className={errorText}>
            {t("refreshError")}
          </p>
        )}
      </div>
      {rows.length === 0 ? (
        <p>{t("empty")}</p>
      ) : (
        <ul aria-label={t("list")} className="flex flex-col gap-2">
          {rows.map((r) => {
            const late = presentLate(r, data.timezone, data.late_tolerance_min);
            return (
              <li key={r.entry_id} className={`${card} flex min-w-0 flex-col gap-1`}>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="min-w-0 break-words text-lg font-medium">{r.name}</span>
                  {r.role_title && <span className="min-w-0 break-words text-sm opacity-80">{r.role_title}</span>}
                  {r.inactive && (
                    <span className="rounded-md border border-red-700 px-2 py-0.5 text-xs font-medium text-red-700 dark:border-red-400 dark:text-red-400">
                      {t("inactive")}
                    </span>
                  )}
                </div>
                <p className="text-sm">{t("since", { time: formatClockTime(r.in_at, locale, data.timezone) })}</p>
                <p className="text-sm">
                  {late === null ? (
                    t("noShift")
                  ) : (
                    <>
                      {r.starts_at && <span className="opacity-80">{t("shiftAt", { time: r.starts_at })} · </span>}
                      {late > 0 ? (
                        <span className="font-medium text-red-700 dark:text-red-400">{t("late", { min: late })}</span>
                      ) : (
                        t("onTime")
                      )}
                    </>
                  )}
                </p>
                {r.inactive && <p className={errorText}>{t("inactiveHint")}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
