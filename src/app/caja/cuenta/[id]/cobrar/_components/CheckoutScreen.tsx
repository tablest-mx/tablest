"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { formatCents } from "@/lib/catalog/money";
import { createBusyGuard, pickOrder, thrownResult } from "@/lib/orders/account-state";
import {
  addPayment,
  checkoutSummary,
  draftKey,
  newDraft,
  parseDraft,
  payOutcome,
  prepareSend,
  removePayment,
  serializeDraft,
  setMode,
  tipWarnings,
  updatePayment,
  type CheckoutDraft,
  type CheckoutMode,
} from "@/lib/orders/checkout-state";
import { boardErrorKey, type OrderErrorKey, type OrderResult } from "@/lib/orders/errors";
import {
  MAX_PAYMENTS,
  draftFingerprint,
  newRequestId,
  validateDraft,
  type DraftErrorCode,
  type PaymentInput,
} from "@/lib/orders/payments";
import type { OrderDetail, OrderPaid } from "@/lib/orders/service";
import { takeoutLabel } from "@/lib/orders/tables-view";
import { useMounted } from "@/lib/orders/use-mounted";
import { usePolling } from "@/lib/orders/use-polling";
import { getOrderAction } from "../../../../orders-actions";
import { payOrderAction } from "../../../../checkout-actions";
import { btn, btnPrimary, card, errorText } from "../../../../_components/ui";
import PaymentRow from "./PaymentRow";

const POLL_MS = 5000;
const MODES: CheckoutMode[] = ["single", "amounts", "equal"];
const chip = "inline-flex min-h-11 items-center justify-center rounded-md border px-3 py-2 text-base";
const chipOn = "border-foreground bg-foreground text-background";
const chipOff = "border-foreground/40";

