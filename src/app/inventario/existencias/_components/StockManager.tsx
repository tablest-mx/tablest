"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { badge, btn, warnText } from "@/components/ui/classes";
import { formatCents } from "@/lib/catalog/money";
import { stockStatus } from "@/lib/inventory/stock";
import { shoppingRowsOf } from "@/lib/inventory/stock-screen";
import { totalValueCc } from "@/lib/inventory/stock-view";
import type { StockRow } from "@/lib/inventory/types";
import { formatQty } from "@/lib/inventory/units";
import ConsumeSwitch from "./ConsumeSwitch";
import LevelsForm from "./LevelsForm";
import ShoppingList from "./ShoppingList";

/** cc (centésimas de centavo) a pesos, con un solo redondeo half-up a centavos. */
const ccToCents = (cc: number) => Math.floor((cc + 50) / 100);

/**
 * Existencias de la sucursal: valuación, interruptor de descuento por venta, lista de compras
 * sugerida y la lista de insumos con su estado y niveles. Sin `canManage` todo es de lectura.
 */
export default function StockManager({
  orgId,
  branchId,
  rows,
  consumeEnabled,
  canManage,
}: {
  orgId: string;
  branchId: string;
  rows: StockRow[];
  consumeEnabled: boolean;
  canManage: boolean;
}) {
  const t = useTranslations("inventario.stock");
  const locale = useLocale() === "en" ? "en" : "es";
  const [editing, setEditing] = useState<string | null>(null);
  const unit = (u: string) => t(`unit.${u === "ml" || u === "pza" ? u : "g"}`);
  const money = (cc: number) => formatCents(ccToCents(cc), locale);

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="text-xl font-semibold">{t("title")}</h2>
        <p className="text-sm text-ink-2">{t("hint")}</p>
        {!canManage && <p className="mt-1 text-sm text-ink-2">{t("readOnly")}</p>}
      </div>

      <div className="rounded-xl bg-surface-2 p-4">
        <p className="text-sm text-ink-2">{t("total")}</p>
        <p className="tnum text-2xl font-semibold">{money(totalValueCc(rows))}</p>
        <p className="text-xs text-ink-2">{t("totalHint")}</p>
      </div>

      <ConsumeSwitch orgId={orgId} branchId={branchId} initial={consumeEnabled} canManage={canManage} />

      <ShoppingList rows={shoppingRowsOf(rows)} />

      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-sm text-ink-2">{t("empty")}</p>
      ) : (
        <ul aria-label={t("list")} className="flex flex-col gap-3">
          {rows.map((r) => {
            const status = r.negative ? "negative" : stockStatus(r.qtyMilli, r.minQtyMilli);
            const open = editing === r.itemId;
            return (
              <li key={r.itemId} className="rounded-xl border border-line p-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
                    <span className="min-w-0 break-words font-medium">
                      {r.name}
                      {status === "negative" && <span className={`${badge} ml-2 border-danger text-danger`}>{t("statusNegative")}</span>}
                      {status === "low" && <span className={`${badge} ml-2 border-warn-ink text-warn-ink`}>{t("statusLow")}</span>}
                    </span>
                    <span className="tnum text-sm font-semibold">{t("qty", { qty: formatQty(r.qtyMilli), unit: unit(r.baseUnit) })}</span>
                    {status === "negative" && <span className={warnText}>{t("negativeHint")}</span>}
                    <span className="text-sm text-ink-2">
                      {r.valueCc === null ? t("noCost") : t("value", { value: money(r.valueCc) })}
                    </span>
                    <span className="text-xs text-ink-2">
                      {r.minQtyMilli === null && r.parQtyMilli === null
                        ? t("noLevels")
                        : t("levelsShort", {
                            min: r.minQtyMilli === null ? t("none") : `${formatQty(r.minQtyMilli)} ${unit(r.baseUnit)}`,
                            par: r.parQtyMilli === null ? t("none") : `${formatQty(r.parQtyMilli)} ${unit(r.baseUnit)}`,
                          })}
                    </span>
                  </div>
                  {canManage && (
                    <button
                      type="button"
                      className={btn}
                      aria-expanded={open}
                      aria-label={t("editLevelsLabel", { name: r.name })}
                      onClick={() => setEditing(open ? null : r.itemId)}
                    >
                      {t("editLevels")}
                    </button>
                  )}
                </div>
                {open && canManage && (
                  <div className="mt-3 border-t border-line pt-3">
                    <LevelsForm
                      key={`${r.minQtyMilli}-${r.parQtyMilli}`}
                      row={r}
                      orgId={orgId}
                      branchId={branchId}
                      onClose={() => setEditing(null)}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
