"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { priceHistoryAction } from "@/app/inventario/actions";
import { btn, errorText } from "@/components/ui/classes";
import { CATALOG_ERROR_KEYS } from "@/lib/catalog/error-key";
import { formatCents } from "@/lib/catalog/money";
import { formatDay, purchaseCostCents } from "@/lib/inventory/item-view";
import type { ItemRow, PriceLogRow } from "@/lib/inventory/types";
import PriceChange from "./PriceChange";

export type HistoryState =
  | { status: "loading" }
  | { status: "ready"; rows: PriceLogRow[] }
  | { status: "error"; error: string };

const errorKeyOf = (key: unknown) => CATALOG_ERROR_KEYS.find((k) => k === key) ?? "failed";

/** Lista de cotizaciones de un insumo con sus tres estados. Presentacional. */
export function PriceHistoryView({
  state,
  item,
  riseAlertBps,
}: {
  state: HistoryState;
  item: ItemRow;
  riseAlertBps: number;
}) {
  const t = useTranslations("inventario.items");
  const tErr = useTranslations("inventario.errors");
  const locale = useLocale() === "en" ? "en" : "es";
  if (state.status === "loading") {
    return (
      <p role="status" className="text-sm text-ink-2">
        {t("historyLoading")}
      </p>
    );
  }
  if (state.status === "error") {
    return (
      <p role="alert" className={errorText}>
        {tErr(errorKeyOf(state.error))}
      </p>
    );
  }
  if (state.rows.length === 0) return <p className="text-sm text-ink-2">{t("historyEmpty")}</p>;
  return (
    <ul aria-label={t("historyLabel", { name: item.name })} className="flex flex-col divide-y divide-line">
      {state.rows.map((r) => {
        const cents = purchaseCostCents(r.costCc, item.purchaseFactor);
        return (
          <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
            <time dateTime={r.createdAt} suppressHydrationWarning className="text-ink-2">
              {formatDay(r.createdAt, locale)}
            </time>
            <span className="tnum font-medium">
              {cents === null ? "—" : t("costPer", { cost: formatCents(cents, locale), label: item.purchaseLabel })}
            </span>
            <PriceChange bps={r.changedBps} riseAlertBps={riseAlertBps} />
            <span className="rounded-full border border-line px-2 py-0.5 text-xs">{t(`source.${r.source}`)}</span>
            {r.createdByName && <span className="text-ink-2">{t("by", { name: r.createdByName })}</span>}
            {r.note && <span className="min-w-0 break-words text-ink-2">{r.note}</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** Historial de precios de un insumo: se pide al abrir el panel. */
export default function PriceHistory({
  item,
  orgId,
  branchId,
  riseAlertBps,
  onClose,
}: {
  item: ItemRow;
  orgId: string;
  branchId: string;
  riseAlertBps: number;
  onClose: () => void;
}) {
  const t = useTranslations("inventario.items");
  const [state, setState] = useState<HistoryState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    priceHistoryAction(item.id, orgId, branchId)
      .then((res) => {
        if (!cancelled) setState(res.ok ? { status: "ready", rows: res.data } : { status: "error", error: res.error });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "error", error: "failed" });
      });
    return () => {
      cancelled = true;
    };
  }, [item.id, orgId, branchId]);

  return (
    <section aria-label={t("historyTitle", { name: item.name })} className="flex flex-col gap-2">
      <PriceHistoryView state={state} item={item} riseAlertBps={riseAlertBps} />
      <div>
        <button type="button" className={btn} onClick={onClose}>
          {t("close")}
        </button>
      </div>
    </section>
  );
}
