"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { setItemActiveAction } from "@/app/inventario/actions";
import { btn, errorText } from "@/components/ui/classes";
import { CATALOG_ERROR_KEYS } from "@/lib/catalog/error-key";
import { formatCents } from "@/lib/catalog/money";
import { formatDay, purchaseCostCents } from "@/lib/inventory/item-view";
import type { ItemRow } from "@/lib/inventory/types";
import ItemForm from "./ItemForm";
import PriceChange from "./PriceChange";
import PriceHistory from "./PriceHistory";
import QuoteForm from "./QuoteForm";

type Panel = { id: string; kind: "quote" | "edit" | "history" } | null;
const errorKeyOf = (key: unknown) => CATALOG_ERROR_KEYS.find((k) => k === key) ?? "failed";

/**
 * Lista de insumos con el costo de hoy por presentación de compra, la variación contra la cotización
 * anterior (alza en alerta si llega al umbral), cotización rápida, edición, activar/desactivar e
 * historial. Sin `canManage` todo es de lectura: no hay formularios ni botones de escritura.
 */
export default function ItemsManager({
  orgId,
  branchId,
  items,
  riseAlertBps,
  canManage,
}: {
  orgId: string;
  branchId: string;
  items: ItemRow[];
  riseAlertBps: number;
  canManage: boolean;
}) {
  const t = useTranslations("inventario.items");
  const tErr = useTranslations("inventario.errors");
  const locale = useLocale() === "en" ? "en" : "es";
  const [panel, setPanel] = useState<Panel>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [formKey, setFormKey] = useState(0);

  const toggle = (item: ItemRow) =>
    startTransition(async () => {
      setError(null);
      const res = await setItemActiveAction(item.id, !item.active, orgId, branchId);
      if (!res.ok) setError(tErr(errorKeyOf(res.error)));
    });

  const open = (id: string, kind: "quote" | "edit" | "history") => {
    setError(null);
    setPanel(panel && panel.id === id && panel.kind === kind ? null : { id, kind });
  };
  const close = () => setPanel(null);

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="text-xl font-semibold">{t("title")}</h2>
        <p className="text-sm text-ink-2">{t("hint")}</p>
      </div>

      {canManage && (
        <div className="flex flex-col gap-2 rounded-xl border border-line p-3">
          <h3 className="font-semibold">{t("addTitle")}</h3>
          <ItemForm key={formKey} orgId={orgId} branchId={branchId} onDone={() => setFormKey((k) => k + 1)} />
        </div>
      )}

      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}

      {items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-sm text-ink-2">{t("empty")}</p>
      ) : (
        <ul aria-label={t("list")} className="flex flex-col gap-3">
          {items.map((x) => {
            const cents = purchaseCostCents(x.lastCostCc, x.purchaseFactor);
            const here = panel && panel.id === x.id ? panel.kind : null;
            return (
              <li key={x.id} className={`rounded-xl border border-line p-3 ${x.active ? "" : "opacity-70"}`}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <div className="flex min-w-0 flex-1 basis-48 flex-col">
                    <span className="min-w-0 break-words font-medium">
                      {x.name}
                      {!x.active && <span className="ml-2 rounded-full border border-line px-2 py-0.5 text-xs font-normal">{t("inactive")}</span>}
                    </span>
                    {cents === null ? (
                      <span className="text-sm font-medium text-warn-ink">
                        {t("incomplete")}
                        <span className="block text-xs font-normal text-ink-2">{t("incompleteHint")}</span>
                      </span>
                    ) : (
                      <span className="flex flex-wrap items-center gap-x-2 text-sm">
                        <span className="tnum font-semibold">{t("costPer", { cost: formatCents(cents, locale), label: x.purchaseLabel })}</span>
                        <PriceChange bps={x.changedBps} riseAlertBps={riseAlertBps} />
                        {x.quotedAt && (
                          <time dateTime={x.quotedAt} suppressHydrationWarning className="text-ink-2">
                            {t("quotedAt", { when: formatDay(x.quotedAt, locale) })}
                          </time>
                        )}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {canManage && (
                      <button type="button" className={btn} aria-expanded={here === "quote"} aria-label={t("quoteLabel", { name: x.name })} onClick={() => open(x.id, "quote")}>
                        {t("quote")}
                      </button>
                    )}
                    <button type="button" className={btn} aria-expanded={here === "history"} aria-label={t("historyLabel", { name: x.name })} onClick={() => open(x.id, "history")}>
                      {t("history")}
                    </button>
                    {canManage && (
                      <>
                        <button type="button" className={btn} aria-expanded={here === "edit"} aria-label={t("editLabel", { name: x.name })} onClick={() => open(x.id, "edit")}>
                          {t("edit")}
                        </button>
                        <button
                          type="button"
                          className={btn}
                          disabled={pending}
                          aria-label={t(x.active ? "deactivateLabel" : "activateLabel", { name: x.name })}
                          onClick={() => toggle(x)}
                        >
                          {x.active ? t("deactivate") : t("activate")}
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {here && (
                  <div className="mt-3 border-t border-line pt-3">
                    {here === "quote" && canManage && (
                      <QuoteForm item={x} orgId={orgId} branchId={branchId} riseAlertBps={riseAlertBps} onClose={close} />
                    )}
                    {here === "edit" && canManage && <ItemForm item={x} orgId={orgId} branchId={branchId} onDone={close} />}
                    {here === "history" && (
                      <PriceHistory item={x} orgId={orgId} branchId={branchId} riseAlertBps={riseAlertBps} onClose={close} />
                    )}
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
