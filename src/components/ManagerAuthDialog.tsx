"use client";

import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { useEffect, useRef, useState, useTransition } from "react";
import { authDialogOutcome } from "@/lib/auth/auth-dialog-result";
import type { AuthorizationGrant, AuthorizeFailure, Authorizer } from "@/lib/auth/authorize";
import { formatCents, hasCents } from "@/lib/catalog/money";
import { authorizeAction, listAuthorizersAction } from "./manager-auth-actions";
import { useDialogFocus } from "./useDialogFocus";

// El PIN de autorización tiene exactamente 6 dígitos.
const MAX_PIN = 6;
const MIN_PIN = 6;
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
// Base sin tamaño de letra: cada tecla elige el suyo (en Tailwind 4 gana el que va después en el
// CSS generado, no en `className`, así que no se pueden apilar dos `text-*`).
const keyBase =
  "rounded-lg border border-line px-4 py-3 font-medium disabled:opacity-50 aria-disabled:opacity-50";
const keyClass = `${keyBase} text-xl`;
const keyTextClass = `${keyBase} text-sm`;

export interface ManagerAuthorization {
  /** Membresía del gerente o dueño que autorizó (solo informativo en el navegador). */
  authorizedBy: string;
  /**
   * Comprobante de un solo uso. La acción sensible lo manda al servidor, que lo canjea
   * con `redeemManagerAuthorization` y de ahí saca a quién guardar como autorizador.
   */
  authorizationId: string;
}

interface Props {
  /** Permiso que hace falta, p. ej. `sale.cancel`. */
  permissionKey: string;
  /** Objetivo al que se ata el comprobante (id de la línea o de la cuenta); opcional. */
  subjectId?: string;
  /**
   * Versión de la cuenta que se está mostrando en `details` (solo con `subjectId`). El
   * comprobante queda atado a ella en la base: si la cuenta cambia después, ya no sirve.
   */
  subjectVersion?: number;
  /**
   * Motivo que escribió quien pide, tal como se le muestra al gerente (solo con `subjectId`).
   * La base lo guarda en el comprobante y la operación debe mandar exactamente el mismo.
   */
  subjectReason?: string;
  /**
   * Importe en centavos que se autoriza (descuento, promoción quitada, reembolso; solo con
   * `subjectId`). Se muestra aquí mismo y la base lo compara con el que la operación calcula.
   */
  subjectAmountCents?: number | null;
  /**
   * El número atado no es dinero (p. ej. el minuto de una checada): se manda a la base pero no
   * se muestra como importe. Lo que ve quien autoriza va en `details`.
   */
  hideAmount?: boolean;
  /**
   * Qué se va a autorizar (producto, importe, mesa…). Se muestra al gerente ANTES de que
   * teclee su PIN: el comprobante se ata al objetivo desde el cliente y quien lo firma debe
   * ver a qué lo está atando.
   */
  details?: ReactNode;
  onAuthorized: (authorization: ManagerAuthorization) => void;
  onCancel: () => void;
}

/**
 * Diálogo "autoriza un gerente": se elige al gerente o dueño y él teclea su PIN.
 *
 * Se monta cuando hace falta (`{pidiendo && <ManagerAuthDialog … />}`) y se desmonta
 * al terminar. No verifica nada aquí: el PIN solo viaja al servidor, que decide con
 * la sesión actual. No abre la sesión del gerente ni cambia la de quien atiende.
 */
