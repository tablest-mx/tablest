"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useState, useTransition } from "react";
import { formatCents, parsePesosToCents } from "@/lib/catalog/money";
import { boardErrorKey, type OrderErrorKey } from "@/lib/orders/errors";
import type { OpenShift, ShiftClosed } from "@/lib/orders/service";
import { formatWhen } from "@/lib/orders/format-when";
import { useMounted } from "@/lib/orders/use-mounted";
import { usePolling } from "@/lib/orders/use-polling";
import {
  addCashMovementAction,
  closeShiftAction,
  getOpenShiftAction,
  listOpenOrdersAction,
} from "../../orders-actions";
import OpenShiftForm from "../../_components/OpenShiftForm";
import { btn, btnPrimary, card, errorText, field } from "../../_components/ui";

export type ShiftPanelData = { shift: OpenShift | null; openOrders: number };

const POLL_MS = 5000;

const PLACEHOLDER = "…";

/**
 * Fecha y hora en la zona de quien mira. El servidor puede estar en otra zona (UTC), así que
 * nunca se formatea en el servidor: hasta montar se pinta un marcador estable y ya en el
 * navegador, la hora local de la caja.
 */
function useWhenText(): (iso: string, locale: "es" | "en") => string {
  const mounted = useMounted();
  return (iso, locale) => (mounted ? formatWhen(iso, locale) : PLACEHOLDER);
}

// Antes de montar el texto es solo un marcador: se oculta (conserva el espacio) para que no
// parpadee un "…" visible antes de la hora local.
const HIDDEN_UNTIL_MOUNTED = "invisible";

function When({ iso, locale }: { iso: string; locale: "es" | "en" }) {
  const mounted = useMounted();
  const text = useWhenText();
  return (
    <time dateTime={iso} className={mounted ? undefined : HIDDEN_UNTIL_MOUNTED}>
      {text(iso, locale)}
    </time>
  );
}

/**
 * Turno abierto: datos, movimientos de entrada/salida con motivo y corte con efectivo contado.
 * Muestra esperado y diferencia tras cerrar. Sondea para ver los movimientos de otros dispositivos.
 */
