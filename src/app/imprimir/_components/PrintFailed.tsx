"use client";

import { useTranslations } from "next-intl";
import { btn, errorText } from "@/components/ui/classes";

/** Aviso de impresión fallida con "Reintentar". Nada más cambia: la acción que lo originó ya terminó. */
export default function PrintFailed({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations("print");
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3">
      <p className={errorText}>{t("failed")}</p>
      <button type="button" className={btn} onClick={onRetry}>
        {t("retry")}
      </button>
    </div>
  );
}
