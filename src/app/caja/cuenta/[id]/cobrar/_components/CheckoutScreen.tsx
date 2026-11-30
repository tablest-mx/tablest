"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState } from "react";
import { formatCents } from "@/lib/catalog/money";
import { createBusyGuard, pickOrder, thrownResult } from "@/lib/orders/account-state";
import {
  checkoutSummary,
  confirmBlock,
  draftKey,
  newDraft,
  parseDraft,
  payErrorAfterReload,
  payFailurePlan,
  pollBlocks,
  prepareSend,
  removePayment,
  renewRequest,
  serializeDraft,
  setFieldInvalid,
  setMode,
  tipConfirmed,
  tipWarnings,
  tipsNeedReview,
  updatePayment,
  type CheckoutDraft,
  type CheckoutMode,
} from "@/lib/orders/checkout-state";
import { clampRow, rowAfterRemove } from "@/lib/orders/checkout-keypad";
import { addPaymentWith, rowExpanded } from "@/lib/orders/checkout-rows";
import { boardErrorKey, type OrderErrorKey, type OrderResult } from "@/lib/orders/errors";
import { useMediaQuery } from "@/lib/design/use-media-query";
import {
  MAX_PAYMENTS,
  draftFingerprint,
  newRequestId,
  validateDraft,
  type DraftErrorCode,
  type PaymentInput,
  type PaymentMethod,
} from "@/lib/orders/payments";
import type { OrderDetail, OrderPaid } from "@/lib/orders/service";
import { takeoutLabel } from "@/lib/orders/tables-view";
import { shouldPrintSentRound, type AccountKitchen } from "@/lib/kitchen/integration";
import { paidComandaUrl } from "@/lib/print/frame";
import { useMounted } from "@/lib/orders/use-mounted";
import { usePolling } from "@/lib/orders/use-polling";
import { getAccountKitchenAction } from "../../../../kitchen-actions";
import { getOrderAction } from "../../../../orders-actions";
import { payOrderAction } from "../../../../checkout-actions";
import { btn, btnPrimary, btnPrimaryXl, card, errorText, moneyText } from "../../../../_components/ui";
import { usePrint } from "../../../../../imprimir/_components/usePrint";
import PaymentRow from "./PaymentRow";

const POLL_MS = 5000;
const MODES: CheckoutMode[] = ["single", "amounts", "equal"];
const ADD_METHODS: PaymentMethod[] = ["cash", "card", "transfer"];
const chip = "inline-flex min-h-11 items-center justify-center rounded-lg border px-3 py-2 text-base";
const chipOn = "border-accent bg-surface text-accent shadow-[inset_0_0_0_1px_var(--accent)]";
const chipOff = "border-line-strong bg-surface-2";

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
  shiftOpen,
}: {
  initialOrder: OrderDetail;
  tableName: string | null;
  /** El turno de la cuenta está abierto; si no, Confirmar queda deshabilitado desde el principio. */
  shiftOpen: boolean;
}) {
  const mounted = useMounted();
  const t = useTranslations("caja.checkout");
  // El borrador guardado se lee solo tras montar: el HTML del servidor no puede conocerlo.
  if (!mounted) {
    return (
      <p role="status" className="text-sm text-ink-2">
        {t("loading")}
      </p>
    );
  }
  return <CheckoutForm initialOrder={initialOrder} tableName={tableName} shiftOpen={shiftOpen} />;
}

