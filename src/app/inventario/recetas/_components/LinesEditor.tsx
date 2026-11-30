"use client";

import { useTranslations } from "next-intl";
import { btn, btnSquare, fieldFixed } from "@/components/ui/classes";
import { draftQty, potToPortionMilli, type LineDraft } from "@/lib/inventory/recipe-view";
import { formatQty } from "@/lib/inventory/units";
import type { AppliesTo, BaseUnit } from "@/lib/inventory/types";

export type EditorItem = { id: string; name: string; baseUnit: BaseUnit; active: boolean };

const APPLIES: { value: AppliesTo; key: "appliesAll" | "appliesDineIn" | "appliesTakeout" }[] = [
  { value: "all", key: "appliesAll" },
  { value: "dine_in", key: "appliesDineIn" },
  { value: "takeout", key: "appliesTakeout" },
];

let counter = 0;
const newKey = () => `new-${++counter}`;

/**
 * Renglones de insumo con cantidad (g/ml/pza) o captura por olla (kg de crudo ÷ porciones,
 * calculado en pantalla). `withApplies` agrega mesa/llevar (solo en la receta base del producto).
 * Sin `disabled` el renglón se puede quitar y agregar; con él todo es de solo lectura.
 */
export default function LinesEditor({
  id,
  items,
  drafts,
  onChange,
  withApplies,
  disabled,
  invalid,
}: {
  id: string;
  items: EditorItem[];
  drafts: LineDraft[];
  onChange: (next: LineDraft[]) => void;
  withApplies: boolean;
  disabled: boolean;
  invalid: string[];
}) {
  const t = useTranslations("inventario.recipes");
  const unitOf = new Map(items.map((i) => [i.id, i.baseUnit]));
  const patch = (key: string, p: Partial<LineDraft>) => onChange(drafts.map((d) => (d.key === key ? { ...d, ...p } : d)));

  return (
    <div className="flex flex-col gap-2">
      <ul aria-label={t("line.label")} className="flex flex-col gap-2">
        {drafts.map((d, n) => {
          const unit: BaseUnit = unitOf.get(d.itemId) ?? "g";
          const bad = invalid.includes(d.key);
          const potMilli = d.pot ? potToPortionMilli(d.pot.potText, d.pot.portionsText, unit) : null;
          const options = items.filter((i) => i.active || i.id === d.itemId);
          return (
            <li key={d.key} className={`flex flex-col gap-2 rounded-lg border p-2 ${bad ? "border-danger" : "border-line"}`}>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  id={`${id}-item-${n}`}
                  aria-label={t("line.item")}
                  aria-invalid={bad}
                  disabled={disabled}
                  className={`${fieldFixed} min-w-0 flex-1 basis-40`}
                  value={d.itemId}
                  onChange={(e) => patch(d.key, { itemId: e.target.value })}
                >
                  <option value="">{t("line.choose")}</option>
                  {options.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </select>
                {!d.pot && (
                  <>
                    <input
                      id={`${id}-qty-${n}`}
                      inputMode="decimal"
                      aria-label={t("line.qty", { unit: t(`units.${unit}`) })}
                      aria-invalid={bad}
                      disabled={disabled}
                      className={`${fieldFixed} w-28`}
                      value={d.qtyText}
                      onChange={(e) => patch(d.key, { qtyText: e.target.value })}
                    />
                    <span className="text-sm text-ink-2">{t(`units.${unit}`)}</span>
                  </>
                )}
                {withApplies && (
                  <select
                    aria-label={t("line.appliesTo")}
                    disabled={disabled}
                    className={`${fieldFixed} w-48 max-w-full`}
                    value={d.appliesTo}
                    onChange={(e) => patch(d.key, { appliesTo: e.target.value as AppliesTo })}
                  >
                    {APPLIES.map((a) => (
                      <option key={a.value} value={a.value}>
                        {t(`line.${a.key}`)}
                      </option>
                    ))}
                  </select>
                )}
                {!disabled && (
                  <>
                    <button
                      type="button"
                      className={btn}
                      onClick={() =>
                        patch(
                          d.key,
                          d.pot
                            ? { pot: null, qtyText: potMilli !== null ? formatQty(potMilli) : d.qtyText }
                            : { pot: { potText: "", portionsText: "" } },
                        )
                      }
                    >
                      {d.pot ? t("line.useDirect") : t("line.usePot")}
                    </button>
                    <button
                      type="button"
                      className={btnSquare}
                      aria-label={t("line.removeAria", { n: n + 1 })}
                      onClick={() => onChange(drafts.filter((x) => x.key !== d.key))}
                    >
                      ×
                    </button>
                  </>
                )}
              </div>
              {d.pot && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <input
                    inputMode="decimal"
                    aria-label={t("line.potQty", { unit: t(`potUnits.${unit}`) })}
                    placeholder={t("line.potQty", { unit: t(`potUnits.${unit}`) })}
                    aria-invalid={bad}
                    disabled={disabled}
                    className={`${fieldFixed} w-56 max-w-full`}
                    value={d.pot.potText}
                    onChange={(e) => patch(d.key, { pot: { ...d.pot!, potText: e.target.value } })}
                  />
                  <span aria-hidden="true">÷</span>
                  <input
                    inputMode="numeric"
                    aria-label={t("line.potPortions")}
                    placeholder={t("line.potPortions")}
                    aria-invalid={bad}
                    disabled={disabled}
                    className={`${fieldFixed} w-48 max-w-full`}
                    value={d.pot.portionsText}
                    onChange={(e) => patch(d.key, { pot: { ...d.pot!, portionsText: e.target.value } })}
                  />
                  <span role="status" className="tnum text-ink-2">
                    {potMilli !== null && draftQty(d, unit) !== null
                      ? t("line.potResult", { qty: formatQty(potMilli), unit: t(`units.${unit}`) })
                      : t("line.potPending")}
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!disabled && (
        <div>
          <button
            type="button"
            className={btn}
            onClick={() => onChange([...drafts, { key: newKey(), itemId: "", qtyText: "", appliesTo: "all", pot: null }])}
          >
            {t("line.add")}
          </button>
        </div>
      )}
    </div>
  );
}
