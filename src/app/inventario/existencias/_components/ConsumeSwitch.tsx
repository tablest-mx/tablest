"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { setConsumeAction } from "@/app/inventario/actions";
import { btn, btnPrimary, errorText } from "@/components/ui/classes";
import { CATALOG_ERROR_KEYS } from "@/lib/catalog/error-key";

const errorKeyOf = (key: unknown) => CATALOG_ERROR_KEYS.find((k) => k === key) ?? "failed";

/**
 * Interruptor "Descuento por venta" de la sucursal. Activarlo pide confirmación con los requisitos
 * (conteo inicial y recetas); apagarlo es directo. Sin `canManage` solo muestra el estado.
 */
export default function ConsumeSwitch({
  orgId,
  branchId,
  initial,
  canManage,
}: {
  orgId: string;
  branchId: string;
  initial: boolean;
  canManage: boolean;
}) {
  const t = useTranslations("inventario.stock.consume");
  const tErr = useTranslations("inventario.errors");
  const [enabled, setEnabled] = useState(initial);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [pending, startTransition] = useTransition();

  const apply = (next: boolean) =>
    startTransition(async () => {
      setError(null);
      setNotice("");
      const res = await setConsumeAction(next, orgId, branchId);
      if (!res.ok) {
        setError(tErr(errorKeyOf(res.error)));
        return;
      }
      setEnabled(next);
      setConfirming(false);
      setNotice(next ? t("enabled") : t("disabled"));
    });

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line p-3">
      <h3 className="font-semibold">{t("title")}</h3>
      <p className="text-sm text-ink-2">{enabled ? t("on") : t("off")}</p>
      {canManage && !enabled && !confirming && (
        <>
          <p className="text-sm text-warn-ink">{t("requirements")}</p>
          <div>
            <button type="button" className={btnPrimary} onClick={() => setConfirming(true)}>
              {t("enable")}
            </button>
          </div>
        </>
      )}
      {canManage && !enabled && confirming && (
        <div role="group" aria-label={t("confirmTitle")} className="flex flex-col gap-2 rounded-lg border border-line-strong bg-surface-2 p-3">
          <p className="font-medium">{t("confirmTitle")}</p>
          <p className="text-sm">{t("confirmBody")}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnPrimary} disabled={pending} onClick={() => apply(true)}>
              {t("confirm")}
            </button>
            <button type="button" className={btn} disabled={pending} onClick={() => setConfirming(false)}>
              {t("cancel")}
            </button>
          </div>
        </div>
      )}
      {canManage && enabled && (
        <div>
          <button type="button" className={btn} disabled={pending} onClick={() => apply(false)}>
            {t("disable")}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}
      <p aria-live="polite" className="text-sm font-medium">
        {notice}
      </p>
    </div>
  );
}
