"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { btn, btnPrimary, card, errorText, fieldFixed, warnText } from "@/components/ui/classes";
import type { ProgramConfig } from "@/lib/customers/program";
import {
  programFormFrom,
  programFormToConfig,
  type ProgramFormError,
  type ProgramFormState,
} from "@/lib/customers/program-form";
import { reconcileAction, saveProgramAction } from "../actions";
import TargetPicker, { type PickerChoices } from "./TargetPicker";

/**
 * Configuración del programa de sellos (dueño o gerente): interruptor, sellos requeridos, qué suma,
 * qué se regala, tope, máximos, vigencia y las tres reglas. Todo lo decide el dueño; nada fijo en el
 * código salvo los valores por omisión de la tabla. Se valida aquí y otra vez en la base.
 */
export default function ProgramForm({
  orgId,
  initial,
  failures,
  choices,
}: {
  orgId: string;
  initial: ProgramConfig;
  failures: number;
  choices: PickerChoices;
}) {
  const t = useTranslations("clientes.program");
  const tErr = useTranslations("clientes.errors");
  const router = useRouter();
  const [v, setV] = useState<ProgramFormState>(() => programFormFrom(initial));
  // Tras guardar, la página se revalida y llegan props nuevas: se copian a los campos.
  const sig = JSON.stringify(initial);
  const [seen, setSeen] = useState(sig);
  if (seen !== sig) {
    setSeen(sig);
    setV(programFormFrom(initial));
  }
  const [errors, setErrors] = useState<ProgramFormError[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [reconciling, startReconcile] = useTransition();

  const set = <K extends keyof ProgramFormState>(k: K, value: ProgramFormState[K]) => {
    setSaved(false);
    setErrors([]);
    setError(null);
    setV((p) => ({ ...p, [k]: value }));
  };
  const has = (e: ProgramFormError) => errors.includes(e);
  const msg = (e: ProgramFormError) =>
    has(e) && (
      <p id={`lp-err-${e}`} role="alert" className={errorText}>
        {t(`errors.${e}`)}
      </p>
    );
  const described = (e: ProgramFormError) => (has(e) ? `lp-err-${e}` : undefined);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setSaved(false);
    setError(null);
    const r = programFormToConfig(v);
    if (!r.ok) {
      setErrors(r.errors);
      return;
    }
    setErrors([]);
    startTransition(async () => {
      const res = await saveProgramAction(orgId, r.config);
      if (!res.ok) {
        setError(tErr(res.error));
        return;
      }
      setSaved(true);
      router.refresh();
    });
  };

  const reconcile = () => {
    setNotice(null);
    setError(null);
    startReconcile(async () => {
      const res = await reconcileAction(orgId);
      if (!res.ok) {
        setError(tErr(res.error));
        return;
      }
      setNotice(t("reconciled", { earned: res.data.earned, reversed: res.data.reversed }));
      router.refresh();
    });
  };

  const number = (
    key: "stampsRequired" | "maxRewardsPerOrder" | "maxStampsPerOrder" | "stampsExpireDays" | "rewardCap",
    label: string,
    err: ProgramFormError,
    inputMode: "numeric" | "decimal" = "numeric",
  ) => (
    <label htmlFor={`lp-${key}`} className="flex flex-col gap-1 text-sm font-medium">
      {label}
      <input
        id={`lp-${key}`}
        className={`${fieldFixed} tnum w-40 font-normal`}
        inputMode={inputMode}
        autoComplete="off"
        value={v[key]}
        aria-invalid={has(err)}
        aria-describedby={described(err)}
        onChange={(e) => set(key, e.target.value)}
      />
    </label>
  );

  const rule = (key: "promoItemsEarn" | "rewardItemsEarn" | "sameSaleRedeem", disabled = false) => (
    <label htmlFor={`lp-${key}`} className={`flex min-h-11 items-center gap-3 text-sm ${disabled ? "text-ink-3" : ""}`}>
      <input
        id={`lp-${key}`}
        type="checkbox"
        className="h-5 w-5 shrink-0"
        checked={v[key]}
        disabled={disabled}
        aria-describedby={disabled ? `lp-${key}-soon` : undefined}
        onChange={(e) => set(key, e.target.checked)}
      />
      {t(key)}
    </label>
  );

  return (
    <form onSubmit={submit} noValidate className="flex min-w-0 flex-col gap-5">
      {failures > 0 && (
        <div role="status" className={`${card} flex flex-col items-start gap-3`}>
          <p className={warnText}>{t("failures", { count: failures })}</p>
          <button type="button" className={btn} disabled={reconciling} onClick={reconcile}>
            {reconciling ? t("reconciling") : t("reconcile")}
          </button>
        </div>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}

      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-3">
          <button
            id="lp-active"
            type="button"
            role="switch"
            aria-checked={v.active}
            aria-labelledby="lp-active-label"
            onClick={() => set("active", !v.active)}
            className={`relative inline-flex h-11 w-20 shrink-0 items-center rounded-full border border-line-strong px-1 ${
              v.active ? "bg-accent" : "bg-surface-2"
            }`}
          >
            <span
              aria-hidden="true"
              className={`inline-block h-8 w-8 rounded-full border border-line bg-surface ${v.active ? "translate-x-9" : "translate-x-0"}`}
            />
          </button>
          <span id="lp-active-label" className="text-base font-semibold">
            {t("active")}
          </span>
        </div>
        <p className="text-sm text-ink-2">{t("activeHint")}</p>
      </div>

      <section aria-labelledby="lp-basics" className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4">
        <h2 id="lp-basics" className="text-xl font-semibold">
          {t("basics")}
        </h2>
        <div className="flex flex-wrap gap-4">
          {number("stampsRequired", t("stampsRequired"), "stampsRequired")}
          {number("maxRewardsPerOrder", t("maxRewards"), "maxRewards")}
          {number("maxStampsPerOrder", t("maxStamps"), "maxStamps")}
        </div>
        {msg("stampsRequired")}
        {msg("maxRewards")}
        {msg("maxStamps")}
        {number("rewardCap", t("rewardCap"), "rewardCap", "decimal")}
        <p className="text-xs text-ink-3">{t("rewardCapHint")}</p>
        {msg("rewardCap")}
        {number("stampsExpireDays", t("expireDays"), "expireDays")}
        <p className="text-xs text-ink-3">{t("expireHint")}</p>
        {msg("expireDays")}
      </section>

      <TargetPicker
        title={t("earnTitle")}
        hint={t("earnHint")}
        value={v.earn}
        onChange={(next) => set("earn", next)}
        choices={choices}
        invalid={has("earnRequired") ? t("errors.earnRequired") : null}
      />
      <TargetPicker
        title={t("rewardTitle")}
        hint={t("rewardHint")}
        value={v.reward}
        onChange={(next) => set("reward", next)}
        choices={choices}
      />
      {msg("tooMany")}

      <fieldset className="flex min-w-0 flex-col gap-1 rounded-xl border border-line p-4">
        <legend className="px-1 text-xl font-semibold">{t("rulesTitle")}</legend>
        {rule("promoItemsEarn")}
        {rule("rewardItemsEarn")}
        {/* La base no lo honra (saldos negativos fuera de reversas): queda visible pero apagado. */}
        {rule("sameSaleRedeem", true)}
        <p id="lp-sameSaleRedeem-soon" className="text-xs text-ink-3">
          {t("sameSaleSoon")}
        </p>
      </fieldset>

      <p className={`${card} text-sm text-ink-2`}>{t("redeemHelp")}</p>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={btnPrimary}>
          {pending ? t("saving") : t("save")}
        </button>
        {saved && (
          <span role="status" className="text-sm">
            {t("saved")}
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
