"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { parsePesosToCents } from "@/lib/catalog/money";
import { boardErrorKey } from "@/lib/orders/errors";
import { openShiftAction } from "../orders-actions";
import { btnPrimary, card, errorText, field } from "./ui";

/** Apertura de turno con el fondo en pesos. Solo se muestra a quien tiene `shift.manage`. */
export default function OpenShiftForm({ onDone }: { onDone: () => void }) {
  const t = useTranslations("caja.shift");
  const tErr = useTranslations("caja.errors");
  const [cash, setCash] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const cents = parsePesosToCents(cash);
    if (cents === null) {
      setError(t("invalidAmount"));
      return;
    }
    setError(null);
    startTransition(async () => {
      const res = await openShiftAction(cents);
      if (res.ok) {
        setCash("");
        onDone();
        return;
      }
      setError(tErr(boardErrorKey(res.error)));
      // Otro dispositivo ya lo abrió, o cambió algo: se recarga para ver lo vigente.
      if (res.error === "shift_already_open") onDone();
    });
  };

  return (
    <form onSubmit={submit} className={`${card} flex flex-col gap-3`} aria-labelledby="open-shift-title">
      <h2 id="open-shift-title" className="text-xl font-semibold">
        {t("openTitle")}
      </h2>
      <p className="text-sm text-ink-2">{t("openHint")}</p>
      <label className="flex flex-col gap-1 text-sm">
        {t("openingCash")}
        <input
          className={field}
          inputMode="decimal"
          autoComplete="off"
          value={cash}
          required
          aria-invalid={error !== null}
          aria-describedby={error ? "open-shift-error" : undefined}
          onChange={(e) => setCash(e.target.value)}
        />
      </label>
      {error && (
        <p id="open-shift-error" role="alert" className={errorText}>
          {error}
        </p>
      )}
      <button type="submit" disabled={pending} className={btnPrimary}>
        {pending ? t("openingNow") : t("open")}
      </button>
    </form>
  );
}