function CheckoutForm({
  initialOrder,
  tableName,
  shiftOpen,
}: {
  initialOrder: OrderDetail;
  tableName: string | null;
  shiftOpen: boolean;
}) {
  const t = useTranslations("caja.checkout");
  const tCaja = useTranslations("caja");
  const tAccount = useTranslations("caja.account");
  const locale = useLocale() === "en" ? "en" : "es";
  const router = useRouter();
  // Imprimir solo lee: se encola DESPUÉS de registrar el cobro y sin esperarlo.
  const { print } = usePrint();
  const orderId = initialOrder.id;
  const money = (cents: number) => formatCents(cents, locale);

  const [order, setOrder] = useState(initialOrder);
  const orderRef = useRef(initialOrder);
  const [draft, setDraft] = useState<CheckoutDraft>(
    () =>
      parseDraft(readStored(draftKey(orderId)), orderId, initialOrder.version) ??
      newDraft(orderId, initialOrder.version, initialOrder.total_cents, newRequestId()),
  );
  // Copia síncrona del borrador vigente (tras `commit` dentro de un mismo envío).
  const draftRef = useRef(draft);
  // Campos de importe con texto que no se entiende (no entra al borrador): bloquean Confirmar.
  const [invalidFields, setInvalidFields] = useState<ReadonlySet<string>>(() => new Set());
  const markField = useCallback(
    (key: string, bad: boolean) => setInvalidFields((s) => setFieldInvalid(s, key, bad)),
    [],
  );
  // Un cambio de modo o de partes movió importes con propinas: hay que revisarlas.
  const [tipReview, setTipReview] = useState(false);
  const [guard] = useState(createBusyGuard);
  const [submitting, setSubmitting] = useState(false);
  const [paid, setPaid] = useState<OrderPaid | null>(null);
  const paidRef = useRef(false);
  const [submitError, setSubmitError] = useState<OrderErrorKey | null>(null);
  const [changedTotal, setChangedTotal] = useState<number | null>(null);
  const [pollError, setPollError] = useState<OrderErrorKey | null>(null);
  const [tipOkFor, setTipOkFor] = useState<string | null>(null);
  // Fila con el teclado en pantalla (uno solo). Desde lg el teclado va en la columna derecha,
  // montado por portal en `keypadSlot`; en pantallas menores, dentro de la fila activa.
  const [activeRow, setActiveRow] = useState(0);
  const wide = useMediaQuery("(min-width: 1024px)");
  const [keypadSlot, setKeypadSlot] = useState<HTMLDivElement | null>(null);

  const total = order.total_cents;
  const isOpen = order.status === "open";

  /** Cambia el borrador y lo guarda; cualquier edición limpia el error del intento anterior. */
  const commit = (next: CheckoutDraft) => {
    draftRef.current = next;
    setDraft(next);
    setSubmitError(null);
    writeStored(draftKey(orderId), serializeDraft(next));
  };

  /**
   * Aplica una lectura de la cuenta. Nunca retrocede de versión. Si la versión cambió, el
   * borrador anterior ya no vale (se cobra la versión que el cajero VE): se crea uno nuevo y se
   * avisa. Una cuenta cobrada en otro dispositivo lleva a su venta.
   */
  const applyOrder = (next: OrderDetail): "ok" | "redirected" => {
    const cur = orderRef.current;
    if (next.version < cur.version) return "ok";
    if (next.status === "closed") {
      router.replace(`/caja/venta/${encodeURIComponent(orderId)}`);
      return "redirected";
    }
    orderRef.current = pickOrder(cur, next);
    setOrder(orderRef.current);
    if (next.version !== cur.version) {
      setChangedTotal(next.total_cents);
      commit(newDraft(orderId, next.version, next.total_cents, newRequestId()));
      setSubmitError(null);
      setTipReview(false);
    }
    return "ok";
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

  const reloadOrder = async (): Promise<"ok" | "failed" | "redirected"> => {
    try {
      const r = await getOrderAction(orderId);
      if (!r.ok) return "failed";
      return applyOrder(r.data);
    } catch {
      return "failed";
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
      if (res.ok) {
        paidRef.current = true;
        writeStored(draftKey(orderId), null);
        setPaid(res.data);
        // Si el cobro mandó a cocina las líneas pendientes (ronda nueva), sale su comanda.
        // Si la base la mandó a la pantalla de cocina (la ronda tiene fila en `kitchen_rounds`) no se
        // imprime; si no tiene fila o no se puede leer, se imprime (mejor de más que perdida). No
        // decide la modalidad leída después del cobro, que pudo cambiar en el intervalo.
        const comanda = paidComandaUrl(res.data);
        const sentRound = res.data.sent_round;
        if (comanda && sentRound !== null) {
          void (async () => {
            let read: AccountKitchen | null = null;
            try {
              const k = await getAccountKitchenAction(orderId);
              if (k.ok) read = k.data;
            } catch {
              // sin lectura: se imprime
            }
            if (shouldPrintSentRound(read, sentRound)) print(comanda);
          })();
        }
      } else {
        // Ver `payFailurePlan`: `stale` recarga (y el aviso del nuevo total se conserva),
        // `failed` repite con el mismo id, `conflict` recarga y renueva el id.
        const plan = payFailurePlan(res.error);
        if (plan.discardStored) writeStored(draftKey(orderId), null);
        const reloaded = plan.reload ? await reloadOrder() : null;
        if (plan.renewRequest && reloaded !== "redirected" && draftRef.current.requestId === ready.requestId) {
          commit(renewRequest(draftRef.current, newRequestId));
        }
        setSubmitError(payErrorAfterReload(res.error, reloaded));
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
          <p className={moneyText}>{t("successTotal", { amount: money(paid.total_cents) })}</p>
          {paid.tip_cents > 0 && <p className={moneyText}>{t("successTips", { amount: money(paid.tip_cents) })}</p>}
          {paid.change_cents > 0 && (
            <p className={`${moneyText} text-2xl font-semibold`}>{t("successChange", { amount: money(paid.change_cents) })}</p>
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
        (pollBlocks(pollError) ? (
          <p role="alert" className={errorText}>
            {t(`errors.${pollError}`)}
          </p>
        ) : (
          <p role="status" className="text-sm text-ink-2">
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
  const tipsConfirmed = tipConfirmed(warned, tipOkFor, fingerprint);
  const pollBlocked = pollBlocks(pollError);
  const block = confirmBlock({
    submitting,
    pollBlocked,
    activeLines: active.length,
    invalidFields: invalidFields.size,
    draftValid: validation.ok,
    tipsConfirmed,
    shiftOpen,
  });
  const canConfirm = block === null;
  const byAmount = draft.mode === "amounts";
  const locked = submitting || pollBlocked;

  const reshape = (next: CheckoutDraft) => {
    setTipReview(tipsNeedReview(draft.payments, next.payments));
    commit(next);
  };
  const onMode = (mode: CheckoutMode) => reshape(setMode(draft, mode, total));
  const onParts = (parts: number) => reshape(setMode(draft, "equal", total, parts));
  const onPatch = (i: number, patch: Partial<PaymentInput>) => {
    if (patch.tipCents !== undefined) setTipReview(false);
    commit(updatePayment(draft, i, patch));
  };

  const row = clampRow(activeRow, draft.payments.length);
  const onRemove = (i: number) => {
    // La fila activa sigue en el mismo pago (o pasa a la que ocupa el lugar del quitado).
    setActiveRow(rowAfterRemove(row, i, draft.payments.length));
    commit(removePayment(draft, i));
  };
  const onAdd = (method: PaymentMethod) => {
    // El pago nuevo queda activo: lo siguiente es teclear su importe.
    if (draft.payments.length < MAX_PAYMENTS) setActiveRow(draft.payments.length);
    commit(addPaymentWith(draft, total, method));
  };

  const totalSection = (
    <section aria-label={t("totalLabel")} className={`${card} flex flex-col gap-1`}>
      {order.discount_cents > 0 && (
        <>
          <p className="flex justify-between gap-3">
            <span>{t("grossLabel")}</span>
            <span className={moneyText}>{money(order.gross_cents)}</span>
          </p>
          <p className="flex justify-between gap-3">
            <span>{t("discountLabel")}</span>
            <span className={moneyText}>-{money(order.discount_cents)}</span>
          </p>
        </>
      )}
      <p className="flex flex-col gap-1">
        <span className="text-sm font-medium text-ink-2">{t("totalLabel")}</span>
        <span className={`${moneyText} break-all text-4xl font-semibold leading-none lg:text-5xl`}>{money(total)}</span>
      </p>
    </section>
  );

  return (
    <div className="flex w-full flex-col gap-4">
      {header}

      {changedTotal !== null && (
        <p role="status" className={`${card} font-medium`}>
          {t("changed", { amount: money(changedTotal) })}
        </p>
      )}

      {active.length === 0 ? (
        <>
          {totalSection}
          <p role="alert" className={errorText}>
            {t("empty")}
          </p>
        </>
      ) : (
        // Desde lg, dos columnas: resumen, modo y pagos | teclado de la fila activa y Confirmar
        // (fija arriba). En pantallas menores, una columna en el mismo orden de siempre.
        <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start lg:gap-6">
          <div className="flex min-w-0 flex-col gap-4">
            {totalSection}

            {total > 0 && (
              <div role="group" aria-label={t("modeLabel")} className="flex flex-wrap gap-2">
                {MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={locked || (m === "equal" && total < 2)}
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
                  disabled={locked || draft.parts <= 2}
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
                  disabled={locked || draft.parts >= Math.min(MAX_PAYMENTS, total)}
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
                  count={draft.payments.length}
                  payment={p}
                  amountEditable={byAmount}
                  canRemove={byAmount && draft.payments.length > 1}
                  problems={rowProblems(i)}
                  tipWarned={warned.includes(i)}
                  disabled={locked}
                  active={i === row}
                  expanded={rowExpanded(i, row, invalidFields)}
                  highlight={draft.payments.length > 1}
                  wide={wide}
                  asideSlot={keypadSlot}
                  onActivate={() => setActiveRow(i)}
                  onValidity={markField}
                  onChange={(patch) => onPatch(i, patch)}
                  onRemove={() => onRemove(i)}
                />
              ))}
            </ul>

            {byAmount && (
              <div role="group" aria-label={t("addPayment")} className="flex flex-wrap gap-2">
                {ADD_METHODS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={locked || draft.payments.length >= MAX_PAYMENTS}
                    className={`${chip} ${chipOff} flex-1 break-words disabled:opacity-50`}
                    onClick={() => onAdd(m)}
                  >
                    {t(`addWith.${m}`)}
                  </button>
                ))}
              </div>
            )}

            <section aria-label={t("summaryTitle")} className={`${card} flex flex-col gap-1`}>
              <h2 className="text-lg font-semibold">{t("summaryTitle")}</h2>
              <p className="flex justify-between gap-3">
                <span>{t("summaryPaid")}</span>
                <span className={moneyText}>{money(summary.paidCents)}</span>
              </p>
              {summary.remainingCents > 0 && (
                <p className={`flex justify-between gap-3 ${errorText}`}>
                  <span>{t("summaryMissing")}</span>
                  <span className={moneyText}>{money(summary.remainingCents)}</span>
                </p>
              )}
              <p className="flex justify-between gap-3">
                <span>{t("summaryTips")}</span>
                <span className={moneyText}>{money(summary.tipsCents)}</span>
              </p>
              <p className="flex justify-between gap-3">
                <span>{t("summaryGrand")}</span>
                <span className={moneyText}>{money(summary.grandCents)}</span>
              </p>
              <p className="flex justify-between gap-3 text-lg font-semibold">
                <span>{t("summaryChange")}</span>
                <span className={moneyText}>{money(summary.changeCents)}</span>
              </p>
              {summary.remainingCents > 0 && (
                <p className={`${moneyText} ${errorText}`}>{t("sumShort", { amount: money(summary.remainingCents) })}</p>
              )}
              {summary.remainingCents < 0 && (
                <p className={`${moneyText} ${errorText}`}>{t("sumOver", { amount: money(-summary.remainingCents) })}</p>
              )}
              {generalCount && <p className={errorText}>{t("problems.count")}</p>}
            </section>

            {tipReview && (
              <p role="status" className={`${card} border border-warn-ink text-base font-semibold text-warn-ink`}>
                {t("tipReview")}
              </p>
            )}

            {warned.length > 0 && (
              <label className={`${card} flex min-h-11 items-center gap-3 text-base`}>
                <input
                  type="checkbox"
                  className="size-6 shrink-0"
                  checked={tipOkFor === fingerprint}
                  disabled={locked}
                  onChange={(e) => setTipOkFor(e.target.checked ? fingerprint : null)}
                />
                <span>{t("tipWarnConfirm")}</span>
              </label>
            )}
          </div>

          <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-4">
            {/* Lugar del único teclado en pantalla desde lg (lo monta por portal el campo activo). */}
            {wide && <div ref={setKeypadSlot} className="min-w-0" />}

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

            {block === "field" && (
              <p role="alert" className={errorText}>
                {t("fieldsInvalid")}
              </p>
            )}
            {block === "no_shift" && (
              <div role="alert" className="flex flex-col items-start gap-2">
                <p className={errorText}>{t("noShift")}</p>
                <Link href="/caja/turno" className={btn}>
                  {t("goShift")}
                </Link>
              </div>
            )}
            {block === "poll" && <p className="text-sm">{t("pollBlocked")}</p>}

            {/* El importe del botón es lo que paga el cliente (cuenta más propinas); no cambia lo que se envía. */}
            <button type="button" disabled={!canConfirm} className={`${btnPrimaryXl} tnum`} onClick={confirm}>
              {submitting
                ? t("confirming")
                : draft.payments.length > 1
                  ? t("confirmAll", { amount: money(summary.grandCents), count: draft.payments.length })
                  : t("confirm", { amount: money(summary.grandCents) })}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
