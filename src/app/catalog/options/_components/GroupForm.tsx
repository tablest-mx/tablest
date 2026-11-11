"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { btn, field } from "./ui";

/** Formulario de grupo (nuevo o editado): nombre, mínimo y máximo de elecciones. */
export default function GroupForm({
  initial,
  idPrefix,
  submitLabel,
  pendingLabel,
  pending,
  onSubmit,
  onCancel,
}: {
  initial: { name: string; min: string; max: string };
  idPrefix: string;
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  onSubmit: (v: { name: string; minSelect: number; maxSelect: number }) => void;
  onCancel?: () => void;
}) {
  const t = useTranslations("catalog.options");
  const [name, setName] = useState(initial.name);
  const [min, setMin] = useState(initial.min);
  const [max, setMax] = useState(initial.max);
  const [bad, setBad] = useState(false);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const ok = /^\d{1,3}$/.test(min.trim()) && /^\d{1,3}$/.test(max.trim());
    const lo = Number(min);
    const hi = Number(max);
    if (!ok || hi < 1 || hi < lo) {
      setBad(true);
      return;
    }
    setBad(false);
    onSubmit({ name, minSelect: lo, maxSelect: hi });
  };

  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <label htmlFor={`${idPrefix}-name`} className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
        {t("groupName")}
        <input id={`${idPrefix}-name`} className={field} value={name} maxLength={120} required onChange={(e) => setName(e.target.value)} />
      </label>
      <label htmlFor={`${idPrefix}-min`} className="flex w-24 flex-col gap-1 text-sm">
        {t("minSelect")}
        <input id={`${idPrefix}-min`} className={field} inputMode="numeric" value={min} aria-invalid={bad} aria-describedby={bad ? `${idPrefix}-err` : undefined} onChange={(e) => setMin(e.target.value)} />
      </label>
      <label htmlFor={`${idPrefix}-max`} className="flex w-24 flex-col gap-1 text-sm">
        {t("maxSelect")}
        <input id={`${idPrefix}-max`} className={field} inputMode="numeric" value={max} aria-invalid={bad} aria-describedby={bad ? `${idPrefix}-err` : undefined} onChange={(e) => setMax(e.target.value)} />
      </label>
      <button type="submit" disabled={pending} className={btn}>
        {pending ? pendingLabel : submitLabel}
      </button>
      {onCancel && (
        <button type="button" className={btn} onClick={onCancel}>
          {t("cancel")}
        </button>
      )}
      {bad && (
        <p id={`${idPrefix}-err`} role="alert" className="basis-full text-sm font-medium text-red-700 dark:text-red-400">
          {t("invalidNumbers")}
        </p>
      )}
    </form>
  );
}
