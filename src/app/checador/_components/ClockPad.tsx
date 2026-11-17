"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { createBusyGuard } from "@/lib/orders/account-state";
import { newRequestId } from "@/lib/orders/payments";
import {
  afterAttempt,
  backspace,
  canSubmit,
  CONFIRM_MS,
  confirmationKey,
  expireRetry,
  formatClockTime,
  isSameAttempt,
  newPad,
  photoStatusFor,
  pressDigit,
  punchOutcome,
  requestIdFor,
  MAX_PIN,
  RETRY_MS,
} from "@/lib/clock/pad-state";
import type { PunchDone, PunchFailure, PunchResult } from "@/lib/clock/punch";
import { punchAction } from "../actions";
import CameraCapture, { type CameraHandle } from "./CameraCapture";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
const keyClass =
  "min-h-16 rounded-lg border border-foreground/30 px-4 py-3 text-2xl font-medium disabled:opacity-50";

type Failure = { error: PunchFailure; kind?: "in" | "out"; at?: string; retryAt?: string };
type Attempt = { photo: Blob | null; declined: boolean };

/**
 * Teclado del checador en la tableta compartida. El PIN solo vive en el estado de este
 * componente (nunca se guarda ni se registra) y se vacía tras cada intento. Tras confirmar,
 * la pantalla vuelve sola al teclado para que la siguiente persona no vea el nombre anterior.
 */
