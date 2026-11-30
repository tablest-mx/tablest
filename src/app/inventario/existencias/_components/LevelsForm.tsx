"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { setLevelsAction } from "@/app/inventario/actions";
import { btn, btnPrimary, errorText, field, fieldBad } from "@/components/ui/classes";
import { CATALOG_ERROR_KEYS } from "@/lib/catalog/error-key";
import { validateLevels } from "@/lib/inventory/stock-screen";
import type { StockRow } from "@/lib/inventory/types";
import { formatQty } from "@/lib/inventory/units";

const errorKeyOf = (key: unknown) => CATALOG_ERROR_KEYS.find((k) => k === key) ?? "failed";
const textOf = (milli: number | null) => (milli === null ? "" : formatQty(milli));

/** Mínimo y par de un insumo en la sucursal (solo quien administra). Vacío quita el nivel. */
export default function LevelsForm({
  row,
  orgId,
  branchId,
  onClose,
}: {
  row: StockRow;
  orgId: string;
  branchId: string;
  onClose: () => void;
}) {
  const t = useTranslations("inventario.stock");
  const tErr = useTranslations("inventario.errors");
  const [min, setMin] = useState(textOf(row.minQtyMilli));
  const [par, setPar] = useState(textOf(row.parQtyMilli));
  const [flags, setFlags] = useState({ minInvalid: false, parInvalid: false, orderInvalid: false });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const id = `levels-${row.itemId}`;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaved(false);
    const check = validateLevels(min, par);
    if (!check.ok) {
      setFlags({ minInvalid: check.minInvalid, parInvalid: check.parInvalid, orderInvalid: check.orderInvalid });
      return;
    }
    setFlags({ minInvalid: false, parInvalid: false, orderInvalid: false });
    startTransition(async () => {
      const res = await setLevelsAction({ itemId: row.itemId, minQty: check.minQty, parQty: check.parQty }, orgId, branchId);
      if (!res.ok) {
        setError(res.error === "not_found" ? t("firstQuote") : tErr(errorKeyOf(res.error)));
        return;
      }
      setSaved(true);
    });
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-wrap items-start gap-3">
      <label htmlFor={`${id}-min`} className="flex min-w-0 flex-1 basis-36 flex-col gap-1 text-sm">
        {t("minLabel")}
        <input
          id={`${id}-min`}
          className={flags.minInvalid ? fieldBad : field}
          inputMode="decimal"
          autoComplete="off"
          value={min}
          aria-invalid={flags.minInvalid}
          onChange={(e) => setMin(e.target.value)}
        />
      </label>
      <label htmlFor={`${id}-par`} className="flex min-w-0 flex-1 basis-36 flex-col gap-1 text-sm">
        {t("parLabel")}
        <input
          id={`${id}-par`}
          className={flags.parInvalid || flags.orderInvalid ? fieldBad : field}
          inputMode="decimal"
          autoComplete="off"
          value={par}
          aria-invalid={flags.parInvalid || flags.orderInvalid}
          onChange={(e) => setPar(e.target.value)}
        />
      </label>
      <p className="basis-full text-xs text-ink-2">{t("levelsHint")}</p>
      {(flags.minInvalid || flags.parInvalid) && (
        <p role="alert" className={`basis-full ${errorText}`}>
          {t("invalidLevel")}
        </p>
      )}
      {flags.orderInvalid && (
        <p role="alert" className={`basis-full ${errorText}`}>
          {t("invalidOrder")}
        </p>
      )}
      {error && (
        <p role="alert" className={`basis-full ${errorText}`}>
          {error}
        </p>
      )}
      <p aria-live="polite" className="basis-full text-sm font-medium">
        {saved ? t("saved") : ""}
      </p>
      <div className="flex basis-full flex-wrap gap-2">
        <button type="submit" className={btnPrimary} disabled={pending}>
          {pending ? t("saving") : t("save")}
        </button>
        <button type="button" className={btn} onClick={onClose}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}
