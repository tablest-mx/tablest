"use client";

import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import ManagerAuthDialog from "@/components/ManagerAuthDialog";
import type { CustomerErrorKey, CustomerResult } from "@/lib/customers/errors";
import { adjustRequestFor, parseStampDelta, type AdjustRequest } from "@/lib/customers/panel-view";
import { maskPhone } from "@/lib/customers/phone";
import type { CustomerSummary } from "@/lib/customers/types";
import { reasonOf, stampAdjustAuthAmount } from "@/lib/customers/validate";
import { newRequestId } from "@/lib/orders/payments";
import { btn, btnPrimary, errorText, field } from "../../../_components/ui";

const MAX_REASON = 200;

export type AdjustInput = {
  customerId: string;
  delta: number;
  reason: string;
  requestId: string;
  authorizationId: string | null;
};

/**
 * Ajuste manual de sellos desde la caja (motivo y ± sellos). Sin `loyalty.adjust`, un gerente lo
 * autoriza con su PIN: el comprobante queda atado al cliente, al motivo y a los sellos con su signo
 * (`stampAdjustAuthAmount`; la base los compara al canjearlo). El identificador del intento se conserva mientras no cambien cliente,
 * sellos ni motivo: un reintento tras un fallo no duplica el ajuste.
 */
export default function StampsAdjustForm({
  customer,
  canAdjust,
  disabled,
  onAdjust,
  onDone,
  onCancel,
}: {
  customer: CustomerSummary;
  /** Quien opera tiene `loyalty.adjust` (la base lo exige de nuevo). */
  canAdjust: boolean;
  disabled: boolean;
  onAdjust: (input: AdjustInput) => Promise<CustomerResult<{ ledgerId: string; balance: number; stamps: number }>>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("caja.customerPanel");
  const tErr = useTranslations("caja.errors");
  const id = useId();
  const [deltaText, setDeltaText] = useState("");
  const [reasonText, setReasonText] = useState("");
  const [error, setError] = useState<CustomerErrorKey | "adjustInvalid" | null>(null);
  const [pending, setPending] = useState(false);
  const [ask, setAsk] = useState<{ delta: number; reason: string } | null>(null);
  const requestRef = useRef<AdjustRequest | null>(null);
  const inFlight = useRef(false);

  const send = async (delta: number, reason: string, authorizationId: string | null) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    const req = adjustRequestFor(requestRef.current, customer.id, delta, reason, newRequestId);
    requestRef.current = req;
    let res: CustomerResult<unknown>;
    try {
      res = await onAdjust({ customerId: customer.id, delta, reason, requestId: req.id, authorizationId });
    } catch {
      res = { ok: false, error: "failed" };
    } finally {
      inFlight.current = false;
      setPending(false);
    }
    if (res.ok) {
      requestRef.current = null;
      onDone();
    } else {
      setError(res.error);
    }
  };

  const submit = () => {
    const delta = parseStampDelta(deltaText);
    const reason = reasonOf(reasonText);
    if (delta === null || reason === null) {
      setError("adjustInvalid");
      return;
    }
    if (canAdjust) void send(delta, reason, null);
    else setAsk({ delta, reason });
  };

  const name = customer.displayName ?? t("noName");
  const busy = disabled || pending;

  return (
    <>
      <form
        className="flex flex-col gap-2 border-t border-line pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) submit();
        }}
      >
        <p className="font-semibold">{t("adjust")}</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
          <label htmlFor={`${id}-delta`} className="flex flex-col gap-1 text-sm font-medium">
            {t("adjustDelta")}
            <input
              id={`${id}-delta`}
              className={`${field} tnum font-normal`}
              inputMode="numeric"
              autoComplete="off"
              value={deltaText}
              maxLength={4}
              onChange={(e) => {
                setDeltaText(e.target.value);
                setError(null);
              }}
            />
          </label>
          <label htmlFor={`${id}-reason`} className="flex flex-col gap-1 text-sm font-medium">
            {t("adjustReason")}
            <input
              id={`${id}-reason`}
              className={`${field} font-normal`}
              autoComplete="off"
              value={reasonText}
              maxLength={MAX_REASON}
              onChange={(e) => {
                setReasonText(e.target.value);
                setError(null);
              }}
            />
          </label>
        </div>
        {error && (
          <p role="alert" className={errorText}>
            {error === "adjustInvalid" ? t("adjustInvalid") : tErr(error)}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={btnPrimary} disabled={busy}>
            {pending ? t("adjustSaving") : t("adjustSave")}
          </button>
          <button type="button" className={btn} disabled={pending} onClick={onCancel}>
            {t("cancel")}
          </button>
        </div>
      </form>
      {/* Fuera del <form>: el diálogo tiene su propio formulario (no se anidan). */}
      {ask && (
        <ManagerAuthDialog
          key={`${customer.id}:${ask.delta}:${ask.reason}`}
          permissionKey="loyalty.adjust"
          subjectId={customer.id}
          subjectReason={ask.reason}
          // La base compara los sellos con signo codificado; no es dinero: se muestra en `details`.
          subjectAmountCents={stampAdjustAuthAmount(ask.delta)}
          hideAmount
          details={
            <div className="flex flex-col gap-1 text-left">
              <p className="font-semibold">{t("adjustAuthTitle")}</p>
              <p className="break-words">
                {t("adjustAuthCustomer", { name: `${name} ${maskPhone(customer.phoneLast4)}` })}
              </p>
              <p className="tnum text-lg font-semibold">
                {t("adjustAuthDelta", { delta: ask.delta > 0 ? `+${ask.delta}` : String(ask.delta) })}
              </p>
            </div>
          }
          onAuthorized={(a) => {
            const shown = ask;
            setAsk(null);
            void send(shown.delta, shown.reason, a.authorizationId);
          }}
          onCancel={() => setAsk(null)}
        />
      )}
    </>
  );
}
