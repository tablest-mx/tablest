"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { parsePesosToCents } from "@/lib/catalog/money";
import { btn, field } from "./ui";

type Value = { name: string; sectionId: string | null; priceCents: number };

/**
 * Formulario de opción. El precio solo se pide cuando la opción no está en una sección; en una sección
 * lo define cada producto. Al editar se puede mover a otra sección del mismo grupo (o a ninguna).
 */
export default function ModifierForm({
  initial,
  sections,
  fixedSectionId,
  idPrefix,
  submitLabel,
  pendingLabel,
  pending,
  onSubmit,
  onCancel,
}: {
  initial: { name: string; sectionId: string | null; priceCents: number | null };
  sections: { id: string; name: string }[];
  /** Alta dentro de una sección o sin sección: no se ofrece cambiarla. */
  fixedSectionId?: string | null;
  idPrefix: string;
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  onSubmit: (v: Value) => void;
  onCancel?: () => void;
}) {
  const t = useTranslations("catalog.options");
  const canMove = fixedSectionId === undefined;
  const [name, setName] = useState(initial.name);
  const [sectionId, setSectionId] = useState<string | null>(initial.sectionId);
  const [price, setPrice] = useState(initial.priceCents === null ? "" : (initial.priceCents / 100).toFixed(2));
  const [priceError, setPriceError] = useState(false);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    let cents = 0;
    if (sectionId === null) {
      const parsed = parsePesosToCents(price);
      if (parsed === null) {
        setPriceError(true);
        return;
      }
      cents = parsed;
    }
    setPriceError(false);
    onSubmit({ name, sectionId, priceCents: cents });
  };

  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <label htmlFor={`${idPrefix}-name`} className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
        {t("optionName")}
        <input id={`${idPrefix}-name`} className={field} value={name} maxLength={120} required onChange={(e) => setName(e.target.value)} />
      </label>
      {canMove && sections.length > 0 && (
        <label htmlFor={`${idPrefix}-section`} className="flex flex-col gap-1 text-sm">
          {t("section")}
          <select id={`${idPrefix}-section`} className={field} value={sectionId ?? ""} onChange={(e) => setSectionId(e.target.value || null)}>
            <option value="">{t("withoutSection")}</option>
            {sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {sectionId === null ? (
        <label htmlFor={`${idPrefix}-price`} className="flex w-28 flex-col gap-1 text-sm">
          {t("price")}
          <input
            id={`${idPrefix}-price`}
            className={field}
            inputMode="decimal"
            value={price}
            required
            aria-invalid={priceError}
            aria-describedby={priceError ? `${idPrefix}-price-error` : undefined}
            onChange={(e) => setPrice(e.target.value)}
          />
        </label>
      ) : (
        <p className="basis-full text-xs opacity-70">{t("priceNote")}</p>
      )}
      <button type="submit" disabled={pending} className={btn}>
        {pending ? pendingLabel : submitLabel}
      </button>
      {onCancel && (
        <button type="button" className={btn} onClick={onCancel}>
          {t("cancel")}
        </button>
      )}
      {priceError && (
        <p id={`${idPrefix}-price-error`} role="alert" className="basis-full text-sm font-medium text-red-700 dark:text-red-400">
          {t("invalidPrice")}
        </p>
      )}
    </form>
  );
}
