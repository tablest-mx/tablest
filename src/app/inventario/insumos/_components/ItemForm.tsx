"use client";

import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { saveItemAction } from "@/app/inventario/actions";
import { btn, btnPrimary, errorText, field, fieldBad } from "@/components/ui/classes";
import { CATALOG_ERROR_KEYS } from "@/lib/catalog/error-key";
import { validateItemForm, yieldBpsToText } from "@/lib/inventory/item-view";
import type { BaseUnit, ItemRow } from "@/lib/inventory/types";

const UNITS: BaseUnit[] = ["g", "ml", "pza"];
const errorKeyOf = (key: unknown) => CATALOG_ERROR_KEYS.find((k) => k === key) ?? "failed";

/**
 * Alta o edición de un insumo (nombre, unidad base, presentación y factor, rendimiento %). El alta
 * manda su propio uuid, reutilizado al reintentar: si el guardado llegó pero la respuesta no, el
 * reintento no duplica el insumo.
 */
export default function ItemForm({
  item,
  orgId,
  branchId,
  onDone,
}: {
  item?: ItemRow;
  orgId: string;
  branchId: string | null;
  onDone: () => void;
}) {
  const t = useTranslations("inventario.items");
  const tErr = useTranslations("inventario.errors");
  const [name, setName] = useState(item?.name ?? "");
  const [baseUnit, setBaseUnit] = useState<BaseUnit>(item?.baseUnit ?? "g");
  const [label, setLabel] = useState(item?.purchaseLabel ?? "");
  const [factor, setFactor] = useState(item ? String(item.purchaseFactor) : "");
  const [yieldPct, setYieldPct] = useState(yieldBpsToText(item?.yieldBps ?? null));
  const [bad, setBad] = useState({ name: false, label: false, factor: false, yield: false });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const newId = useRef<string | null>(null);
  const p = item ? `item-${item.id}` : "new-item";
  const unitLocked = item !== undefined && item.lastCostCc !== null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const check = validateItemForm({ name, purchaseLabel: label, purchaseFactor: factor, yieldPct });
    if (!check.ok) {
      setBad({ name: check.nameInvalid, label: check.labelInvalid, factor: check.factorInvalid, yield: check.yieldInvalid });
      return;
    }
    setBad({ name: false, label: false, factor: false, yield: false });
    if (!item && newId.current === null) newId.current = crypto.randomUUID();
    startTransition(async () => {
      const res = await saveItemAction(
        {
          id: item ? item.id : newId.current,
          name: check.name,
          baseUnit,
          purchaseLabel: check.purchaseLabel,
          purchaseFactor: check.purchaseFactor,
          kind: item?.kind ?? "raw",
          yieldBps: check.yieldBps,
        },
        orgId,
        branchId,
      );
      if (res.ok) {
        newId.current = null;
        onDone();
      } else {
        setError(tErr(errorKeyOf(res.error)));
      }
    });
  };

  const invalid = (isBad: boolean, id: string) => ({
    "aria-invalid": isBad,
    "aria-describedby": isBad ? `${id}-error` : undefined,
  });

  return (
    <form onSubmit={submit} noValidate aria-label={item ? t("editTitle", { name: item.name }) : t("addTitle")} className="flex flex-wrap items-start gap-3">
      <label htmlFor={`${p}-name`} className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
        {t("name")}
        <input id={`${p}-name`} className={bad.name ? fieldBad : field} value={name} maxLength={120} autoComplete="off" onChange={(e) => setName(e.target.value)} {...invalid(bad.name, `${p}-name`)} />
      </label>
      <label htmlFor={`${p}-unit`} className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
        {t("baseUnit")}
        <select id={`${p}-unit`} className={field} value={baseUnit} disabled={unitLocked} onChange={(e) => setBaseUnit(e.target.value as BaseUnit)}>
          {UNITS.map((u) => (
            <option key={u} value={u}>
              {t(`units.${u}`)}
            </option>
          ))}
        </select>
        {unitLocked && <span className="text-xs text-ink-2">{t("baseUnitLocked")}</span>}
      </label>
      <label htmlFor={`${p}-label`} className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
        {t("purchaseLabel")}
        <input id={`${p}-label`} className={bad.label ? fieldBad : field} value={label} maxLength={60} autoComplete="off" onChange={(e) => setLabel(e.target.value)} {...invalid(bad.label, `${p}-label`)} />
        <span className="text-xs text-ink-2">{t("purchaseLabelHint")}</span>
      </label>
      <label htmlFor={`${p}-factor`} className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
        {t("purchaseFactor")}
        <input id={`${p}-factor`} className={bad.factor ? fieldBad : field} inputMode="numeric" value={factor} autoComplete="off" onChange={(e) => setFactor(e.target.value)} {...invalid(bad.factor, `${p}-factor`)} />
        <span className="text-xs text-ink-2">{t("purchaseFactorHint")}</span>
      </label>
      <label htmlFor={`${p}-yield`} className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
        {t("yield")}
        <input id={`${p}-yield`} className={bad.yield ? fieldBad : field} inputMode="decimal" value={yieldPct} autoComplete="off" onChange={(e) => setYieldPct(e.target.value)} {...invalid(bad.yield, `${p}-yield`)} />
        <span className="text-xs text-ink-2">{t("yieldHint")}</span>
      </label>
      <div className="flex basis-full flex-wrap items-center gap-2">
        <button type="submit" disabled={pending} className={btnPrimary}>
          {pending ? t("saving") : item ? t("save") : t("add")}
        </button>
        {item && (
          <button type="button" className={btn} onClick={onDone}>
            {t("cancel")}
          </button>
        )}
      </div>
      {bad.name && <p id={`${p}-name-error`} role="alert" className={`basis-full ${errorText}`}>{t("invalidName")}</p>}
      {bad.label && <p id={`${p}-label-error`} role="alert" className={`basis-full ${errorText}`}>{t("invalidLabel")}</p>}
      {bad.factor && <p id={`${p}-factor-error`} role="alert" className={`basis-full ${errorText}`}>{t("invalidFactor")}</p>}
      {bad.yield && <p id={`${p}-yield-error`} role="alert" className={`basis-full ${errorText}`}>{t("invalidYield")}</p>}
      {error && (
        <p role="alert" className={`basis-full ${errorText}`}>
          {error}
        </p>
      )}
    </form>
  );
}
