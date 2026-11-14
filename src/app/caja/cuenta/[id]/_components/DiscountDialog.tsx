"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useState, type ReactNode } from "react";
import { useDialogFocus } from "@/components/useDialogFocus";
import { formatCents } from "@/lib/catalog/money";
import { discountBase, parseDiscountInput, reasonError } from "@/lib/orders/account-state";
import { discountAmount } from "@/lib/orders/payments";
import type { OrderDetail } from "@/lib/orders/service";
import { btn, btnPrimary, errorText, field } from "../../../_components/ui";
import type { ActionHandler, ActionKind } from "./types";

const MAX_REASON = 200;

/**
 * Descuento manual por cuenta: porcentaje o monto, con motivo. El importe que se calcula aquí es
 * SOLO para mostrar (misma fórmula que la base); lo que viaja es el valor tecleado y la base
 * recalcula y decide. Sin `discount.apply`, al confirmar se pide a un gerente que autorice
 * viendo ese importe. Los avisos de la acción se pintan dentro (`notice`): la capa del diálogo
 * tapa la página.
 */
export default function DiscountDialog({
  order,
  busyKind,
  needsManager,
  authPending = false,
  notice,
  onApply,
  onClose,
}: {
  order: OrderDetail;
  busyKind: ActionKind | null;
  /** Quien opera no tiene `discount.apply`: un gerente autorizará el importe. */
  needsManager: boolean;
  /** El diálogo del gerente está encima: Escape lo cancela a él, no cierra este. */
  authPending?: boolean;
  notice?: ReactNode;
  /** `value`: puntos base (porcentaje) o centavos (monto). true si se aplicó (se cierra). */
  onApply: ActionHandler<[kind: "percent" | "amount", value: number, reason: string]>;
  onClose: () => void;
}) {
  const t = useTranslations("caja.account.discount");
  const tl = useTranslations("caja.account.lines");
  const locale = useLocale() === "en" ? "en" : "es";
  const dialogRef = useDialogFocus<HTMLDivElement>();
  const valueId = useId();
  const reasonId = useId();
  const busy = busyKind !== null;
  const [kind, setKind] = useState<"percent" | "amount">("percent");
  const [text, setText] = useState("");
  const [reason, setReason] = useState("");
  const [reasonIssue, setReasonIssue] = useState<"empty" | "control" | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy && !authPending) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy, authPending]);

  const base = discountBase(order);
  const value = parseDiscountInput(kind, text);
  const amount = value === null ? null : discountAmount(base, kind, value);
  const showInvalid = text.trim() !== "" && amount === null;

  const submit = async () => {
    const r = reason.trim();
    const issue = reasonError(r);
    if (issue) {
      setReasonIssue(issue);
      return;
    }
    if (value === null || amount === null || busy) return;
    await onApply(kind, value, r);
  };

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="discount-title"
        className="flex max-h-[95dvh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-t-lg bg-background p-4 text-foreground shadow-lg outline-none sm:rounded-lg"
      >
        <h2 id="discount-title" className="text-xl font-semibold">
          {t("title")}
        </h2>
        {notice}
        <div role="group" aria-label={t("kindLabel")} className="grid grid-cols-2 gap-2">
          {(["percent", "amount"] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              disabled={busy}
              className={`${btn} ${kind === k ? "bg-foreground text-background" : ""}`}
              onClick={() => {
                setKind(k);
                setText("");
              }}
            >
              {k === "percent" ? t("kindPercent") : t("kindAmount")}
            </button>
          ))}
        </div>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label htmlFor={valueId} className="flex flex-col gap-1 text-sm">
            {kind === "percent" ? t("valuePercent") : t("valueAmount")}
            <input
              id={valueId}
              className={field}
              value={text}
              inputMode="decimal"
              autoComplete="off"
              maxLength={12}
              aria-invalid={showInvalid}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <label htmlFor={reasonId} className="flex flex-col gap-1 text-sm">
            {t("reason")}
            <input
              id={reasonId}
              className={field}
              value={reason}
              maxLength={MAX_REASON}
              autoComplete="off"
              aria-invalid={reasonIssue !== null}
              onChange={(e) => {
                setReason(e.target.value);
                setReasonIssue(null);
              }}
            />
          </label>
          {reasonIssue && (
            <p role="alert" className={errorText}>
              {reasonIssue === "control" ? tl("reasonControl") : tl("needsReason")}
            </p>
          )}
          <p className="text-sm opacity-80">{t("base", { amount: formatCents(base, locale) })}</p>
          {amount !== null ? (
            <p aria-live="polite" className="text-lg font-semibold">
              {t("preview", { amount: formatCents(amount, locale) })}
            </p>
          ) : (
            showInvalid && (
              <p role="alert" className={errorText}>
                {t("previewInvalid")}
              </p>
            )
          )}
          {needsManager && <p className="text-sm">{t("needsManager")}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnPrimary} disabled={busy || amount === null}>
              {busyKind === "discount" ? t("applying") : t("apply")}
            </button>
            <button type="button" className={btn} disabled={busy} onClick={onClose}>
              {t("cancel")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