export default function ClockPad({ timezone }: { timezone: string }) {
  const t = useTranslations("checador");
  const locale = useLocale() === "en" ? "en" : "es";
  const [pad, setPad] = useState(() => newPad(newRequestId()));
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<PunchDone | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const guard = useRef(createBusyGuard());
  const camera = useRef<CameraHandle | null>(null);
  // La foto y el aviso de cámara del intento en curso: un reintento del mismo intento debe
  // mandar exactamente lo mismo (la base responde `conflict` si cambia la foto).
  const attempt = useRef<Attempt | null>(null);

  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(null), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [done]);

  // Tras un fallo pasajero se guarda el intento (PIN enviado y foto) para reintentarlo igual;
  // pasada la ventana `RETRY_MS` se descarta, para no devolver horas después una checada vieja
  // ni dejar el PIN en memoria. `requestIdFor` también lo comprueba al enviar.
  useEffect(() => {
    if (pending || pad.sentAt === null) return;
    const wait = Math.max(0, pad.sentAt + RETRY_MS - Date.now()) + 1000;
    const timer = setTimeout(() => {
      attempt.current = null;
      setPad((p) => expireRetry(p, Date.now(), newRequestId));
    }, wait);
    return () => clearTimeout(timer);
  }, [pending, pad.sentAt]);

  const press = (d: string) => {
    setFailure(null);
    setPad((p) => pressDigit(p, d));
  };

  async function submit() {
    if (pending || !canSubmit(pad) || !guard.current.tryAcquire()) return;
    setPending(true);
    setFailure(null);
    try {
      const now = Date.now();
      const sameAttempt = isSameAttempt(pad, now) && attempt.current !== null;
      const sent = sameAttempt ? pad : requestIdFor({ ...pad, sentDigits: null }, newRequestId, now);
      if (!sameAttempt) {
        const state = camera.current?.state() ?? "off";
        const photo = state === "ready" ? await camera.current!.capture() : null;
        const status = photoStatusFor(state, photo !== null);
        attempt.current = { photo, declined: status === "declined" };
      }
      const chosen = attempt.current as Attempt;

      const form = new FormData();
      form.set("pin", sent.digits);
      form.set("requestId", sent.requestId);
      form.set("declined", chosen.declined ? "1" : "0");
      if (chosen.photo) form.set("photo", chosen.photo, "checada.jpg");
      // El PIN ya salió en el formulario: el teclado se vacía de inmediato.
      setPad({ ...sent, digits: "" });

      let res: PunchResult;
      try {
        res = await punchAction(form);
      } catch {
        res = { ok: false, error: "failed" };
      }
      const outcome = punchOutcome(res);
      setPad(afterAttempt(sent, outcome, newRequestId));
      if (outcome !== "retry_same") attempt.current = null;
      if (res.ok) setDone(res.data);
      else setFailure({ error: res.error, kind: res.last?.kind, at: res.last?.at, retryAt: res.retryAt });
    } finally {
      setPending(false);
      guard.current.release();
    }
  }

  if (done) {
    const key = confirmationKey(done);
    return (
      <div
        role="status"
        className="flex w-full max-w-md flex-col items-center gap-4 text-center"
      >
        <p className="text-3xl font-semibold leading-snug break-words">
          {t(`confirm.${key}`, {
            name: done.name,
            time: formatClockTime(done.occurredAt, locale, done.timezone),
            minutes: done.lateMin ?? 0,
          })}
        </p>
        {done.photoStatus === "failed" && <p className="text-sm opacity-80">{t("confirm.photoFailed")}</p>}
        <button
          type="button"
          onClick={() => setDone(null)}
          className="min-h-12 w-full rounded-lg border border-foreground/30 px-4 py-3"
        >
          {t("confirm.done")}
        </button>
      </div>
    );
  }

  const failureText = failure ? failureMessage(failure) : null;

  function failureMessage(f: Failure): string {
    if (f.error === "locked" && f.retryAt) {
      return t("errors.locked", { time: formatClockTime(f.retryAt, locale, timezone) });
    }
    if (f.error === "too_soon") {
      if (f.kind && f.at) {
        return t("errors.too_soon", {
          kind: t(`kind.${f.kind}`),
          time: formatClockTime(f.at, locale, timezone),
        });
      }
      return t("errors.failed");
    }
    if (f.error === "locked") return t("errors.failed");
    return t(`errors.${f.error}`);
  }

  return (
    <form
      className="flex w-full max-w-xs flex-col items-center gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="text-center">{t("enterPin")}</p>
      <div
        aria-label={t("pin")}
        className="flex min-h-12 w-full items-center justify-center gap-3 rounded-lg border border-foreground/30 px-3 py-2 text-3xl"
      >
        {pad.digits.length === 0 ? (
          <span aria-hidden className="opacity-30">
            {"•".repeat(4)}
          </span>
        ) : (
          [...pad.digits].map((_, i) => (
            <span key={i} aria-hidden>
              {"●"}
            </span>
          ))
        )}
      </div>
      <p className="sr-only" aria-live="polite">
        {t("digits", { count: pad.digits.length })}
      </p>
      <div className="grid w-full grid-cols-3 gap-2">
        {KEYS.map((key) => (
          <button
            key={key}
            type="button"
            disabled={pending || pad.digits.length >= MAX_PIN}
            onClick={() => press(key)}
            className={keyClass}
          >
            {key}
          </button>
        ))}
        <button
          type="button"
          disabled={pending || pad.digits.length === 0}
          onClick={() => {
            setFailure(null);
            setPad((p) => backspace(p));
          }}
          className={`${keyClass} text-base`}
        >
          {t("delete")}
        </button>
        <button
          type="button"
          disabled={pending || pad.digits.length >= MAX_PIN}
          onClick={() => press("0")}
          className={keyClass}
        >
          0
        </button>
        <span aria-hidden />
      </div>
      {failureText && (
        <p role="alert" className="text-center text-sm text-red-700 dark:text-red-400">
          {failureText}
        </p>
      )}
      <button
        type="submit"
        disabled={pending || !canSubmit(pad)}
        className="min-h-16 w-full rounded-lg bg-foreground px-4 py-3 text-xl font-medium text-background disabled:opacity-50"
      >
        {pending ? t("submitting") : t("submit")}
      </button>
      <CameraCapture handleRef={camera} />
    </form>
  );
}
