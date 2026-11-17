"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import ManagerAuthDialog from "@/components/ManagerAuthDialog";
import { useDialogFocus } from "@/components/useDialogFocus";
import { formatCents, parsePesosToCents } from "@/lib/catalog/money";
import {
  createBusyGuard,
  receiptUsable,
  settleReceipt,
  thrownResult,
  type Receipt,
} from "@/lib/orders/account-state";
import { boardErrorKey, type OrderErrorKey, type OrderResult } from "@/lib/orders/errors";
import { newRequestId, refundFingerprint, type PaymentMethod } from "@/lib/orders/payments";
import {
  defaultRefundMethod,
  nextRefundRequest,
  refundAuthLost,
  refundError,
  refundFailurePlan,
  refundScope,
  refundable,
  type RefundError,
  type RefundRequestState,
} from "@/lib/orders/sale-view";
import type { RefundDone, SaleDetail } from "@/lib/orders/service";
import { refundOrderAction } from "../../../checkout-actions";
import { btn, btnPrimary, errorText, field } from "../../../_components/ui";

const MAX_REASON = 200;
const METHODS: PaymentMethod[] = ["cash", "card", "transfer"];
const chip = "inline-flex min-h-11 items-center justify-center rounded-lg border px-3 py-2 text-base";

/** Importe en centavos a texto de pesos para el campo ("1050" -> "10.50"). */
const centsText = (cents: number) => (cents / 100).toFixed(2);

/** Texto del campo a centavos: vacío = 0; null si no es un importe válido. */
function parseMoney(text: string): number | null {
  if (text.trim() === "") return 0;
  return parsePesosToCents(text);
}

/**
 * Reembolso de una venta cobrada, por importe (parcial o total) y propina. La venta cerrada no
 * se modifica: el reembolso sale del turno abierto. Sin `sale.refund`, un gerente lo autoriza con
 * su PIN viendo importe + propina y motivo; el comprobante queda atado a esta venta, su versión,
 * el motivo y ese importe, y se suelta tras cualquier resultado. Cada intento distinto lleva un
 * `requestId` nuevo (`refundFingerprint`); un reintento idéntico conserva el mismo.
 */
