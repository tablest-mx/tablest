"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { PinFailure, PinStaff } from "@/lib/auth/pin-access";
import { unlockWithPin } from "./actions";

const MAX_PIN = 6;
const MIN_PIN = 4;
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
const keyClass =
  "rounded-lg border border-line px-4 py-3 text-xl font-medium disabled:opacity-50";

/** Lista de nombres y teclado de PIN. El PIN solo viaja al servidor; aquí no se verifica nada. */
export default function PinPad({ staff }: { staff: PinStaff[] }) {
  const t = useTranslations("caja.unlock");
  const router = useRouter();
  const [selected, setSelected] = useState<PinStaff | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<PinFailure | null>(null);
  const [pending, startTransition] = useTransition();

  const pick = (member: PinStaff | null) => {
    setSelected(member);
    setPin("");
    setError(null);
  };

  const submit = () => {
    if (!selected || pin.length < MIN_PIN || pending) return;
    const candidate = pin;
    setPin("");
    startTransition(async () => {
      const result = await unlockWithPin(selected.id, candidate);
      if (result.ok) {
        router.replace("/caja");
        router.refresh();
      } else {
        setError(result.reason);
      }
    });
  };

  if (!selected) {
    return (
      <div className="flex w-full max-w-md flex-col gap-3">
        <p className="text-center text-sm text-ink-2">{t("pickName")}</p>
        <ul className="grid grid-cols-2 gap-3">
          {staff.map((member) => (
            <li key={member.id}>
              <button type="button" onClick={() => pick(member)} className={`${keyClass} w-full`}>
                {member.displayName}
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <form
      className="flex w-full max-w-xs flex-col items-center gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="text-center">{t("enterPin", { name: selected.displayName })}</p>
      <label className="flex w-full flex-col gap-1 text-sm">
        {t("pin")}
        <input
          type="password"
          inputMode="numeric"
          autoComplete="off"
          autoFocus
          value={pin}
          maxLength={MAX_PIN}
          disabled={pending}
          onChange={(e) => {
            setPin(e.target.value.replace(/[^0-9]/g, "").slice(0, MAX_PIN));
            setError(null);
          }}
          aria-describedby="pin-digits"
          className="w-full min-h-11 rounded-lg border border-line-strong bg-surface px-3 py-2 text-center text-2xl tracking-widest text-ink"
        />
      </label>
      <p id="pin-digits" className="text-xs text-ink-3">
        {t("digits", { count: pin.length })}
      </p>
      <div className="grid grid-cols-3 gap-2">
        {KEYS.map((key) => (
          <button
            key={key}
            type="button"
            disabled={pending || pin.length >= MAX_PIN}
            onClick={() => {
              setPin((p) => (p + key).slice(0, MAX_PIN));
              setError(null);
            }}
            className={keyClass}
          >
            {key}
          </button>
        ))}
        <button type="button" disabled={pending} onClick={() => setPin("")} className={`${keyClass} text-sm`}>
          {t("clear")}
        </button>
        <button
          type="button"
          disabled={pending || pin.length >= MAX_PIN}
          onClick={() => {
            setPin((p) => (p + "0").slice(0, MAX_PIN));
            setError(null);
          }}
          className={keyClass}
        >
          0
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => setPin((p) => p.slice(0, -1))}
          className={`${keyClass} text-sm`}
        >
          {t("delete")}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-center text-sm text-danger">
          {t(`errors.${error}`)}
        </p>
      )}
      <button
        type="submit"
        disabled={pending || pin.length < MIN_PIN}
        className="w-full min-h-11 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent disabled:opacity-50"
      >
        {pending ? t("submitting") : t("submit")}
      </button>
      <button type="button" disabled={pending} onClick={() => pick(null)} className="inline-flex min-h-11 items-center text-sm underline">
        {t("back")}
      </button>
    </form>
  );
}