/** El borrador vive en `sessionStorage` (sobrevive a una recarga, no a otra pestaña ni al cierre). */
function readStored(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStored(key: string, value: string | null): void {
  try {
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
  } catch {
    // sin almacenamiento: el cobro sigue funcionando, solo no se recupera tras recargar
  }
}

export default function CheckoutScreen({
  initialOrder,
  tableName,
}: {
  initialOrder: OrderDetail;
  tableName: string | null;
}) {
  const mounted = useMounted();
  const t = useTranslations("caja.checkout");
  // El borrador guardado se lee solo tras montar: el HTML del servidor no puede conocerlo.
  if (!mounted) {
    return (
      <p role="status" className="text-sm opacity-80">
        {t("loading")}
      </p>
    );
  }
  return <CheckoutForm initialOrder={initialOrder} tableName={tableName} />;
}

function CheckoutForm({ initialOrder, tableName }: { initialOrder: OrderDetail; tableName: string | null }) {
  const t = useTranslations("caja.checkout");
  const tCaja = useTranslations("caja");
  const tAccount = useTranslations("caja.account");
  const locale = useLocale() === "en" ? "en" : "es";
  const router = useRouter();
  const orderId = initialOrder.id;
  const money = (cents: number) => formatCents(cents, locale);

  const [order, setOrder] = useState(initialOrder);
  const orderRef = useRef(initialOrder);
  const [draft, setDraft] = useState<CheckoutDraft>(
    () =>
      parseDraft(readStored(draftKey(orderId)), orderId, initialOrder.version) ??
      newDraft(orderId, initialOrder.version, initialOrder.total_cents, newRequestId()),
  );
  const [guard] = useState(createBusyGuard);
  const [submitting, setSubmitting] = useState(false);
  const [paid, setPaid] = useState<OrderPaid | null>(null);
  const paidRef = useRef(false);
  const [submitError, setSubmitError] = useState<OrderErrorKey | null>(null);
  const [changedTotal, setChangedTotal] = useState<number | null>(null);
  const [pollError, setPollError] = useState<OrderErrorKey | null>(null);
  const [tipOkFor, setTipOkFor] = useState<string | null>(null);

  const total = order.total_cents;
  const isOpen = order.status === "open";

  /** Cambia el borrador y lo guarda; cualquier edición limpia el error del intento anterior. */
  const commit = (next: CheckoutDraft) => {
    setDraft(next);
    setSubmitError(null);
    writeStored(draftKey(orderId), serializeDraft(next));
  };

  /**
   * Aplica una lectura de la cuenta. Nunca retrocede de versión. Si la versión cambió, el
   * borrador anterior ya no vale (se cobra la versión que el cajero VE): se crea uno nuevo y se
   * avisa. Una cuenta cobrada en otro dispositivo lleva a su venta.
   */
  const applyOrder = (next: OrderDetail) => {
    const cur = orderRef.current;
    if (next.version < cur.version) return;
    if (next.status === "closed") {
      router.replace(`/caja/venta/${encodeURIComponent(orderId)}`);
      return;
    }
    orderRef.current = pickOrder(cur, next);
    setOrder(orderRef.current);
    if (next.version !== cur.version) {
      setChangedTotal(next.total_cents);
      commit(newDraft(orderId, next.version, next.total_cents, newRequestId()));
      setSubmitError(null);
    }
  };

  usePolling(async () => {
    // Lanza ante un `!ok` para que el sondeo cuente el fallo y aplique el retroceso.
    if (guard.busy || paidRef.current) return;
    const r = await getOrderAction(orderId);
    if (!r.ok) {
      setPollError(boardErrorKey(r.error));
      throw new Error("refresh");
    }
    setPollError(null);
    // Una lectura que llega durante o después del cobro no debe pisar su resultado.
    if (guard.busy || paidRef.current) return;
    applyOrder(r.data);
  }, POLL_MS);

  const reloadOrder = async (): Promise<boolean> => {
    try {
      const r = await getOrderAction(orderId);
      if (!r.ok) return false;
      applyOrder(r.data);
      return true;
    } catch {
      return false;
    }
  };

  const confirm = async () => {
    // Doble clic: el segundo toque llega antes de que React pinte el botón desactivado.
    if (!guard.tryAcquire()) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const ready = prepareSend(draft, newRequestId);
      if (ready !== draft) commit(ready);
      let res: OrderResult<OrderPaid>;
      try {
        res = await payOrderAction({
          orderId,
          expectedVersion: ready.version,
          requestId: ready.requestId,
          payments: ready.payments,
        });
      } catch {
        res = thrownResult();
      }
      const outcome = payOutcome(res);
      if (res.ok) {
        paidRef.current = true;
        writeStored(draftKey(orderId), null);
        setPaid(res.data);
      } else if (outcome === "stale") {
        writeStored(draftKey(orderId), null);
        const ok = await reloadOrder();
        setChangedTotal(null);
        setSubmitError(ok ? "stale" : "failed");
      } else if (outcome === "retry") {
        setSubmitError("failed");
      } else {
        // `conflict` suele ser un reintento con otro cuerpo o una cuenta ya cobrada: se recarga.
        if (res.error === "conflict") await reloadOrder();
        setSubmitError(res.error);
      }
    } finally {
      guard.release();
      setSubmitting(false);
    }
  };

  const label =
    order.kind === "takeout" || order.table_id === null
      ? takeoutLabel(order, tCaja("takeoutWord"))
      : (tableName ?? tAccount("tableFallback"));
  const backHref = `/caja/cuenta/${encodeURIComponent(orderId)}`;

  if (paid) {
    return (
      <div className="flex w-full flex-col gap-4">
        <section role="status" className={`${card} flex flex-col gap-2`}>
          <h1 className="text-3xl font-semibold">{t("successTitle")}</h1>
          <p className="text-xl font-medium">{t("successFolio", { folio: paid.folio })}</p>
          <p>{t("successTotal", { amount: money(paid.total_cents) })}</p>
          {paid.tip_cents > 0 && <p>{t("successTips", { amount: money(paid.tip_cents) })}</p>}
          {paid.change_cents > 0 && (
            <p className="text-2xl font-semibold">{t("successChange", { amount: money(paid.change_cents) })}</p>
          )}
        </section>
        <Link href={`/caja/venta/${encodeURIComponent(paid.order_id)}`} className={btnPrimary}>
          {t("viewReceipt")}
        </Link>
      </div>
    );
  }

  const header = (
    <>
      <Link href={backHref} className={`${btn} self-start`}>
        {t("back")}
      </Link>
      <div className="min-w-0">
        <h1 className="break-words text-3xl font-semibold">{t("titleFor", { label })}</h1>
      </div>
      {pollError &&
        (pollError === "no_device" || pollError === "forbidden" || pollError === "not_found" ? (
          <p role="alert" className={errorText}>
            {t(`errors.${pollError}`)}
          </p>
        ) : (
          <p role="status" className="text-sm opacity-80">
            {t("refreshFailed")}
          </p>
        ))}
    </>
  );

  if (!isOpen) {
    return (
      <div className="flex w-full flex-col gap-4">
        {header}
        <p role="alert" className={errorText}>
          {t("cancelled")}
        </p>
      </div>
    );
  }

  const active = order.lines.filter((l) => l.status === "active");
  const validation = validateDraft(total, draft.payments);
  const problems: { index: number | null; code: DraftErrorCode }[] = validation.ok ? [] : validation.errors;
  const rowProblems = (i: number) => problems.filter((p) => p.index === i && p.code !== "sum").map((p) => p.code);
  const generalCount = problems.some((p) => p.index === null && p.code === "count");
  const summary = checkoutSummary(total, draft.payments);
  const warned = tipWarnings(draft.payments);
  const fingerprint = draftFingerprint(draft.version, draft.payments);
  const tipsConfirmed = warned.length === 0 || tipOkFor === fingerprint;
  const canConfirm = active.length > 0 && validation.ok && tipsConfirmed && !submitting;
  const byAmount = draft.mode === "amounts";

  const onMode = (mode: CheckoutMode) => commit(setMode(draft, mode, total));
  const onParts = (parts: number) => commit(setMode(draft, "equal", total, parts));
  const onPatch = (i: number, patch: Partial<PaymentInput>) => commit(updatePayment(draft, i, patch));

  return (
    <div className="flex w-full flex-col gap-4">
      {header}

      {changedTotal !== null && (
        <p role="status" className={`${card} font-medium`}>
          {t("changed", { amount: money(changedTotal) })}
        </p>
      )}

      <section aria-label={t("totalLabel")} className={`${card} flex flex-col gap-1`}>
        {order.discount_cents > 0 && (
          <>
            <p className="flex justify-between gap-3">
              <span>{t("grossLabel")}</span>
              <span>{money(order.gross_cents)}</span>
            </p>
            <p className="flex justify-between gap-3">
              <span>{t("discountLabel")}</span>
              <span>-{money(order.discount_cents)}</span>
            </p>
          </>
        )}
        <p className="flex justify-between gap-3 text-2xl font-semibold">
          <span>{t("totalLabel")}</span>
          <span>{money(total)}</span>
        </p>
      </section>

      {active.length === 0 ? (
        <p role="alert" className={errorText}>
          {t("empty")}
        </p>
      ) : (
        <>
          {total > 0 && (
            <div role="group" aria-label={t("modeLabel")} className="flex flex-wrap gap-2">
              {MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={submitting || (m === "equal" && total < 2)}
                  aria-pressed={draft.mode === m}
                  className={`${chip} flex-1 disabled:opacity-50 ${draft.mode === m ? chipOn : chipOff}`}
                  onClick={() => draft.mode !== m && onMode(m)}
                >
                  {t(`modes.${m}`)}
                </button>
              ))}
            </div>
          )}

          {draft.mode === "equal" && total >= 2 && (
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-medium">{t("partsLabel")}</span>
              <button
                type="button"
                aria-label={t("partsLess")}
                disabled={submitting || draft.parts <= 2}
                className={`${chip} ${chipOff} min-w-11 disabled:opacity-50`}
                onClick={() => onParts(draft.parts - 1)}
              >
                −
              </button>
              <span role="status" className="min-w-16 text-center text-lg font-semibold">
                {t("partsValue", { count: draft.payments.length })}
              </span>
              <button
                type="button"
                aria-label={t("partsMore")}
                disabled={submitting || draft.parts >= Math.min(MAX_PAYMENTS, total)}
                className={`${chip} ${chipOff} min-w-11 disabled:opacity-50`}
                onClick={() => onParts(draft.parts + 1)}
              >
                +
              </button>
            </div>
          )}

          <ul className="flex flex-col gap-3">
            {draft.payments.map((p, i) => (
              <PaymentRow
                key={i}
                index={i}
                payment={p}
                amountEditable={byAmount}
                canRemove={byAmount && draft.payments.length > 1}
                problems={rowProblems(i)}
                tipWarned={warned.includes(i)}
                disabled={submitting}
                onChange={(patch) => onPatch(i, patch)}
                onRemove={() => commit(removePayment(draft, i))}
              />
            ))}
          </ul>

          {byAmount && (
            <button
              type="button"
              disabled={submitting || draft.payments.length >= MAX_PAYMENTS}
              className={btn}
              onClick={() => commit(addPayment(draft, total))}
            >
              {t("addPayment")}
            </button>
          )}

          <section aria-label={t("summaryTitle")} className={`${card} flex flex-col gap-1`}>
            <h2 className="text-lg font-semibold">{t("summaryTitle")}</h2>
            <p className="flex justify-between gap-3">
              <span>{t("summaryPaid")}</span>
              <span>{money(summary.paidCents)}</span>
            </p>
            {summary.remainingCents > 0 && (
              <p className={`flex justify-between gap-3 ${errorText}`}>
                <span>{t("summaryMissing")}</span>
                <span>{money(summary.remainingCents)}</span>
              </p>
            )}
            <p className="flex justify-between gap-3">
              <span>{t("summaryTips")}</span>
              <span>{money(summary.tipsCents)}</span>
            </p>
            <p className="flex justify-between gap-3">
              <span>{t("summaryGrand")}</span>
              <span>{money(summary.grandCents)}</span>
            </p>
            <p className="flex justify-between gap-3 text-lg font-semibold">
              <span>{t("summaryChange")}</span>
              <span>{money(summary.changeCents)}</span>
            </p>
            {summary.remainingCents > 0 && (
              <p className={errorText}>{t("sumShort", { amount: money(summary.remainingCents) })}</p>
            )}
            {summary.remainingCents < 0 && (
              <p className={errorText}>{t("sumOver", { amount: money(-summary.remainingCents) })}</p>
            )}
            {generalCount && <p className={errorText}>{t("problems.count")}</p>}
          </section>

          {warned.length > 0 && (
            <label className={`${card} flex min-h-11 items-center gap-3 text-base`}>
              <input
                type="checkbox"
                className="size-6 shrink-0"
                checked={tipOkFor === fingerprint}
                disabled={submitting}
                onChange={(e) => setTipOkFor(e.target.checked ? fingerprint : null)}
              />
              <span>{t("tipWarnConfirm")}</span>
            </label>
          )}

          {submitError && (
            <div role="alert" className="flex flex-col items-start gap-2">
              <p className={errorText}>{t(`errors.${submitError}`)}</p>
              {submitError === "failed" && <p className="text-sm">{t("retryNote")}</p>}
              {submitError === "no_open_shift" && (
                <Link href="/caja/turno" className={btn}>
                  {t("goShift")}
                </Link>
              )}
            </div>
          )}

          <button type="button" disabled={!canConfirm} className={btnPrimary} onClick={confirm}>
            {submitting ? t("confirming") : t("confirm")}
          </button>
        </>
      )}
    </div>
  );
}

