"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { btn, btnPrimary, card, errorText, field } from "../../../_components/ui";
import type { ActionHandler, ActionKind } from "./types";

const MAX_REASON = 200;

/**
 * Cancelar la cuenta: pide el motivo. Si ya hay productos enviados a cocina, avisa que se anulan
 * todos y que hace falta un gerente (la pantalla abre el diálogo de autorización si quien opera
 * no tiene el permiso). El estado del formulario se conserva entre recargas.
 */
export default function CancelOrderPanel({
  hasSent,
  busyKind,
  onCancel,
}: {
  hasSent: boolean;
  /** Acción en curso (null si ninguna). */
  busyKind: ActionKind | null;
  onCancel: ActionHandler<[reason: string]>;
}) {
  const busy = busyKind !== null;
  const t = useTranslations("caja.account.actions");
  const tl = useTranslations("caja.account.lines");
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [needsReason, setNeedsReason] = useState(false);

  if (!open) {
    return (
      <button type="button" className={`${btn} self-start`} disabled={busy} onClick={() => setOpen(true)}>
        {t("cancelOrder")}
      </button>
    );
  }

  return (
    <form
      className={`${card} flex flex-col gap-3`}
      onSubmit={async (e) => {
        e.preventDefault();
        const r = reason.trim();
        if (!r) {
          setNeedsReason(true);
          return;
        }
        setNeedsReason(false);
        if (await onCancel(r)) {
          setOpen(false);
          setReason("");
        }
      }}
    >
      {hasSent && <p className="text-sm font-medium">{t("cancelWarnSent")}</p>}
      <label htmlFor={reasonId} className="flex flex-col gap-1 text-sm">
        {t("cancelReason")}
        <input
          id={reasonId}
          className={field}
          value={reason}
          maxLength={MAX_REASON}
          autoComplete="off"
          autoFocus
          aria-invalid={needsReason}
          onChange={(e) => {
            setReason(e.target.value);
            setNeedsReason(false);
          }}
        />
      </label>
      {needsReason && (
        <p role="alert" className={errorText}>
          {tl("needsReason")}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={btnPrimary} disabled={busy}>
          {busyKind === "cancel" ? t("cancelling") : t("cancelConfirm")}
        </button>
        <button type="button" className={btn} disabled={busy} onClick={() => setOpen(false)}>
          {t("keep")}
        </button>
      </div>
    </form>
  );
}
