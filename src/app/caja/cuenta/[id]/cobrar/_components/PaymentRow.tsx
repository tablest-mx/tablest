"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";
import { formatCents, parsePesosToCents } from "@/lib/catalog/money";
import { tipFromPercent, type DraftErrorCode, type PaymentInput, type PaymentMethod } from "@/lib/orders/payments";
import { card, errorText, field } from "../../../../_components/ui";

const METHODS: PaymentMethod[] = ["cash", "card", "transfer"];
const TIP_PERCENTS = [10, 15, 20];
const chip = "inline-flex min-h-11 items-center justify-center rounded-md border px-3 py-2 text-base";
const chipOn = "border-foreground bg-foreground text-background";
const chipOff = "border-foreground/40";

const toText = (cents: number) => (cents === 0 ? "" : (cents / 100).toFixed(2));
/** Vacío es 0; texto que no es un importe es null (no se envía al borrador). */
const parseText = (text: string) => (text.trim() === "" ? 0 : parsePesosToCents(text));

/**
 * Campo de importe en pesos. Guarda lo que el cajero teclea mientras sea un importe válido y se
 * vuelve a poner con el valor del borrador cuando este cambia por otro lado (un cambio de modo,
 * "Exacto", un porcentaje de propina; `sync` cambia con cada uno de esos toques, aunque el valor
 * sea el mismo). Un texto que no es un importe NO entra al borrador: se avisa al padre
 * (`onValidity`) para bloquear Confirmar y se muestra el motivo.
 */
function MoneyInput({
  label,
  value,
  onChange,
  disabled,
  sync = 0,
  fieldKey,
  onValidity,
  invalidText,
}: {
  label: string;
  value: number;
  onChange: (cents: number) => void;
  disabled?: boolean;
  sync?: number;
  fieldKey: string;
  onValidity: (key: string, bad: boolean) => void;
  invalidText: string;
}) {
  const id = useId();
  const errId = useId();
  const [text, setText] = useState(toText(value));
  const [seen, setSeen] = useState(value);
  const [seenSync, setSeenSync] = useState(sync);
  if (value !== seen || sync !== seenSync) {
    setSeen(value);
    setSeenSync(sync);
    if (parseText(text) !== value) setText(toText(value));
  }
  const bad = parseText(text) === null;
  useEffect(() => {
    onValidity(fieldKey, bad);
    return () => onValidity(fieldKey, false);
  }, [bad, fieldKey, onValidity]);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        placeholder="0.00"
        disabled={disabled}
        value={text}
        aria-invalid={bad}
        aria-describedby={bad ? errId : undefined}
        className={`${field} ${bad ? "border-red-700 dark:border-red-400" : ""}`}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          const cents = parseText(next);
          if (cents !== null) {
            setSeen(cents);
            onChange(cents);
          }
        }}
      />
      {bad && (
        <p id={errId} className={errorText}>
          {invalidText}
        </p>
      )}
    </div>
  );
}

