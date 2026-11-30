"use client";

import { useTranslations } from "next-intl";
import { btnPrimary, errorText } from "@/components/ui/classes";

/** Botón Guardar con su aviso y sus errores; no pinta nada en solo lectura. */
export default function SaveBar({
  canManage,
  pending,
  saved,
  error,
  invalidMessage,
}: {
  canManage: boolean;
  pending: boolean;
  saved: boolean;
  error: string | null;
  invalidMessage: string | null;
}) {
  const t = useTranslations("inventario.recipes");
  if (!canManage) return null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={btnPrimary}>
          {pending ? t("saving") : t("save")}
        </button>
        {saved && (
          <span role="status" className="text-sm">
            {t("saved")}
          </span>
        )}
      </div>
      {invalidMessage && (
        <p role="alert" className={errorText}>
          {invalidMessage}
        </p>
      )}
      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}
    </div>
  );
}