export default function ManagerAuthDialog({
  permissionKey,
  subjectId,
  subjectVersion,
  subjectReason,
  subjectAmountCents,
  hideAmount = false,
  details,
  onAuthorized,
  onCancel,
}: Props) {
  const t = useTranslations("managerAuth");
  const tPerm = useTranslations("settings.permissions");
  const locale = useLocale() === "en" ? "en" : "es";
  const [authorizers, setAuthorizers] = useState<Authorizer[] | null>(null);
  const [selected, setSelected] = useState<Authorizer | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<AuthorizeFailure | null>(null);
  const [pending, startTransition] = useTransition();
  const dialogRef = useDialogFocus<HTMLDivElement>();
  const pinRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // Hay una verificación en curso (síncrono: `pending` tarda un render en encenderse).
  const inFlightRef = useRef(false);
  // El diálogo se cerró o se desmontó: lo que conteste el servidor después se descarta.
  const cancelledRef = useRef(false);
  // "Atrás" desmonta el formulario que tenía el foco: llevarlo a la lista de gerentes.
  const focusListRef = useRef(false);

  useEffect(() => {
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    listAuthorizersAction(permissionKey)
      .then((list) => {
        if (alive) setAuthorizers(list);
      })
      .catch(() => {
        if (alive) setAuthorizers([]);
      });
    return () => {
      alive = false;
    };
  }, [permissionKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Igual que el botón Cancelar: mientras se verifica el PIN no se cierra.
      if (e.key === "Escape" && !pending && !inFlightRef.current) {
        cancelledRef.current = true;
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, pending]);

  // Falló el PIN: el campo estuvo desactivado mientras se verificaba (el foco cayó a la página);
  // se devuelve al campo para volver a teclear.
  useEffect(() => {
    if (!pending && error) pinRef.current?.focus();
  }, [pending, error]);

  useEffect(() => {
    if (selected === null && focusListRef.current) {
      focusListRef.current = false;
      listRef.current?.querySelector("button")?.focus();
    }
  }, [selected]);

  const pick = (member: Authorizer | null) => {
    setSelected(member);
    setPin("");
    setError(null);
  };

  const submit = () => {
    if (!selected || pin.length < MIN_PIN || pending || inFlightRef.current) return;
    const candidate = pin;
    setPin("");
    inFlightRef.current = true;
    startTransition(async () => {
      let result: AuthorizationGrant | null;
      try {
        result = await authorizeAction(
          selected.id,
          candidate,
          permissionKey,
          subjectId,
          subjectVersion,
          subjectReason,
          subjectAmountCents,
        );
      } catch {
        result = null;
      } finally {
        inFlightRef.current = false;
      }
      // Cerrado o desmontado mientras se verificaba: no se autoriza nada (ver `authDialogOutcome`).
      const outcome = authDialogOutcome(cancelledRef.current, result);
      if (outcome.kind === "authorized") onAuthorized(outcome.authorization);
      else if (outcome.kind === "error") setError(outcome.reason);
    });
  };

  const full = pin.length >= MAX_PIN;

  const permissionName = tPerm.has(`names.${permissionKey}`)
    ? tPerm(`names.${permissionKey}`)
    : permissionKey;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="manager-auth-title"
        className="flex max-h-[95dvh] w-full max-w-md flex-col items-center gap-4 overflow-y-auto rounded-xl bg-surface p-6 text-ink outline-none"
      >
        <h2 id="manager-auth-title" className="text-xl font-semibold">
          {t("title")}
        </h2>
        <p className="text-center text-sm text-ink-2">{t("description", { permission: permissionName })}</p>
        {details && (
          <div className="w-full rounded-xl border border-line bg-surface-2 p-3 text-sm">{details}</div>
        )}
        {subjectReason && (
          <p className="w-full break-words rounded-xl border border-line bg-surface-2 p-3 text-center text-sm">
            {t("reason", { reason: subjectReason })}
          </p>
        )}
        {!hideAmount && hasCents(subjectAmountCents) && (
          <p className="w-full break-words rounded-xl border border-line bg-surface-2 p-3 text-center text-lg font-semibold">
            {t("amount", { amount: formatCents(subjectAmountCents, locale) })}
          </p>
        )}

        {authorizers === null ? (
          <p role="status">{t("loading")}</p>
        ) : authorizers.length === 0 ? (
          <p role="alert" className="text-center text-sm">
            {t("noAuthorizers")}
          </p>
        ) : !selected ? (
          <div className="flex w-full flex-col gap-3">
            <p className="text-center text-sm">{t("pick")}</p>
            <ul ref={listRef} className="grid grid-cols-2 gap-3">
              {authorizers.map((member) => (
                <li key={member.id}>
                  <button type="button" onClick={() => pick(member)} className={`${keyClass} w-full`}>
                    {member.displayName}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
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
                ref={pinRef}
                value={pin}
                maxLength={MAX_PIN}
                disabled={pending}
                onChange={(e) => {
                  setPin(e.target.value.replace(/[^0-9]/g, "").slice(0, MAX_PIN));
                  setError(null);
                }}
                aria-describedby="manager-auth-digits"
                className="w-full min-h-11 rounded-lg border border-line-strong bg-surface px-3 py-2 text-center text-2xl tracking-widest text-ink"
              />
            </label>
            <p id="manager-auth-digits" className="text-xs text-ink-3">
              {t("digits", { count: pin.length })}
            </p>
            <div className="grid grid-cols-3 gap-2">
              {/* Con el PIN completo las cifras quedan `aria-disabled` (no `disabled`): la que se
                  acaba de pulsar conserva el foco en vez de soltarlo a la página. */}
              {KEYS.map((key) => (
                <button
                  key={key}
                  type="button"
                  disabled={pending}
                  aria-disabled={full || undefined}
                  onClick={() => {
                    if (full) return;
                    setPin((p) => (p + key).slice(0, MAX_PIN));
                    setError(null);
                  }}
                  className={keyClass}
                >
                  {key}
                </button>
              ))}
              <button
                type="button"
                disabled={pending}
                onClick={() => setPin("")}
                className={keyTextClass}
              >
                {t("clear")}
              </button>
              <button
                type="button"
                disabled={pending}
                aria-disabled={full || undefined}
                onClick={() => {
                  if (full) return;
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
                className={keyTextClass}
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
              className="min-h-11 w-full rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent disabled:opacity-50"
            >
              {pending ? t("submitting") : t("submit")}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                focusListRef.current = true;
                pick(null);
              }}
              className="min-h-11 px-3 text-sm underline"
            >
              {t("back")}
            </button>
          </form>
        )}

        <button type="button" disabled={pending} onClick={onCancel} className="min-h-11 px-3 text-sm underline">
          {t("cancel")}
        </button>
      </div>
    </div>
  );
}
