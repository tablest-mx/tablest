"use client";

import { useTranslations } from "next-intl";
import { useSyncExternalStore } from "react";
import { btn, errorText } from "@/components/ui/classes";
import { getPrintQueue, printQueueServerState, printQueueState, subscribePrintQueue } from "./print-manager";

/**
 * Aviso global y discreto de impresiones fallidas (va en el layout raíz): se ve en cualquier
 * pantalla, aunque la que pidió la impresión ya no esté. "Reintentar" vuelve a encolar los
 * trabajos fallidos; "Cerrar" los descarta. Nada más cambia: la acción que lo originó ya terminó.
 */
export default function PrintNotice() {
  const t = useTranslations("print");
  const { failed } = useSyncExternalStore(subscribePrintQueue, printQueueState, printQueueServerState);
  if (failed.length === 0) return null;
  return (
    <div
      role="alert"
      data-print-notice=""
      className="fixed inset-x-4 bottom-4 z-50 flex flex-wrap items-center gap-3 rounded-xl border border-danger bg-surface p-3 print:hidden sm:left-auto sm:max-w-md"
    >
      <p className={`${errorText} min-w-0 flex-1`}>
        {failed.length > 1 ? t("failedMany", { count: failed.length }) : t("failed")}
      </p>
      <button type="button" className={btn} onClick={() => getPrintQueue()?.retry()}>
        {t("retry")}
      </button>
      <button type="button" className={btn} onClick={() => getPrintQueue()?.dismiss()}>
        {t("dismiss")}
      </button>
    </div>
  );
}
