"use client";

import { useTranslations } from "next-intl";
import { statusLabelKey } from "@/lib/print/jobs";
import type { RoundPrintStatus as Entry } from "@/lib/print/stations-service";
import { btn } from "../../../_components/ui";

const STYLE = {
  queued: "border-line bg-surface text-ink",
  offline: "border-warn bg-due-bg text-warn-ink",
  printing: "border-line bg-surface text-ink",
  printed: "border-accent bg-success-bg text-accent",
  failed: "border-warn bg-due-bg text-warn-ink",
} as const;

/**
 * Estado de impresión de la comanda de una ronda (En cola, Estación sin conexión, Imprimiendo,
 * Impreso, Falló). Siempre con texto, no solo color. Solo Falló ofrece Reintentar.
 */
export default function RoundPrintStatus({
  entry,
  onRetry,
  busy = false,
}: {
  entry: Entry;
  onRetry: (jobId: string) => void;
  busy?: boolean;
}) {
  const t = useTranslations("print.status");
  const key = statusLabelKey(entry.state, entry.online);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span
        className={`rounded-full border px-3 py-1 text-sm font-semibold ${STYLE[key]}`}
        data-print-status={key}
        {...(key === "failed" ? { role: "alert" } : { role: "status" })}
      >
        <span className="sr-only">{t("prefix")} </span>
        {t(key)}
        {entry.stationName ? <span className="font-normal"> · {entry.stationName}</span> : null}
      </span>
      {entry.state === "failed" && (
        <button
          type="button"
          className={btn}
          disabled={busy}
          aria-label={t("retryLabel", { round: entry.round })}
          onClick={() => onRetry(entry.jobId)}
        >
          {t("retry")}
        </button>
      )}
    </span>
  );
}
