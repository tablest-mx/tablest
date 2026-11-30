"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { recordWasteAction } from "@/app/inventario/actions";
import { btn, btnPrimary, errorText, field, fieldBad } from "@/components/ui/classes";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { validateWaste } from "@/lib/inventory/count-view";
import { WASTE_REASONS } from "@/lib/inventory/stock";
import type { StockRow } from "@/lib/inventory/types";
import { useAttempt } from "./useAttempt";

type Flags = { item: boolean; qty: boolean; reason: boolean; note: boolean };
const CLEAN: Flags = { item: false, qty: false, reason: false, note: false };

/** Merma con motivos en lenguaje de cocina y nota opcional; pide confirmación antes de descontar. */
export default function WastePanel({ rows, orgId, branchId }: { rows: StockRow[]; orgId: string; branchId: string }) {
  const t = useTranslations("inventario.counts");
  const tErr = useTranslations("inventario.errors");
  const [itemId, setItemId] = useState("");
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [flags, setFlags] = useState<Flags>(CLEAN);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  const attempt = useAttempt();
  const item = rows.find((r) => r.itemId === itemId);

  const review = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setDone(false);
    const check = validateWaste(qty, reason, note);
    const noItem = !item;
    if (!check.ok || noItem) {
      setFlags({
        item: noItem,
        qty: !check.ok && check.qtyInvalid,
        reason: !check.ok && check.reasonInvalid,
        note: !check.ok && check.noteInvalid,
      });
      return;
    }
    setFlags(CLEAN);
    setConfirming(true);
  };

  const confirm = () => {
    const check = validateWaste(qty, reason, note);
    if (!check.ok || !item) return;
    const input = { itemId: item.itemId, qty: check.qty, reason: check.reason, note: check.note };
    const requestId = attempt.idFor(JSON.stringify(input));
    setError(null);
    startTransition(async () => {
      const res = await recordWasteAction({ ...input, requestId }, orgId, branchId);
      if (res.ok) {
        attempt.done();
        setDone(true);
        setConfirming(false);
        setItemId("");
        setQty("");
        setReason("");
        setNote("");
      } else {
        setError(tErr(catalogErrorKey(res.error)));
      }
    });
  };

  if (confirming && item) {
    return (
      <section aria-label={t("modeWaste")} className="flex flex-col gap-3">
        <p className="text-base font-medium">
          {t("wasteConfirm", { qty: qty.trim(), unit: item.baseUnit, name: item.name, reason: t(`reasons.${reason}`) })}
        </p>
        {error && (
          <p role="alert" className={errorText}>
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnPrimary} disabled={pending} onClick={confirm}>
            {pending ? t("saving") : t("wasteSave")}
          </button>
          <button type="button" className={btn} disabled={pending} onClick={() => setConfirming(false)}>
            {t("back")}
          </button>
        </div>
      </section>
    );
  }

  return (
    <form onSubmit={review} noValidate aria-label={t("modeWaste")} className="flex flex-col gap-3">
      <p className="text-sm text-ink-2">{t("wasteIntro")}</p>
      <div className="flex flex-wrap items-start gap-3">
        <label htmlFor="waste-item" className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
          {t("wasteItem")}
          <select
            id="waste-item"
            className={flags.item ? fieldBad : field}
            value={itemId}
            aria-invalid={flags.item}
            onChange={(e) => setItemId(e.target.value)}
          >
            <option value="">{t("choose")}</option>
            {rows.map((r) => (
              <option key={r.itemId} value={r.itemId}>
                {r.name} ({r.baseUnit})
              </option>
            ))}
          </select>
          {flags.item && (
            <span role="alert" className={errorText}>
              {t("invalidItem")}
            </span>
          )}
        </label>
        <label htmlFor="waste-qty" className="flex min-w-0 flex-1 basis-32 flex-col gap-1 text-sm">
          {item ? t("wasteQty", { unit: item.baseUnit }) : t("wasteQtyBare")}
          <input
            id="waste-qty"
            className={flags.qty ? fieldBad : field}
            inputMode="decimal"
            autoComplete="off"
            value={qty}
            aria-invalid={flags.qty}
            onChange={(e) => setQty(e.target.value)}
          />
          {flags.qty && (
            <span role="alert" className={errorText}>
              {t("invalidQty")}
            </span>
          )}
        </label>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm">{t("wasteReason")}</legend>
        <div className="flex flex-wrap gap-2">
          {WASTE_REASONS.map((r) => (
            <label
              key={r}
              className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-4 py-2 text-sm font-semibold ${
                reason === r ? "border-accent text-accent" : "border-line text-ink"
              }`}
            >
              <input type="radio" name="waste-reason" value={r} checked={reason === r} onChange={() => setReason(r)} className="size-4" />
              {t(`reasons.${r}`)}
            </label>
          ))}
        </div>
        {flags.reason && (
          <p role="alert" className={errorText}>
            {t("invalidReason")}
          </p>
        )}
      </fieldset>
      <label htmlFor="waste-note" className="flex flex-col gap-1 text-sm">
        {t("wasteNote")}
        <input
          id="waste-note"
          className={flags.note ? fieldBad : field}
          autoComplete="off"
          value={note}
          aria-invalid={flags.note}
          onChange={(e) => setNote(e.target.value)}
        />
        {flags.note && (
          <span role="alert" className={errorText}>
            {t("invalidNote")}
          </span>
        )}
      </label>
      <div aria-live="polite">
        {done && <p className="text-sm font-medium text-ink">{t("wasteSaved")}</p>}
        {error && (
          <p role="alert" className={errorText}>
            {error}
          </p>
        )}
      </div>
      <div>
        <button type="submit" className={btnPrimary}>
          {t("wasteReview")}
        </button>
      </div>
    </form>
  );
}