export default function ShiftPanel({
  initial,
  canManage,
}: {
  initial: ShiftPanelData;
  canManage: boolean;
}) {
  const t = useTranslations("caja.shift");
  const tErr = useTranslations("caja.errors");
  const locale = useLocale() === "en" ? "en" : "es";
  const mounted = useMounted();
  const whenText = useWhenText();
  const [data, setData] = useState<ShiftPanelData>(initial);
  const [refreshError, setRefreshError] = useState(false);
  const [closed, setClosed] = useState<ShiftClosed | null>(null);

  const [kind, setKind] = useState<"in" | "out">("in");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [moveError, setMoveError] = useState<string | null>(null);

  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  // Id del turno cuyo cierre se está confirmando: si el sondeo trae otro turno, la confirmación no vale.
  const [confirmingFor, setConfirmingFor] = useState<string | null>(null);
  const [closeErrorKey, setCloseErrorKey] = useState<OrderErrorKey | null>(null);
  const [closeInvalid, setCloseInvalid] = useState(false);

  const [pending, startTransition] = useTransition();

  const { refreshNow } = usePolling(async () => {
    const [shift, orders] = await Promise.all([getOpenShiftAction(), listOpenOrdersAction()]);
    // Lanza ante un `!ok` para que el sondeo cuente el fallo y aplique el retroceso.
    if (!shift.ok || !orders.ok) {
      setRefreshError(true);
      throw new Error("refresh");
    }
    setRefreshError(false);
    setData({ shift: shift.data, openOrders: orders.data.length });
  }, POLL_MS);

  const shift = data.shift;
  const confirming = shift !== null && confirmingFor === shift.id;
  const setConfirming = (on: boolean) => setConfirmingFor(on && shift ? shift.id : null);
  const money = (cents: number) => formatCents(cents, locale);

  const addMovement = (e: React.FormEvent) => {
    e.preventDefault();
    if (!shift) return;
    const cents = parsePesosToCents(amount);
    if (cents === null || cents <= 0) {
      setMoveError(t("invalidAmount"));
      return;
    }
    if (reason.trim() === "") {
      setMoveError(t("invalidReason"));
      return;
    }
    setMoveError(null);
    startTransition(async () => {
      const res = await addCashMovementAction(shift.id, kind, cents, reason);
      if (res.ok) {
        setAmount("");
        setReason("");
      } else {
        setMoveError(tErr(boardErrorKey(res.error)));
      }
      refreshNow();
    });
  };

  const askClose = (e: React.FormEvent) => {
    e.preventDefault();
    const cents = parsePesosToCents(counted);
    setCloseErrorKey(null);
    if (cents === null) {
      setCloseInvalid(true);
      setConfirming(false);
      return;
    }
    setCloseInvalid(false);
    setConfirming(true);
  };

  const doClose = () => {
    if (!shift) return;
    const cents = parsePesosToCents(counted);
    if (cents === null) return;
    setCloseErrorKey(null);
    startTransition(async () => {
      // Mínimo de la Tarea 7: terminal y transferencia en 0 y sin presentes para el reparto.
      // La pantalla de corte por forma de pago llega con la Tarea 13.
      const res = await closeShiftAction({
        shiftId: shift.id,
        counted: { cashCents: cents, cardCents: 0, transferCents: 0 },
        note,
        tipMembers: [],
      });
      if (res.ok) {
        setClosed(res.data);
        setConfirming(false);
      } else {
        setCloseErrorKey(boardErrorKey(res.error));
        setConfirming(false);
      }
      refreshNow();
    });
  };

  if (closed) {
    const diff = closed.difference_cents;
    return (
      <section className={`${card} flex flex-col gap-2`} aria-labelledby="shift-closed">
        <h2 id="shift-closed" className="text-xl font-semibold">
          {t("closedTitle")}
        </h2>
        <p>{t("expected", { amount: money(closed.expected_cash_cents) })}</p>
        <p>{t("countedResult", { amount: money(closed.counted_cash_cents) })}</p>
        <p role="status" className="font-semibold">
          {diff === 0
            ? t("differenceZero")
            : diff > 0
              ? t("differenceOver", { amount: money(diff) })
              : t("differenceShort", { amount: money(-diff) })}
        </p>
      </section>
    );
  }

  if (!shift) {
    return (
      <div className="flex flex-col gap-4">
        <p>{t("noShift")}</p>
        {canManage ? <OpenShiftForm onDone={refreshNow} /> : <p className="text-sm">{t("readOnly")}</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {refreshError && (
        <p role="status" className="text-sm opacity-80">
          {t("refreshFailed")}
        </p>
      )}

      <section className={`${card} flex flex-col gap-1`} aria-label={t("title")}>
        <p className={mounted ? undefined : HIDDEN_UNTIL_MOUNTED}>
          {t("openedAt", { when: whenText(shift.opened_at, locale) })}
        </p>
        <p>{t("openingAmount", { amount: money(shift.opening_cash_cents) })}</p>
        <p>{t("openOrdersCount", { count: data.openOrders })}</p>
      </section>

      <section aria-labelledby="shift-movements" className="flex flex-col gap-3">
        <h2 id="shift-movements" className="text-xl font-semibold">
          {t("movements")}
        </h2>
        {shift.movements.length === 0 ? (
          <p className="text-sm opacity-80">{t("noMovements")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {shift.movements.map((m) => (
              <li
                key={m.id}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-md border border-foreground/30 p-3"
              >
                <span className="min-w-0 break-words">
                  <span className="font-semibold">{t(m.kind)}</span> · {m.reason}
                </span>
                <span className="shrink-0">
                  {m.kind === "out" ? "−" : "+"}
                  {money(m.amount_cents)}
                </span>
                <span className="basis-full text-xs opacity-70">
                  <When iso={m.created_at} locale={locale} />
                </span>
              </li>
            ))}
          </ul>
        )}

        {canManage && (
          <form onSubmit={addMovement} className={`${card} flex flex-col gap-3`}>
            <div className="flex flex-wrap gap-3">
              <label className="flex min-w-32 flex-1 flex-col gap-1 text-sm">
                {t("kind")}
                <select
                  className={field}
                  value={kind}
                  onChange={(e) => setKind(e.target.value === "out" ? "out" : "in")}
                >
                  <option value="in">{t("in")}</option>
                  <option value="out">{t("out")}</option>
                </select>
              </label>
              <label className="flex min-w-32 flex-1 flex-col gap-1 text-sm">
                {t("amount")}
                <input
                  className={field}
                  inputMode="decimal"
                  autoComplete="off"
                  value={amount}
                  required
                  onChange={(e) => setAmount(e.target.value)}
                />
              </label>
            </div>
            <label className="flex flex-col gap-1 text-sm">
              {t("reason")}
              <input
                className={field}
                value={reason}
                maxLength={200}
                required
                autoComplete="off"
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            {moveError && (
              <p role="alert" className={errorText}>
                {moveError}
              </p>
            )}
            <button type="submit" disabled={pending} className={btn}>
              {pending && !confirming ? t("adding") : t("addMovement")}
            </button>
          </form>
        )}
      </section>

      {canManage ? (
        <section aria-labelledby="shift-close" className={`${card} flex flex-col gap-3`}>
          <h2 id="shift-close" className="text-xl font-semibold">
            {t("closeTitle")}
          </h2>
          <p className="text-sm opacity-80">{t("closeHint")}</p>
          <form onSubmit={askClose} className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-sm">
              {t("counted")}
              <input
                className={field}
                inputMode="decimal"
                autoComplete="off"
                value={counted}
                required
                aria-invalid={closeInvalid}
                onChange={(e) => {
                  setCounted(e.target.value);
                  setConfirming(false);
                }}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t("note")}
              <input
                className={field}
                value={note}
                maxLength={500}
                autoComplete="off"
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            {closeInvalid && (
              <p role="alert" className={errorText}>
                {t("invalidAmount")}
              </p>
            )}
            {closeErrorKey && (
              <div role="alert" className={`${errorText} flex flex-col gap-2`}>
                <p>{tErr(closeErrorKey)}</p>
                {closeErrorKey === "open_orders" && (
                  <Link href="/caja" className={`${btn} self-start text-foreground`}>
                    {t("seeOrders")}
                  </Link>
                )}
              </div>
            )}
            {!confirming && (
              <button type="submit" disabled={pending} className={btnPrimary}>
                {t("close")}
              </button>
            )}
          </form>
          {confirming && (
            <div className="flex flex-col gap-3" role="group" aria-label={t("close")}>
              <p className="font-medium">
                {t("confirmClose", { amount: money(parsePesosToCents(counted) ?? 0) })}
              </p>
              <div className="flex flex-wrap gap-3">
                <button type="button" disabled={pending} className={btnPrimary} onClick={doClose}>
                  {pending ? t("closing") : t("confirm")}
                </button>
                <button type="button" disabled={pending} className={btn} onClick={() => setConfirming(false)}>
                  {t("cancel")}
                </button>
              </div>
            </div>
          )}
        </section>
      ) : (
        <p className="text-sm">{t("readOnly")}</p>
      )}
    </div>
  );
}