export default function PaymentRow({
  index,
  payment,
  amountEditable,
  canRemove,
  problems,
  tipWarned,
  disabled,
  onChange,
  onRemove,
  onValidity,
}: {
  index: number;
  payment: PaymentInput;
  amountEditable: boolean;
  canRemove: boolean;
  problems: DraftErrorCode[];
  tipWarned: boolean;
  disabled: boolean;
  onChange: (patch: Partial<PaymentInput>) => void;
  onRemove: () => void;
  /** Un campo de esta fila tiene (o deja de tener) texto que no es un importe. */
  onValidity: (key: string, bad: boolean) => void;
}) {
  const t = useTranslations("caja.checkout");
  const locale = useLocale() === "en" ? "en" : "es";
  const refId = useId();
  const n = index + 1;
  const isCash = payment.method === "cash";
  const change =
    isCash && payment.receivedCents !== null
      ? payment.receivedCents - payment.amountCents - payment.tipCents
      : null;
  const exact = payment.amountCents + payment.tipCents;
  // Toques que fijan un valor (porcentaje, "Exacto"): rehacen el texto aunque el valor no cambie.
  const [tipSync, setTipSync] = useState(0);
  const [receivedSync, setReceivedSync] = useState(0);
  const invalidText = t("problems.text");

  return (
    <li className={`${card} flex min-w-0 flex-col gap-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 break-words text-lg font-semibold">
          {t("paymentTitle", { n })}
          {!amountEditable && <span className="ml-2 font-normal">· {formatCents(payment.amountCents, locale)}</span>}
        </h3>
        {canRemove && (
          <button
            type="button"
            disabled={disabled}
            aria-label={t("removePayment", { n })}
            className={`${chip} ${chipOff} min-w-11 disabled:opacity-50`}
            onClick={onRemove}
          >
            ✕
          </button>
        )}
      </div>

      <div role="group" aria-label={t("methodLabel")} className="flex flex-wrap gap-2">
        {METHODS.map((m) => (
          <button
            key={m}
            type="button"
            disabled={disabled}
            aria-pressed={payment.method === m}
            className={`${chip} flex-1 break-words disabled:opacity-50 ${payment.method === m ? chipOn : chipOff}`}
            onClick={() => payment.method !== m && onChange({ method: m })}
          >
            {t(`methods.${m}`)}
          </button>
        ))}
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        {amountEditable && (
          <MoneyInput
            label={t("amount")}
            value={payment.amountCents}
            disabled={disabled}
            onChange={(cents) => onChange({ amountCents: cents })}
            fieldKey={`${index}:amount`}
            onValidity={onValidity}
            invalidText={invalidText}
          />
        )}
        <MoneyInput
          label={t("tip")}
          value={payment.tipCents}
          disabled={disabled}
          onChange={(cents) => onChange({ tipCents: cents })}
          sync={tipSync}
          fieldKey={`${index}:tip`}
          onValidity={onValidity}
          invalidText={invalidText}
        />
      </div>

      <div role="group" aria-label={t("tip")} className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled}
          aria-pressed={payment.tipCents === 0}
          className={`${chip} disabled:opacity-50 ${payment.tipCents === 0 ? chipOn : chipOff}`}
          onClick={() => {
            setTipSync((n) => n + 1);
            onChange({ tipCents: 0 });
          }}
        >
          {t("tipNone")}
        </button>
        {TIP_PERCENTS.map((pct) => {
          const cents = tipFromPercent(payment.amountCents, pct);
          const on = payment.tipCents === cents && cents > 0;
          return (
            <button
              key={pct}
              type="button"
              disabled={disabled || payment.amountCents === 0}
              aria-pressed={on}
              className={`${chip} disabled:opacity-50 ${on ? chipOn : chipOff}`}
              onClick={() => {
                setTipSync((n) => n + 1);
                onChange({ tipCents: cents });
              }}
            >
              {t("tipPercent", { percent: pct })}
            </button>
          );
        })}
      </div>

      {isCash ? (
        <div className="flex min-w-0 flex-col gap-2">
          <MoneyInput
            label={t("received")}
            value={payment.receivedCents ?? 0}
            disabled={disabled}
            onChange={(cents) => onChange({ receivedCents: cents })}
            sync={receivedSync}
            fieldKey={`${index}:received`}
            onValidity={onValidity}
            invalidText={invalidText}
          />
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={disabled}
              className={`${chip} ${chipOff} disabled:opacity-50`}
              onClick={() => {
                setReceivedSync((n) => n + 1);
                onChange({ receivedCents: exact });
              }}
            >
              {t("exact")}
            </button>
            {change !== null && change >= 0 && (
              <p className="text-lg font-semibold" role="status">
                {t("change", { amount: formatCents(change, locale) })}
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={refId} className="text-sm font-medium">
            {t("reference")}
          </label>
          <input
            id={refId}
            type="text"
            autoComplete="off"
            maxLength={120}
            disabled={disabled}
            value={payment.reference ?? ""}
            className={field}
            onChange={(e) => onChange({ reference: e.target.value })}
          />
        </div>
      )}

      {tipWarned && <p className="text-sm font-medium text-amber-800 dark:text-amber-300">{t("tipWarn", { n })}</p>}
      {problems.map((code) => (
        <p key={code} className={errorText}>
          {t("rowProblem", { n, message: t(`problems.${code}`) })}
        </p>
      ))}
    </li>
  );
}
