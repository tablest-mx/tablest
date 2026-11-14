"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { btn, btnPrimary, card, field } from "../../../_components/ui";
import type { ActionHandler, ActionKind } from "./types";

const MAX_NAME = 120;

/**
 * Nombre del cliente de la cuenta (opcional). Mientras no se toca, muestra el de la cuenta (así
 * una lectura nueva lo actualiza); una vez que se escribe, el borrador es de quien lo escribe y
 * ninguna recarga lo pisa hasta guardarlo.
 */
export default function CustomerField({
  saved,
  busyKind,
  onSave,
}: {
  /** Nombre guardado en la cuenta. */
  saved: string | null;
  busyKind: ActionKind | null;
  onSave: ActionHandler<[name: string | null]>;
}) {
  const t = useTranslations("caja.account.customer");
  const id = useId();
  const busy = busyKind !== null;
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? saved ?? "";
  const trimmed = value.trim();
  const dirty = draft !== null && trimmed !== (saved ?? "");

  const save = async (name: string | null) => {
    if (await onSave(name)) setDraft(null);
  };

  return (
    <form
      className={`${card} flex flex-col gap-2`}
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !busy) void save(trimmed === "" ? null : trimmed);
      }}
    >
      <label htmlFor={id} className="flex flex-col gap-1 text-sm font-medium">
        {t("label")}
        <input
          id={id}
          className={`${field} font-normal`}
          value={value}
          maxLength={MAX_NAME}
          autoComplete="off"
          aria-describedby={`${id}-hint`}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      <p id={`${id}-hint`} className="text-sm opacity-80">
        {t("hint")}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={btnPrimary} disabled={busy || !dirty}>
          {busyKind === "customer" ? t("saving") : t("save")}
        </button>
        {saved && draft === null && (
          <button type="button" className={btn} disabled={busy} onClick={() => void save(null)}>
            {t("clear")}
          </button>
        )}
      </div>
    </form>
  );
}
