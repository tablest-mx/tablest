"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { btnPrimary, errorText, field } from "@/components/ui/classes";
import { adjustRequestFor, parseStampDelta, type AdjustRequest } from "@/lib/customers/panel-view";
import { reasonOf } from "@/lib/customers/validate";
import { newRequestId } from "@/lib/orders/payments";
import { adjustCustomerStampsAction } from "../actions";

/**
 * Ajuste de sellos desde la ficha (dueño o gerente con `customer.manage`: sin PIN; la base lo
 * exige de nuevo). El identificador del intento se conserva mientras no cambien sellos ni motivo:
 * un reintento tras un fallo no duplica el ajuste.
 */
export default function AdminStampsForm({ orgId, customerId }: { orgId: string; customerId: string }) {
  const t = useTranslations("clientes.adjust");
  const tErr = useTranslations("clientes.errors");
  const router = useRouter();
  const id = useId();
  const [deltaText, setDeltaText] = useState("");
  const [reasonText, setReasonText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const requestRef = useRef<AdjustRequest | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setDone(null);
    const delta = parseStampDelta(deltaText);
    const reason = reasonOf(reasonText);
    if (delta === null || reason === null) {
      setError(t("invalid"));
      return;
    }
    setError(null);
    setPending(true);
    const req = adjustRequestFor(requestRef.current, customerId, delta, reason, newRequestId);
    requestRef.current = req;
    try {
      const res = await adjustCustomerStampsAction(orgId, {
        customerId,
        delta,
        reason,
        requestId: req.id,
        authorizationId: null,
      });
      if (!res.ok) {
        setError(tErr(res.error));
        return;
      }
      requestRef.current = null;
      setDeltaText("");
      setReasonText("");
      setDone(t("done", { stamps: res.data.stamps }));
      router.refresh();
    } catch {
      setError(tErr("failed"));
    } finally {
      setPending(false);
    }
  };

  const clear = () => {
    setError(null);
    setDone(null);
  };

  return (
    <form onSubmit={submit} noValidate className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4">
      <h2 className="text-xl font-semibold">{t("title")}</h2>
      <p className="text-sm text-ink-2">{t("hint")}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[8rem_minmax(0,1fr)]">
        <label htmlFor={`${id}-delta`} className="flex flex-col gap-1 text-sm font-medium">
          {t("delta")}
          <input
            id={`${id}-delta`}
            className={`${field} tnum font-normal`}
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
            value={deltaText}
            onChange={(e) => {
              setDeltaText(e.target.value);
              clear();
            }}
          />
        </label>
        <label htmlFor={`${id}-reason`} className="flex flex-col gap-1 text-sm font-medium">
          {t("reason")}
          <input
            id={`${id}-reason`}
            className={`${field} font-normal`}
            autoComplete="off"
            maxLength={200}
            value={reasonText}
            onChange={(e) => {
              setReasonText(e.target.value);
              clear();
            }}
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={btnPrimary} disabled={pending}>
          {pending ? t("saving") : t("save")}
        </button>
        {done && (
          <span role="status" className="text-sm">
            {done}
          </span>
        )}
      </div>
      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}
    </form>
  );
}
