"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRef, useState } from "react";
import { formatCents } from "@/lib/catalog/money";
import { manualDiscount, visiblePromotions, visibleRewards } from "@/lib/orders/account-state";
import { boardErrorKey, type OrderErrorKey } from "@/lib/orders/errors";
import { formatWhen } from "@/lib/orders/format-when";
import { receiptTotals, refundable, saleStatus } from "@/lib/orders/sale-view";
import type { SaleDetail } from "@/lib/orders/service";
import { takeoutLabel } from "@/lib/orders/tables-view";
import { useMounted } from "@/lib/orders/use-mounted";
import { usePolling } from "@/lib/orders/use-polling";
import { comandaUrl, reciboUrl, reprintRounds } from "@/lib/print/frame";
import { getSaleAction } from "../../../checkout-actions";
import { btn, btnPrimary, card, errorText, moneyText } from "../../../_components/ui";
import { usePrint } from "../../../../imprimir/_components/usePrint";
import RefundDialog from "./RefundDialog";

const POLL_MS = 10000;

/**
 * Recibo en pantalla de una venta cobrada (no hay impresión): folio, fecha y hora, mesa o para
 * llevar, cliente, líneas con opciones, promociones y descuento, totales, pagos con propina y
 * cambio, reembolsos y estado. Las cifras son las que guardó el cobro; nada se recalcula aquí.
 * La carga inicial llega del servidor; el sondeo la mantiene al día (otra caja puede reembolsar).
 */
