"use client";

import { useLocale, useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { quotePriceAction } from "@/app/inventario/actions";
import { btn, btnPrimary, errorText, field, fieldBad } from "@/components/ui/classes";
import { formatCents } from "@/lib/catalog/money";
import { purchaseCostCents, validateQuote } from "@/lib/inventory/item-view";
import { CATALOG_ERROR_KEYS } from "@/lib/catalog/error-key";
import type { ItemRow, QuoteResult } from "@/lib/inventory/types";
import PriceChange from "./PriceChange";

/** Campos de la cotización: precio total y cantidad de la presentación. Presentacional. */
export function QuoteFields({
  idPrefix,
  label,
  total,
  qty,
  totalInvalid,
  qtyInvalid,
  onTotal,
  onQty,
}: {
  idPrefix: string;
  label: string;
  total: string;
  qty: string;
  totalInvalid: boolean;
  qtyInvalid: boolean;
  onTotal: (v: string) => void;
  onQty: (v: string) => void;
}) {
  const t = useTranslations("inventario.items");
  return (
    <>
      <label htmlFor={`${idPrefix}-total`} className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
        {t("quoteTotal")}
        <input
          id={`${idPrefix}-total`}
          className={totalInvalid ? fieldBad : field}
          inputMode="decimal"
          autoComplete="off"
          value={total}
          aria-invalid={totalInvalid}
          aria-describedby={totalInvalid ? `${idPrefix}-total-error` : undefined}
          onChange={(e) => onTotal(e.target.value)}
        />
      </label>
      <label htmlFor={`${idPrefix}-qty`} className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
        {t("quoteQty", { label })}
        <input
          id={`${idPrefix}-qty`}
          className={qtyInvalid ? fieldBad : field}
          inputMode="decimal"
          autoComplete="off"
          value={qty}
          aria-invalid={qtyInvalid}
          aria-describedby={qtyInvalid ? `${idPrefix}-qty-error` : undefined}
          onChange={(e) => onQty(e.target.value)}
        />
      </label>
      {totalInvalid && (
        <p id={`${idPrefix}-total-error`} role="alert" className={`basis-full ${errorText}`}>
          {t("invalidTotal")}
        </p>
      )}
      {qtyInvalid && (
        <p id={`${idPrefix}-qty-error`} role="alert" className={`basis-full ${errorText}`}>
          {t("invalidQty")}
        </p>
      )}
    </>
  );
}

/** Resultado de cotizar, en una región `aria-live` que existe desde el principio para que se anuncie. */
export function QuoteOutcome({
  result,
  item,
  riseAlertBps,
}: {
  result: QuoteResult | null;
  item: ItemRow;
  riseAlertBps: number;
}) {
  const t = useTranslations("inventario.items");
  const locale = useLocale() === "en" ? "en" : "es";
  const money = (cc: number | null) => {
    const cents = purchaseCostCents(cc, item.purchaseFactor);
    return cents === null ? null : formatCents(cents, locale);
  };
  const now = result ? money(result.costCc) : null;
  const before = result ? money(result.prevCostCc) : null;
  return (
    <div aria-live="polite" className="basis-full text-sm">
      {result && now && (
        <p className="flex flex-wrap items-center gap-x-2 font-medium">
          <span>{t("quoteResult", { cost: now, label: item.purchaseLabel })}</span>
          <PriceChange bps={result.changedBps} riseAlertBps={riseAlertBps} />
          {before && <span className="text-ink-2">{t("quoteResultPrev", { cost: before })}</span>}
        </p>
      )}
    </div>
  );
}

const errorKeyOf = (key: unknown) => CATALOG_ERROR_KEYS.find((k) => k === key) ?? "failed";

/**
 * Cotización rápida de un insumo: precio total y cantidad de la presentación. No crea una compra.
 * El `requestId` se genera por intento y se reutiliza al reintentar el MISMO envío (si falló la
 * red, el servidor no escribe dos veces); si cambian los datos, es otro intento.
 */
export default function QuoteForm({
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
  const tErr = useTranslations("inventario.errors");
  const [total, setTotal] = useState("");
  const [qty, setQty] = useState("1");
  const [flags, setFlags] = useState({ totalInvalid: false, qtyInvalid: false });
  const [result, setResult] = useState<QuoteResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const attempt = useRef<{ sig: string; id: string } | null>(null);
  const id = `quote-${item.id}`;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setResult(null);
    setError(null);
    const check = validateQuote(total, qty);
    if (!check.ok) {
      setFlags({ totalInvalid: check.totalInvalid, qtyInvalid: check.qtyInvalid });
      return;
    }
    setFlags({ totalInvalid: false, qtyInvalid: false });
    const sig = `${check.purchaseCostCents}|${check.purchaseQty}`;
    if (attempt.current?.sig !== sig) attempt.current = { sig, id: crypto.randomUUID() };
    const requestId = attempt.current.id;
    startTransition(async () => {
      const res = await quotePriceAction(
        { itemId: item.id, purchaseCostCents: check.purchaseCostCents, purchaseQty: check.purchaseQty, source: "quote", requestId },
        orgId,
        branchId,
      );
      if (res.ok) {
        attempt.current = null; // el siguiente envío es otra cotización
        setResult(res.data);
        setTotal("");
        setQty("1");
      } else {
        setError(tErr(errorKeyOf(res.error)));
      }
    });
  };

  return (
    <form onSubmit={submit} noValidate aria-label={t("quoteTitle", { name: item.name })} className="flex flex-col gap-3">
      <p className="text-sm text-ink-2">{t("quoteHint")}</p>
      <div className="flex flex-wrap items-start gap-3">
        <QuoteFields
          idPrefix={id}
          label={item.purchaseLabel}
          total={total}
          qty={qty}
          totalInvalid={flags.totalInvalid}
          qtyInvalid={flags.qtyInvalid}
          onTotal={setTotal}
          onQty={setQty}
        />
        <div className="flex items-end gap-2 self-end">
          <button type="submit" disabled={pending} className={btnPrimary}>
            {pending ? t("quoting") : t("quoteSubmit")}
          </button>
          <button type="button" className={btn} onClick={onClose}>
            {t("close")}
          </button>
        </div>
        <QuoteOutcome result={result} item={item} riseAlertBps={riseAlertBps} />
        {error && (
          <p role="alert" className={`basis-full ${errorText}`}>
            {error}
          </p>
        )}
      </div>
    </form>
  );
}