export default function RefundDialog({
  sale,
  canRefundDirect,
  onRefunded,
  onReload,
  hold,
  onAmbiguous,
  onClose,
}: {
  sale: SaleDetail;
  /** Quien opera tiene `sale.refund`: no hace falta un gerente. */
  canRefundDirect: boolean;
  /** El reembolso se hizo: la pantalla recarga la venta. */
  onRefunded: (done: RefundDone) => void;
  /** La venta cambió o hay que verla de nuevo (`conflict`, `stale`). */
  onReload: () => void;
  /**
   * Tras un resultado ambiguo (`failed`) la pantalla recarga la venta; mientras `hold` no sea
   * null no se envía nada (`reloading`: recargando; `failed`: la recarga falló, hay que
   * reintentarla). Vive en la pantalla para que cerrar y reabrir el diálogo no lo salte.
   */
  hold: "reloading" | "failed" | null;
  onAmbiguous: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("caja.sale.refund");
  const tm = useTranslations("caja.sale.methods");
  const te = useTranslations("caja.sale.errors");
  const locale = useLocale() === "en" ? "en" : "es";
  const money = (cents: number) => formatCents(cents, locale);
  const dialogRef = useDialogFocus<HTMLDivElement>();
  const amountId = useId();
  const tipId = useId();
  const reasonId = useId();

  const left = refundable(sale);
  const [amountText, setAmountText] = useState("");
  const [tipText, setTipText] = useState("");
  const [method, setMethod] = useState<PaymentMethod>(() => defaultRefundMethod(sale));
  const [reason, setReason] = useState("");
  const [shownProblem, setShownProblem] = useState<RefundError | null>(null);
  const [error, setError] = useState<OrderErrorKey | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // `RefundDone` trae lo acumulado de la venta; aquí se muestra lo de ESTE reembolso.
  const [done, setDone] = useState<{ amount: number; tip: number; remaining: number; remainingTip: number } | null>(
    null,
  );
  const [asking, setAsking] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [guard] = useState(createBusyGuard);
  // Identificador del intento: nace con el diálogo; cambia solo si cambia el cuerpo.
  const requestRef = useRef<RefundRequestState>({ requestId: newRequestId(), bodyKey: null });
  // Al terminar, el formulario (que tenía el foco) se desmonta: el foco pasa a "Cerrar".
  const closeRef = useRef<HTMLButtonElement>(null);
  const isDone = done !== null;
  useEffect(() => {
    if (isDone) closeRef.current?.focus();
  }, [isDone]);

  const amount = parseMoney(amountText);
  const tip = parseMoney(tipText);
  const problem =
    amount === null ? "amount" : tip === null ? "tip" : refundError(sale, amount, tip, reason);
  const scope = problem === null && amount !== null && tip !== null ? refundScope(sale, amount, tip, reason) : null;

  // El reembolso dejó de ser válido mientras el gerente teclea (otra caja reembolsó): el diálogo
  // del PIN se cierra con aviso y no reaparece solo (revisión T12 I2). Ajuste durante el render.
  if (refundAuthLost(asking, scope)) {
    setAsking(false);
    setShownProblem(problem ?? "amount");
    setError("stale");
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting && !asking) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, submitting, asking]);

  const edit = (apply: () => void) => {
    apply();
    setShownProblem(null);
    setError(null);
  };

  const send = async (authorizationId: string | null) => {
    if (amount === null || tip === null || hold !== null) return;
    // Doble clic: el segundo toque llega antes de que React pinte el botón desactivado.
    if (!guard.tryAcquire()) return;
    setSubmitting(true);
    setError(null);
    try {
      const body = refundFingerprint(amount, tip, method, reason);
      requestRef.current = nextRefundRequest(requestRef.current, body, newRequestId);
      let res: OrderResult<RefundDone>;
      try {
        res = await refundOrderAction({
          orderId: sale.id,
          amountCents: amount,
          tipCents: tip,
          method,
          reason: reason.trim(),
          requestId: requestRef.current.requestId,
          authorizationId,
        });
      } catch {
        res = thrownResult();
      }
      // El comprobante se suelta tras cualquier resultado real: no se sabe si la base lo gastó.
      setReceipt((r) => settleReceipt(r, res));
      if (res.ok) {
        setDone({
          amount,
          tip,
          remaining: res.data.remaining_cents,
          remainingTip: Math.max(0, sale.tip_cents - res.data.refunded_tip_cents),
        });
        onRefunded(res.data);
      } else {
        // `failed` es ambiguo: la pantalla recarga y bloquea el envío hasta ver los acumulados.
        // `conflict` (reintento con otro cuerpo o reembolsos que cambiaron) y `stale` (venta que
        // cambió): se recarga y se avisa. Ver `refundFailurePlan`.
        const plan = refundFailurePlan(res.error);
        if (plan.hold) onAmbiguous();
        else if (plan.reload) onReload();
        setError(boardErrorKey(res.error));
      }
    } finally {
      guard.release();
      setSubmitting(false);
    }
  };

  const submit = () => {
    if (submitting || hold !== null) return;
    if (problem !== null || scope === null) {
      setShownProblem(problem ?? "amount");
      return;
    }
    if (canRefundDirect) {
      void send(null);
    } else if (receiptUsable(receipt, scope)) {
      void send(receipt.id);
    } else {
      setReceipt(null);
      setAsking(true);
    }
  };

  const details =
    amount !== null && tip !== null ? (
      <div className="flex flex-col gap-1">
        <p className="font-medium">{t("detailsTitle", { folio: sale.folio })}</p>
        <p>{t("detailsAmount", { amount: money(amount) })}</p>
        <p>{t("detailsTip", { amount: money(tip) })}</p>
        <p>{t("detailsMethod", { method: tm(method) })}</p>
      </div>
    ) : null;

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="refund-title"
        className="flex max-h-[95dvh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-t-lg bg-surface p-4 text-ink shadow-lg outline-none sm:rounded-lg"
      >
        <h2 id="refund-title" className="break-words text-xl font-semibold">
          {t("title", { folio: sale.folio })}
        </h2>

        {done ? (
          <div className="flex flex-col gap-3">
            <p role="status" className="font-medium">
              {t("doneTitle")}
            </p>
            <p role="status">
              {t("done", {
                amount: money(done.amount),
                tip: money(done.tip),
                remaining: money(done.remaining),
                remainingTip: money(done.remainingTip),
              })}
            </p>
            <button ref={closeRef} type="button" className={btnPrimary} onClick={onClose}>
              {t("close")}
            </button>
          </div>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <p className="text-sm">
              {t("left", { amount: money(left.amountCents), tip: money(left.tipCents) })}
            </p>

            <label htmlFor={amountId} className="flex flex-col gap-1 text-sm">
              {t("amountLabel")}
              <input
                id={amountId}
                className={field}
                value={amountText}
                inputMode="decimal"
                autoComplete="off"
                maxLength={14}
                placeholder="0.00"
                disabled={submitting}
                aria-invalid={shownProblem === "amount"}
                onChange={(e) => edit(() => setAmountText(e.target.value))}
              />
            </label>
            <label htmlFor={tipId} className="flex flex-col gap-1 text-sm">
              {t("tipLabel")}
              <input
                id={tipId}
                className={field}
                value={tipText}
                inputMode="decimal"
                autoComplete="off"
                maxLength={14}
                placeholder="0.00"
                disabled={submitting}
                aria-invalid={shownProblem === "tip"}
                onChange={(e) => edit(() => setTipText(e.target.value))}
              />
            </label>
            <button
              type="button"
              className={btn}
              disabled={submitting || (left.amountCents === 0 && left.tipCents === 0)}
              onClick={() =>
                edit(() => {
                  setAmountText(centsText(left.amountCents));
                  setTipText(centsText(left.tipCents));
                })
              }
            >
              {t("all")}
            </button>

            <div role="group" aria-label={t("methodLabel")} className="flex flex-col gap-1 text-sm">
              <span>{t("methodLabel")}</span>
              <div className="flex flex-wrap gap-2">
                {METHODS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={method === m}
                    disabled={submitting}
                    className={`${chip} flex-1 disabled:opacity-50 ${method === m ? "border-accent bg-surface text-accent shadow-[inset_0_0_0_1px_var(--accent)]" : "border-line-strong bg-surface-2"}`}
                    onClick={() => edit(() => setMethod(m))}
                  >
                    {tm(m)}
                  </button>
                ))}
              </div>
            </div>

            <label htmlFor={reasonId} className="flex flex-col gap-1 text-sm">
              {t("reasonLabel")}
              <input
                id={reasonId}
                className={field}
                value={reason}
                maxLength={MAX_REASON}
                autoComplete="off"
                disabled={submitting}
                aria-invalid={shownProblem === "reason"}
                onChange={(e) => edit(() => setReason(e.target.value))}
              />
            </label>

            {!canRefundDirect && <p className="text-sm">{t("needsManager")}</p>}

            {shownProblem && (
              <p role="alert" className={errorText}>
                {t(`problems.${shownProblem}`)}
              </p>
            )}
            {error && (
              <div role="alert" className="flex flex-col items-start gap-2">
                <p className={errorText}>{te(error)}</p>
                {error === "failed" && <p className="text-sm">{t("retryNote")}</p>}
                {hold === "reloading" && (
                  <p role="status" className="text-sm">
                    {t("checking")}
                  </p>
                )}
                {hold === "failed" && (
                  <>
                    <p className="text-sm">{t("checkFailed")}</p>
                    <button type="button" className={btn} onClick={onAmbiguous}>
                      {t("checkAgain")}
                    </button>
                  </>
                )}
                {error === "no_open_shift" && (
                  <Link href="/caja/turno" className={btn}>
                    {t("goShift")}
                  </Link>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <button type="submit" className={btnPrimary} disabled={submitting || hold !== null}>
                {submitting ? t("submitting") : t("submit")}
              </button>
              <button type="button" className={btn} disabled={submitting} onClick={onClose}>
                {t("cancel")}
              </button>
            </div>
          </form>
        )}
      </div>

      {asking && scope && (
        <ManagerAuthDialog
          // La llave incluye lo que el gerente ve: si cambia algo, el diálogo se rehace.
          key={`${scope.subject}:${scope.version}:${scope.reason}:${scope.amountCents ?? ""}:${method}`}
          permissionKey="sale.refund"
          subjectId={scope.subject}
          // Versión de la venta cerrada, motivo e importe + propina: la base los compara.
          subjectVersion={scope.version}
          subjectReason={scope.reason}
          subjectAmountCents={scope.amountCents}
          details={details}
          onAuthorized={(a) => {
            setAsking(false);
            const granted: Receipt = { ...scope, id: a.authorizationId };
            setReceipt(granted);
            void send(granted.id);
          }}
          onCancel={() => setAsking(false)}
        />
      )}
    </div>
  );
}