export default function SaleReceipt({
  initialSale,
  tableName,
  canRefundDirect,
}: {
  initialSale: SaleDetail;
  tableName: string | null;
  /** Tiene `sale.refund`: reembolsa sin pedir a un gerente. */
  canRefundDirect: boolean;
}) {
  const t = useTranslations("caja.sale");
  const tCaja = useTranslations("caja");
  const tPrint = useTranslations("print");
  const { print } = usePrint();
  const locale = useLocale() === "en" ? "en" : "es";
  const mounted = useMounted();
  const money = (cents: number) => formatCents(cents, locale);

  const [sale, setSale] = useState(initialSale);
  const saleRef = useRef(initialSale);
  const [pollError, setPollError] = useState<OrderErrorKey | null>(null);
  const [refunding, setRefunding] = useState(false);

  /** Nunca retrocede: una lectura con menos reembolsos que la actual es vieja. */
  const apply = (next: SaleDetail) => {
    if (next.refunds.length < saleRef.current.refunds.length) return;
    saleRef.current = next;
    setSale(next);
  };

  const reload = async (): Promise<boolean> => {
    try {
      const r = await getSaleAction(sale.id);
      if (r.ok) apply(r.data);
      return r.ok;
    } catch {
      // el sondeo lo reintenta
      return false;
    }
  };

  // Tras un reembolso de resultado ambiguo no se reembolsa nada más hasta recargar la venta y
  // ver lo acumulado (revisión T12 I1); si la recarga falla, se ofrece reintentarla.
  const [hold, setHold] = useState<"reloading" | "failed" | null>(null);
  const checkAfterAmbiguous = async () => {
    setHold("reloading");
    setHold((await reload()) ? null : "failed");
  };

  usePolling(async () => {
    // Lanza ante un `!ok` para que el sondeo cuente el fallo y aplique el retroceso.
    const r = await getSaleAction(sale.id);
    if (!r.ok) {
      setPollError(boardErrorKey(r.error));
      throw new Error("refresh");
    }
    setPollError(null);
    apply(r.data);
  }, POLL_MS);

  const totals = receiptTotals(sale);
  const status = saleStatus(sale);
  const left = refundable(sale);
  const canRefund = left.amountCents > 0 || left.tipCents > 0;
  const lines = sale.lines.filter((l) => l.status === "active");
  const promotions = visiblePromotions(sale);
  const rewards = visibleRewards(sale).filter((a) => a.amount_cents > 0);
  const manual = manualDiscount(sale);
  const isTakeout = sale.kind === "takeout" || sale.table_id === null;
  const place = isTakeout
      ? takeoutLabel(sale, tCaja("takeoutWord"))
      : (tableName ?? t("tableFallback"));
  const row = "flex justify-between gap-3";

  return (
    <div className="flex w-full flex-col gap-4">
      {pollError &&
        (pollError === "no_device" || pollError === "forbidden" || pollError === "not_found" ? (
          <p role="alert" className={errorText}>
            {t(`errors.${pollError}`)}
          </p>
        ) : (
          <p role="status" className="text-sm text-ink-2">
            {t("refreshFailed")}
          </p>
        ))}

      <section aria-label={t("title")} className={`${card} flex flex-col gap-3`}>
        <header className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-3xl font-semibold">{t("folio", { folio: sale.folio })}</h1>
            <span
              className={`rounded-lg border px-3 py-1 text-sm font-medium ${status === "paid" ? "border-line bg-surface-2 text-ink" : "border-warn bg-due-bg text-warn-ink"}`}
            >
              {t(`status.${status}`)}
            </span>
          </div>
          <p className="min-h-6 text-sm text-ink-2">{mounted ? formatWhen(sale.closed_at, locale) : ""}</p>
          <p className="break-words font-medium">{place}</p>
          {sale.customer_name && !isTakeout && <p className="break-words">{t("customer", { name: sale.customer_name })}</p>}
        </header>

        <div className="flex flex-col gap-2 border-t border-line pt-3">
          <h2 className="text-lg font-semibold">{t("linesTitle")}</h2>
          <ul className="flex flex-col gap-2">
            {lines.map((l) => (
              <li key={l.id} className="flex flex-col gap-0.5">
                <p className={row}>
                  <span className="min-w-0 break-words">{t("lineQty", { qty: l.qty, name: l.name_snapshot })}</span>
                  <span className={`${moneyText} shrink-0`}>{money(l.line_total_cents)}</span>
                </p>
                {l.modifiers.map((m) => (
                  <p key={m.id} className="break-words pl-4 text-sm text-ink-2">
                    {t("lineOption", { name: m.name_snapshot })}
                  </p>
                ))}
                {l.note && <p className="break-words pl-4 text-sm text-ink-2">{t("lineNote", { note: l.note })}</p>}
              </li>
            ))}
          </ul>
          {(promotions.length > 0 || rewards.length > 0 || manual) && (
            <ul className="flex flex-col gap-1 border-t border-line pt-2">
              {promotions.map((a) => (
                <li key={a.promotion_id ?? a.id} className={row}>
                  <span className="min-w-0 break-words">{t("promotion", { name: a.name ?? "" })}</span>
                  <span className={`${moneyText} shrink-0`}>-{money(a.amount_cents)}</span>
                </li>
              ))}
              {rewards.map((a) => (
                <li key={a.id} className={row}>
                  <span className="min-w-0 break-words">{t("reward", { name: a.name ?? "" })}</span>
                  <span className={`${moneyText} shrink-0`}>-{money(a.amount_cents)}</span>
                </li>
              ))}
              {manual && (
                <li className="flex flex-col gap-0.5">
                  <p className={row}>
                    <span>{t("discountManual")}</span>
                    <span className={`${moneyText} shrink-0`}>-{money(manual.amount_cents)}</span>
                  </p>
                  {manual.reason && (
                    <p className="break-words pl-4 text-sm text-ink-2">{t("discountReason", { reason: manual.reason })}</p>
                  )}
                </li>
              )}
            </ul>
          )}
        </div>

        <div className="flex flex-col gap-1 border-t border-line pt-3">
          {totals.discountCents > 0 && (
            <>
              <p className={row}>
                <span>{t("gross")}</span>
                <span className={moneyText}>{money(totals.grossCents)}</span>
              </p>
              <p className={row}>
                <span>{t("discounts")}</span>
                <span className={moneyText}>-{money(totals.discountCents)}</span>
              </p>
            </>
          )}
          <p className={row}>
            <span>{t("subtotal")}</span>
            <span className={moneyText}>{money(totals.subtotalCents)}</span>
          </p>
          <p className={row}>
            <span>{t("tax")}</span>
            <span className={moneyText}>{money(totals.taxCents)}</span>
          </p>
          <p className={`${row} text-xl font-semibold`}>
            <span>{t("total")}</span>
            <span className={moneyText}>{money(totals.totalCents)}</span>
          </p>
          {totals.tipCents > 0 && (
            <>
              <p className={row}>
                <span>{t("tips")}</span>
                <span className={moneyText}>{money(totals.tipCents)}</span>
              </p>
              <p className={`${row} font-semibold`}>
                <span>{t("grandTotal")}</span>
                <span className={moneyText}>{money(totals.totalCents + totals.tipCents)}</span>
              </p>
            </>
          )}
        </div>

        <div className="flex flex-col gap-2 border-t border-line pt-3">
          <h2 className="text-lg font-semibold">{t("paymentsTitle")}</h2>
          <ul className="flex flex-col gap-2">
            {sale.payments.map((p) => (
              <li key={p.id} className="flex flex-col gap-0.5">
                <p className={row}>
                  <span>{t(`methods.${p.method}`)}</span>
                  <span className={`${moneyText} shrink-0`}>{money(p.amount_cents)}</span>
                </p>
                {p.tip_cents > 0 && <p className={`${moneyText} pl-4 text-sm`}>{t("paymentTip", { amount: money(p.tip_cents) })}</p>}
                {p.received_cents !== null && (
                  <p className={`${moneyText} pl-4 text-sm`}>{t("received", { amount: money(p.received_cents) })}</p>
                )}
                {p.change_cents > 0 && <p className={`${moneyText} pl-4 text-sm`}>{t("change", { amount: money(p.change_cents) })}</p>}
                {p.reference && (
                  <p className="break-words pl-4 text-sm text-ink-2">{t("reference", { reference: p.reference })}</p>
                )}
              </li>
            ))}
          </ul>
          {totals.changeCents > 0 && (
            <p className={`${row} font-semibold`}>
              <span>{t("changeTotal")}</span>
              <span className={moneyText}>{money(totals.changeCents)}</span>
            </p>
          )}
        </div>

        {sale.refunds.length > 0 && (
          <div className="flex flex-col gap-2 border-t border-line pt-3">
            <h2 className="text-lg font-semibold">{t("refundsTitle")}</h2>
            <ul className="flex flex-col gap-2">
              {sale.refunds.map((r) => (
                <li key={r.id} className="flex flex-col gap-0.5">
                  <p className={row}>
                    <span className={moneyText}>{t("refundLine", { amount: money(r.amount_cents), method: t(`methods.${r.method}`) })}</span>
                    {mounted && <span className="shrink-0 text-sm text-ink-2">{formatWhen(r.created_at, locale)}</span>}
                  </p>
                  {r.tip_cents > 0 && <p className={`${moneyText} pl-4 text-sm`}>{t("refundTip", { amount: money(r.tip_cents) })}</p>}
                  <p className="break-words pl-4 text-sm text-ink-2">{t("refundReason", { reason: r.reason })}</p>
                </li>
              ))}
            </ul>
            <p className={`${moneyText} font-semibold`}>{t("refundedTotal", { amount: money(sale.refunded_cents) })}</p>
            {sale.refunded_tip_cents > 0 && <p className={moneyText}>{t("refundedTip", { amount: money(sale.refunded_tip_cents) })}</p>}
          </div>
        )}
      </section>

      <div className="flex flex-col gap-2">
        {canRefund ? (
          <>
            <p className={`${moneyText} text-sm`}>{t("refundLeft", { amount: money(left.amountCents), tip: money(left.tipCents) })}</p>
            <button type="button" className={btnPrimary} onClick={() => setRefunding(true)}>
              {t("refund.open")}
            </button>
          </>
        ) : (
          <p className="text-sm">{t("noRefundLeft")}</p>
        )}
        <button type="button" className={btn} onClick={() => print(reciboUrl(sale.id))}>
          {tPrint("printReceipt")}
        </button>
        {reprintRounds(sale.lines).map((round) => (
          <button
            key={round}
            type="button"
            className={btn}
            aria-label={tPrint("reprintComandaLabel", { round })}
            onClick={() => print(comandaUrl(sale.id, round, { reprint: true }))}
          >
            {tPrint("reprintComandaRound", { round })}
          </button>
        ))}
        <div className="flex flex-wrap gap-2">
          <Link href="/caja/ventas" className={`${btn} flex-1`}>
            {t("backSales")}
          </Link>
          <Link href="/caja" className={`${btn} flex-1`}>
            {t("back")}
          </Link>
        </div>
      </div>

      {refunding && (
        <RefundDialog
          sale={sale}
          canRefundDirect={canRefundDirect}
          onRefunded={() => void reload()}
          onReload={() => void reload()}
          hold={hold}
          onAmbiguous={() => void checkAfterAmbiguous()}
          onClose={() => setRefunding(false)}
        />
      )}
    </div>
  );
}
