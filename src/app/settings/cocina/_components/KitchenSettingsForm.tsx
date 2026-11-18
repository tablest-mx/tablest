"use client";

import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { btnPrimary, errorText } from "@/components/ui/classes";
import { KITCHEN_MODES, type KitchenMode } from "@/lib/kitchen/config";
import { saveKitchenModeAction } from "../actions";

const optionBase =
  "flex min-h-11 min-w-0 cursor-pointer items-start gap-3 rounded-lg border p-3 text-left text-ink focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent";
const optionOn = `${optionBase} border-accent bg-surface shadow-[inset_0_0_0_1px_var(--accent)]`;
const optionOff = `${optionBase} border-line bg-surface-2`;

type SaveError = "invalid" | "forbidden" | "unauthenticated" | "failed";

/**
 * Selector de modalidad de cocina (Impresora / Tablet) con la explicación de cada una. Que el botón
 * de guardar se apague es comodidad: el servidor y la base validan todo otra vez.
 */
export default function KitchenSettingsForm({ orgId, initial }: { orgId: string; initial: KitchenMode }) {
  const t = useTranslations("settings.cocina");
  const uid = useId();
  const [saved, setSaved] = useState(initial);
  const [mode, setMode] = useState(initial);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const [pending, startTransition] = useTransition();

  const dirty = mode !== saved;
  const canSave = dirty && !pending;

  const save = () => {
    if (!canSave) return;
    startTransition(async () => {
      // Si la acción rechaza (red caída), se avisa aquí en vez de perder la pantalla.
      let r: Awaited<ReturnType<typeof saveKitchenModeAction>>;
      try {
        r = await saveKitchenModeAction(orgId, mode);
      } catch {
        r = { ok: false, error: "failed" };
      }
      if (!r.ok) {
        const e = r.error;
        setError(e === "invalid" || e === "forbidden" || e === "unauthenticated" ? e : "failed");
        setJustSaved(false);
        return;
      }
      setSaved(r.data);
      setMode(r.data);
      setJustSaved(true);
      setError(null);
    });
  };

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <fieldset className="flex min-w-0 flex-col gap-3">
        <legend className="text-sm font-semibold">{t("modeLabel")}</legend>
        <div role="radiogroup" aria-label={t("modeLabel")} className="flex min-w-0 flex-col gap-3">
          {KITCHEN_MODES.map((m) => (
            <label
              key={m}
              className={m === mode ? optionOn : optionOff}
            >
              <input
                type="radio"
                name={`${uid}-mode`}
                value={m}
                checked={m === mode}
                onChange={() => {
                  setMode(m);
                  setJustSaved(false);
                  setError(null);
                }}
                className="mt-0.5 size-5 shrink-0 accent-accent"
              />
              <span className="flex min-w-0 flex-col gap-1">
                <span className="break-words text-base font-semibold">{t(`modes.${m}.title`)}</span>
                <span className="break-words text-sm font-normal text-ink-2">{t(`modes.${m}.hint`)}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {/* Qué pasa al cambiar: se muestra solo mientras la elegida difiere de la guardada. */}
      <div aria-live="polite" className="min-w-0">
        {dirty && (
          <p className="rounded-lg border border-warn bg-due-bg px-3 py-2 text-sm font-medium break-words text-warn-ink">
            {t(`changeNotice.${mode}`)}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={btnPrimary} disabled={!canSave} onClick={save}>
          {pending ? t("saving") : t("save")}
        </button>
        {justSaved && !dirty && (
          <p role="status" className="text-sm font-medium text-ink">
            {t("saved")}
          </p>
        )}
        {error && (
          <p role="alert" className={`${errorText} min-w-0 break-words`}>
            {t(`errors.${error}`)}
          </p>
        )}
      </div>

      <p className="text-sm text-ink-2">{t("guide")}</p>
    </div>
  );
}
