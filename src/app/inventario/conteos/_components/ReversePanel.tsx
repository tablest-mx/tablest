"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { reverseItemAction } from "@/app/inventario/actions";
import { btn, btnPrimary, errorText, field, fieldBad } from "@/components/ui/classes";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { validateReverse, type VoidedLine } from "@/lib/inventory/count-view";
import { useAttempt } from "./useAttempt";

/** Mensaje de un error del reverso: conflict y not_found tienen texto propio y claro. */
export function reverseErrorKey(error: unknown): "reverseConflict" | "reverseNotFound" | null {
  if (error === "conflict") return "reverseConflict";
  if (error === "not_found") return "reverseNotFound";
  return null;
}

const dateOf = (iso: string | null, locale: string) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(locale === "en" ? "en" : "es-MX", { dateStyle: "short", timeStyle: "short" });
};

/**
 * Reverso manual de una línea anulada ("no se preparó"): devuelve a Existencias lo que descontó.
 * Una vez por línea; con una línea activa o ya revertida muestra un mensaje claro.
 */
export default function ReversePanel({ voided, orgId, branchId }: { voided: VoidedLine[]; orgId: string; branchId: string }) {
  const t = useTranslations("inventario.counts");
  const tErr = useTranslations("inventario.errors");
  const locale = useLocale();
  const [line, setLine] = useState("");
  const [reason, setReason] = useState("");
  const [flags, setFlags] = useState({ line: false, reason: false });
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  const attempt = useAttempt();

  const review = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setDone(false);
    const check = validateReverse(line, reason);
    if (!check.ok) {
      setFlags({ line: check.lineInvalid, reason: check.reasonInvalid });
      return;
    }
    setFlags({ line: false, reason: false });
    setConfirming(true);
  };

  const confirm = () => {
    const check = validateReverse(line, reason);
    if (!check.ok) return;
    const input = { orderItemId: check.orderItemId, reason: check.reason };
    const requestId = attempt.idFor(JSON.stringify(input));
    setError(null);
    startTransition(async () => {
      const res = await reverseItemAction({ ...input, requestId }, orgId, branchId);
      if (res.ok) {
        attempt.done();
        setDone(true);
        setConfirming(false);
        setLine("");
        setReason("");
      } else {
        const own = reverseErrorKey(res.error);
        setError(own ? t(own) : tErr(catalogErrorKey(res.error)));
        setConfirming(false);
      }
    });
  };

  if (confirming) {
    return (
      <section aria-label={t("modeReverse")} className="flex flex-col gap-3">
        <p className="text-base font-medium">{t("reverseConfirm")}</p>
        <p className="text-sm text-ink-2">{reason.trim()}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnPrimary} disabled={pending} onClick={confirm}>
            {pending ? t("saving") : t("reverseSave")}
          </button>
          <button type="button" className={btn} disabled={pending} onClick={() => setConfirming(false)}>
            {t("back")}
          </button>
        </div>
      </section>
    );
  }

  return (
    <form onSubmit={review} noValidate aria-label={t("modeReverse")} className="flex flex-col gap-3">
      <p className="text-sm text-ink-2">{t("reverseIntro")}</p>
      <h3 className="text-base font-semibold">{t("reverseCandidates")}</h3>
      {voided.length === 0 ? (
        <p role="status" className="rounded-lg border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-sm text-ink-2">
          {t("reverseNone")}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {voided.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center gap-3 py-2">
              <div className="min-w-0 flex-1 basis-40">
                <p className="font-medium">{t("qtyTimes", { qty: v.qty, name: v.name })}</p>
                <p className="text-sm text-ink-2">{dateOf(v.voidedAt, locale)}</p>
              </div>
              <button type="button" className={btn} aria-pressed={line === v.id} onClick={() => setLine(v.id)}>
                {t("reversePick")}
              </button>
            </li>
          ))}
        </ul>
      )}
      <label htmlFor="reverse-line" className="flex flex-col gap-1 text-sm">
        {t("reverseLine")}
        <input
          id="reverse-line"
          className={flags.line ? fieldBad : field}
          autoComplete="off"
          spellCheck={false}
          value={line}
          aria-invalid={flags.line}
          onChange={(e) => setLine(e.target.value)}
        />
        {flags.line && (
          <span role="alert" className={errorText}>
            {t("invalidLine")}
          </span>
        )}
      </label>
      <label htmlFor="reverse-reason" className="flex flex-col gap-1 text-sm">
        {t("reverseReason")}
        <input
          id="reverse-reason"
          className={flags.reason ? fieldBad : field}
          autoComplete="off"
          value={reason}
          aria-invalid={flags.reason}
          onChange={(e) => setReason(e.target.value)}
        />
        {flags.reason && (
          <span role="alert" className={errorText}>
            {t("invalidReasonText")}
          </span>
        )}
      </label>
      <div aria-live="polite">
        {done && <p className="text-sm font-medium text-ink">{t("reverseSaved")}</p>}
        {error && (
          <p role="alert" className={errorText}>
            {error}
          </p>
        )}
      </div>
      <div>
        <button type="submit" className={btnPrimary}>
          {t("reverseReview")}
        </button>
      </div>
    </form>
  );
}
