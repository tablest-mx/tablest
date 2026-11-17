"use client";

import { useTranslations } from "next-intl";
import { formatCents } from "@/lib/catalog/money";
import type { ShiftClosed, ShiftSummary } from "@/lib/orders/service";
import { METHOD_ORDER, sharesByArea, summaryRows } from "@/lib/orders/shift-view";
import type { TipMember } from "@/lib/orders/tips";
import { btn, card, errorText, moneyText } from "../../_components/ui";

type Locale = "es" | "en";

const row = "flex items-baseline justify-between gap-3";

/**
 * Pre-corte: lo esperado por forma de pago (ventas, propinas, reembolsos) y los movimientos de
 * efectivo desglosados. Una sola lectura; se recarga con el botón.
 */
export function ShiftSummaryView({
  summary,
  locale,
  loading,
  failed,
  onReload,
}: {
  summary: ShiftSummary | null;
  locale: Locale;
  loading: boolean;
  failed: boolean;
  onReload: () => void;
}) {
  const t = useTranslations("caja.shift");
  const money = (cents: number) => formatCents(cents, locale);
  return (
    <section aria-labelledby="shift-pre" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="shift-pre" className="text-xl font-semibold">
          {t("preTitle")}
        </h2>
        <button type="button" className={btn} disabled={loading} onClick={onReload}>
          {loading ? t("reloading") : t("reload")}
        </button>
      </div>
      <p className="text-sm text-ink-2">{t("preHint")}</p>
      {failed && (
        <p role="alert" className={errorText}>
          {t("summaryFailed")}
        </p>
      )}
      {summary && (
        <>
          <p className="text-sm">
            {t("summaryCounts", { sales: summary.sales_count, refunds: summary.refunds_count })}
          </p>
          <div className="flex flex-col gap-3">
            {summaryRows(summary).map((r) => (
              <div key={r.method} className={`${card} flex flex-col gap-1`}>
                <h3 className="font-semibold">{t(`methods.${r.method}`)}</h3>
                {r.method === "cash" && (
                  <>
                    <p className={row}>
                      <span>{t("fund")}</span>
                      <span className={moneyText}>{money(summary.opening_cash_cents)}</span>
                    </p>
                    <p className={row}>
                      <span>{t("cashIn")}</span>
                      <span className={moneyText}>+{money(summary.cash_in_cents)}</span>
                    </p>
                    <p className={row}>
                      <span>{t("cashOut")}</span>
                      <span className={moneyText}>−{money(summary.cash_out_cents)}</span>
                    </p>
                  </>
                )}
                <p className={row}>
                  <span>{t("sales")}</span>
                  <span className={moneyText}>{money(r.salesCents)}</span>
                </p>
                <p className={row}>
                  <span>{t("tips")}</span>
                  <span className={moneyText}>{money(r.tipsCents)}</span>
                </p>
                <p className={row}>
                  <span>{t("refunds")}</span>
                  <span className={moneyText}>−{money(r.refundsCents)}</span>
                </p>
                <p className={`${row} border-t border-line pt-1 font-semibold`}>
                  <span>{t("expectedLabel")}</span>
                  <span className={moneyText}>{money(r.expectedCents)}</span>
                </p>
              </div>
            ))}
          </div>
          <p className={`${moneyText} text-sm`}>{t("tipsTotal", { amount: money(summary.tips_cents) })}</p>
        </>
      )}
    </section>
  );
}

/** Frase de diferencia (contado − esperado) por forma de pago; el faltante se muestra siempre. */
export function DifferenceText({
  method,
  cents,
  locale,
}: {
  method: (typeof METHOD_ORDER)[number];
  cents: number;
  locale: Locale;
}) {
  const t = useTranslations("caja.shift");
  const label = t(`methods.${method}`);
  const text =
    cents === 0
      ? t("diffZero", { method: label })
      : cents > 0
        ? t("diffOver", { method: label, amount: formatCents(cents, locale) })
        : t("diffShort", { method: label, amount: formatCents(-cents, locale) });
  return (
    <p role="status" className={cents < 0 ? "font-semibold text-danger" : "font-semibold"}>
      {text}
    </p>
  );
}

/** Resultado del corte: esperado, contado y diferencia por forma de pago, y el reparto de propinas. */
export function ShiftClosedView({
  closed,
  members,
  locale,
}: {
  closed: ShiftClosed;
  members: TipMember[];
  locale: Locale;
}) {
  const t = useTranslations("caja.shift");
  const money = (cents: number) => formatCents(cents, locale);
  const lines = [
    { method: "cash", expected: closed.expected_cash_cents, counted: closed.counted_cash_cents, diff: closed.difference_cents },
    { method: "card", expected: closed.expected_card_cents, counted: closed.counted_card_cents, diff: closed.difference_card_cents },
    {
      method: "transfer",
      expected: closed.expected_transfer_cents,
      counted: closed.counted_transfer_cents,
      diff: closed.difference_transfer_cents,
    },
  ] as const;
  const areas = sharesByArea(closed.tip_shares, members);
  return (
    <section className={`${card} flex flex-col gap-3`} aria-labelledby="shift-closed">
      <h2 id="shift-closed" className="text-xl font-semibold">
        {t("closedTitle")}
      </h2>
      {lines.map((l) => (
        <div key={l.method} className="flex flex-col gap-0.5">
          <p className={`${moneyText} text-sm text-ink-2`}>
            {t("expectedCounted", { method: t(`methods.${l.method}`), expected: money(l.expected), counted: money(l.counted) })}
          </p>
          <DifferenceText method={l.method} cents={l.diff} locale={locale} />
        </div>
      ))}
      <div className="flex flex-col gap-2 border-t border-line pt-3">
        <h3 className="font-semibold">{t("tipSharesTitle")}</h3>
        <p className={moneyText}>{t("tipsClosed", { amount: money(closed.tips_cents) })}</p>
        {areas.length === 0 ? (
          <p className="text-sm text-ink-2">{t("tipSharesNone")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {areas.map((a) => (
              <li key={a.areaName} className="rounded-md border border-line p-3">
                <p className={`${row} font-semibold`}>
                  <span className="min-w-0 break-words">
                    {t("tipShareArea", { area: a.areaName, percent: a.shareBps / 100 })}
                  </span>
                  <span className={`${moneyText} shrink-0`}>{money(a.totalCents)}</span>
                </p>
                <ul className="mt-1 flex flex-col gap-1">
                  {a.people.map((p, i) => (
                    <li key={i} className={`${row} text-sm`}>
                      <span className="min-w-0 break-words">{p.name ?? t("tipShareNobody")}</span>
                      <span className={`${moneyText} shrink-0`}>{money(p.amountCents)}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
