"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { PinFailure, PinStaff } from "@/lib/auth/pin-access";
import PinDots from "@/components/ui/PinDots";
import { usePinKeys } from "@/components/ui/usePinKeys";
import { authKey, authKeyFn, authSubmit, authLink, btn, errorBox } from "@/components/ui/classes";
import { unlockWithPin } from "./actions";

const MAX_PIN = 6;
const MIN_PIN = 4;
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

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
        // Cocina va a /cocina; los demás a la caja (el proxy lo vuelve a imponer).
        router.replace(result.home);
        router.refresh();
      } else {
        setError(result.reason);
      }
    });
  };

  // Teclado físico aunque el foco haya quedado en una tecla en pantalla (el campo oculto lo maneja solo).
  usePinKeys({
    enabled: selected !== null && !pending,
    onDigit: (d) => {
      setPin((p) => (p + d).slice(0, MAX_PIN));
      setError(null);
    },
    onBack: () => setPin((p) => p.slice(0, -1)),
    onClear: () => setPin(""),
    onSubmit: submit,
  });

  if (!selected) {
    return (
      <div className="flex w-full flex-col gap-3">
        <p className="text-center text-sm text-ink-2">{t("pickName")}</p>
        <ul className="flex flex-wrap justify-center gap-2">
          {staff.map((member) => (
            <li key={member.id} className="min-w-0 max-w-full">
              <button type="button" onClick={() => pick(member)} className={`${btn} max-w-full break-words text-center`}>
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
      className="flex w-full flex-col items-center gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="text-center text-sm text-ink-2 break-words">{t("enterPin", { name: selected.displayName })}</p>
      <p className="text-center text-xs text-ink-3">{t("pinHint")}</p>
      <label className="relative flex w-full flex-col items-center gap-1 text-sm text-ink-2 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent rounded-lg">
        <span className="sr-only">{t("pin")}</span>
        <PinDots filled={pin.length} />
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
          className="pointer-events-none absolute inset-0 h-full w-full opacity-0"
        />
      </label>
      <p id="pin-digits" className="sr-only" aria-live="polite">
        {t("digits", { count: pin.length })}
      </p>
      <div className="grid w-full grid-cols-3 gap-2">
        {KEYS.map((key) => (
          <button
            key={key}
            type="button"
            disabled={pending || pin.length >= MAX_PIN}
            onClick={() => {
              setPin((p) => (p + key).slice(0, MAX_PIN));
              setError(null);
            }}
            className={authKey}
          >
            {key}
          </button>
        ))}
        <button type="button" disabled={pending} onClick={() => setPin("")} className={authKeyFn}>
          {t("clear")}
        </button>
        <button
          type="button"
          disabled={pending || pin.length >= MAX_PIN}
          onClick={() => {
            setPin((p) => (p + "0").slice(0, MAX_PIN));
            setError(null);
          }}
          className={authKey}
        >
          0
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => setPin((p) => p.slice(0, -1))}
          className={authKeyFn}
        >
          {t("delete")}
        </button>
      </div>
      {error && (
        <p role="alert" className={`${errorBox} w-full text-center`}>
          {t(`errors.${error}`)}
        </p>
      )}
      <button
        type="submit"
        disabled={pending || pin.length < MIN_PIN}
        className={authSubmit}
      >
        {pending ? t("submitting") : t("submit")}
      </button>
      <button type="button" disabled={pending} onClick={() => pick(null)} className={authLink}>
        {t("back")}
      </button>
    </form>
  );
}
