"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";
import { formatCents, parsePesosToCents } from "@/lib/catalog/money";
import { tipFromPercent, type DraftErrorCode, type PaymentInput, type PaymentMethod } from "@/lib/orders/payments";
import { Keypad, type KeypadLabels } from "@/components/ui/Keypad";
import { parseAmountText, quickAmounts } from "@/lib/design/keypad";
import { card, errorText, field, fieldBad } from "../../../../_components/ui";

const METHODS: PaymentMethod[] = ["cash", "card", "transfer"];
const TIP_PERCENTS = [10, 15, 20];
const chip = "inline-flex min-h-11 items-center justify-center rounded-lg border px-3 py-2 text-base";
const chipOn = "border-accent bg-surface text-accent shadow-[inset_0_0_0_1px_var(--accent)]";
const chipOff = "border-line";

const toText = (cents: number) => (cents === 0 ? "" : (cents / 100).toFixed(2));
/** Vacío es 0; texto que no es un importe es null (no se envía al borrador). */
const parseText = (text: string) => parseAmountText(text, parsePesosToCents);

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
  keypad,
}: {
  label: string;
  value: number;
  onChange: (cents: number) => void;
  disabled?: boolean;
  sync?: number;
  fieldKey: string;
  onValidity: (key: string, bad: boolean) => void;
  invalidText: string;
  /** Teclado numérico táctil bajo el campo (montos rápidos en pesos). El campo sigue aceptando teclado físico. */
  keypad?: { labels: KeypadLabels; quick: number[]; formatQuick: (n: number) => string };
}) {
  const id = useId();
  const errId = useId();
  const [text, setText] = useState(toText(value));
  const [seen, setSeen] = useState(value);
  const [seenSync, setSeenSync] = useState(sync);
  // Con teclado propio, la primera tecla tras un valor puesto por la pantalla (el exacto de inicio,
  // "Exacto", un cambio de modo) lo reemplaza: así el cajero teclea 100 sin borrar 35.00 antes.
  const [replaceNext, setReplaceNext] = useState(true);
  if (value !== seen || sync !== seenSync) {
    setSeen(value);
    setSeenSync(sync);
    if (parseText(text) !== value) {
      setText(toText(value));
      setReplaceNext(true);
    } else if (sync !== seenSync) {
      setReplaceNext(true);
    }
  }
  const bad = parseText(text) === null;
  useEffect(() => {
    onValidity(fieldKey, bad);
    return () => onValidity(fieldKey, false);
  }, [bad, fieldKey, onValidity]);
  const applyText = (next: string) => {
    setText(next);
    const cents = parseText(next);
    if (cents !== null) {
      setSeen(cents);
      onChange(cents);
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        type="text"
        // Con teclado propio no se abre el del dispositivo (taparía el cobro); un teclado físico sigue sirviendo.
        inputMode={keypad ? "none" : "decimal"}
        autoComplete="off"
        placeholder="0.00"
        disabled={disabled}
        value={text}
        aria-invalid={bad}
        aria-describedby={bad ? errId : undefined}
        className={`${bad ? fieldBad : field} ${keypad ? "tnum text-right text-xl font-semibold" : ""}`}
        onChange={(e) => {
          let next = e.target.value;
          // Con teclado propio y un valor puesto por la pantalla, el primer carácter del teclado físico
          // lo reemplaza (igual que la primera tecla de pantalla): si solo se añadió al final, se queda
          // con lo añadido. Borrar o editar a mitad del texto se respeta tal cual.
          if (keypad && replaceNext && next.length > text.length && next.startsWith(text)) next = next.slice(text.length);
          setReplaceNext(false);
          applyText(next);
        }}
      />
      {bad && (
        <p id={errId} className={errorText}>
          {invalidText}
        </p>
      )}
      {keypad && (
        <fieldset disabled={disabled} className="m-0 min-w-0 border-0 p-0">
          <legend className="sr-only">{label}</legend>
          <Keypad
            value={text}
            replaceNext={replaceNext}
            onChange={(next) => {
              setReplaceNext(false);
              applyText(next);
            }}
            maxLen={9}
            labels={keypad.labels}
            quick={keypad.quick}
            formatQuick={keypad.formatQuick}
            onQuick={(n) => {
              // Un billete rápido pone el valor: la siguiente tecla lo vuelve a reemplazar.
              setReplaceNext(true);
              applyText(String(n));
            }}
          />
        </fieldset>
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
            keypad={{
              labels: { back: t("keypadBack"), clear: t("keypadClear"), dot: t("keypadDot"), key: (k) => k },
              // El monto exacto ya tiene su botón "Exacto": aquí solo los billetes siguientes.
              quick: quickAmounts(exact / 100).slice(1),
              formatQuick: (n) => formatCents(Math.round(n * 100), locale),
            }}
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

      {tipWarned && <p className="text-sm font-medium text-warn-ink">{t("tipWarn", { n })}</p>}
      {problems.map((code) => (
        <p key={code} className={errorText}>
          {t("rowProblem", { n, message: t(`problems.${code}`) })}
        </p>
      ))}
    </li>
  );
}
