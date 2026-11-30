"use client";

import { useLocale, useTranslations } from "next-intl";
import { btn, btnPrimary, errorText } from "@/components/ui/classes";

export type StationStatusProps = {
  stationName: string;
  connection: "ok" | "error";
  paused: boolean;
  busy: boolean;
  /** Trabajos reclamados que aún no terminan de imprimir (0 o 1: se reclama de uno en uno). */
  pendingCount: number;
  printedCount: number;
  lastPrinted: { jobId: string; round: number; at: number } | null;
  errors: { jobId: string; round: number }[];
  /** Mostrar "Imprimir prueba" (el ticket de prueba solo lo abre dueño o gerente con correo). */
  canTest: boolean;
  onRetry: (jobId: string) => void;
  onTest: () => void;
  /** Zona horaria de la hora mostrada; sin ella, la del equipo. */
  timeZone?: string;
};

/** Estado visible de la estación: semáforo, pendientes, último impreso, errores y aviso de kiosco. */
export default function StationStatus(p: StationStatusProps) {
  const t = useTranslations("print.station");
  const locale = useLocale();
  const state = p.paused ? "paused" : p.connection === "error" ? "offline" : "online";
  const dot = state === "online" ? "bg-accent" : state === "paused" ? "bg-warn" : "bg-danger";
  const time = (ms: number) =>
    new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: p.timeZone }).format(ms);

  return (
    <section className="flex flex-col gap-5" aria-label={t("title")}>
      <p className="text-base text-ink-2">{t("intro")}</p>

      <div className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-4">
        <p className="text-lg font-semibold">{t("stationName", { name: p.stationName })}</p>
        <p role="status" className="flex items-center gap-2 text-base font-semibold">
          <span aria-hidden="true" className={`inline-block size-3 rounded-full ${dot}`} />
          {state === "online" ? t("online") : state === "paused" ? t("paused") : t("offline")}
        </p>
        <p className="text-base text-ink-2">{p.busy ? t("printing") : t("idle")}</p>
        <p className="text-base text-ink-2">{t("pending", { count: p.pendingCount })}</p>
        <p className="text-base text-ink-2">{t("printedCount", { count: p.printedCount })}</p>
        <p className="text-base text-ink-2">
          {p.lastPrinted
            ? t("lastPrinted", { round: p.lastPrinted.round, time: time(p.lastPrinted.at) })
            : t("noneYet")}
        </p>
      </div>

      {p.errors.length > 0 && (
        <div role="alert" className="flex flex-col gap-2 rounded-xl border border-danger bg-surface p-4">
          <p className={`${errorText} font-semibold`}>{t("errorsTitle")}</p>
          <ul className="flex flex-col gap-2">
            {p.errors.map((e) => (
              <li key={e.jobId} className="flex flex-wrap items-center justify-between gap-3">
                <span className="min-w-0 break-words">{t("errorItem", { round: e.round })}</span>
                <button type="button" className={btnPrimary} onClick={() => p.onRetry(e.jobId)}>
                  {t("retry")}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {p.canTest && (
        <div className="flex flex-col items-start gap-2">
          <button type="button" className={btn} onClick={p.onTest}>
            {t("test")}
          </button>
          <p className="text-sm text-ink-3">{t("testHint")}</p>
        </div>
      )}

      <div className="rounded-xl border border-line bg-surface-2 p-4">
        <p className="font-semibold">{t("kioskTitle")}</p>
        <p className="mt-1 text-sm text-ink-2">{t("kioskBody")}</p>
      </div>
    </section>
  );
}
