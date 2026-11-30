"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatCents, parsePesosToCents } from "@/lib/catalog/money";
import { paymentRowSummary } from "@/lib/orders/checkout-rows";
import { CardIcon, CashIcon, TransferIcon, XIcon } from "@/components/ui/icons";
import { tipFromPercent, type DraftErrorCode, type PaymentInput, type PaymentMethod } from "@/lib/orders/payments";
import {
  fieldAfterChange,
  keypadQuick,
  resolveField,
  type KeypadField,
  type RowFieldsContext,
} from "@/lib/orders/checkout-keypad";
import { Keypad, type KeypadLabels } from "@/components/ui/Keypad";
import { parseAmountText } from "@/lib/design/keypad";
import { card, errorText, field, moneyField, moneyFieldBad, moneyFieldOn } from "../../../../_components/ui";

const METHODS: PaymentMethod[] = ["cash", "card", "transfer"];
const TIP_PERCENTS = [10, 15, 20];
const chip = "inline-flex min-h-11 items-center justify-center rounded-lg border px-3 py-2 text-base";
const chipOn = "border-accent bg-surface text-accent shadow-[inset_0_0_0_1px_var(--accent)]";
const chipOff = "border-line";
const METHOD_ICON = { cash: CashIcon, card: CardIcon, transfer: TransferIcon } as const;
/** Fila plegada: todo el renglón es un botón que la abre (44 px como mínimo). */
const compactBtn =
  "flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg text-left text-ink disabled:opacity-50";
const removeBtn =
  "inline-flex min-h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-line text-base disabled:opacity-50";

const toText = (cents: number) => (cents === 0 ? "" : (cents / 100).toFixed(2));
/** Vacío es 0; texto que no es un importe es null (no se envía al borrador). */
const parseText = (text: string) => parseAmountText(text, parsePesosToCents);

/** El teclado en pantalla de la fila, cuando este campo es el activo. */
type KeypadSpec = {
  /** Nodo donde se monta (dentro de la fila o en la columna derecha); null mientras no existe. */
  target: HTMLElement | null;
  labels: KeypadLabels;
  /** Nombre accesible del teclado: dice a qué campo escribe. */
  legend: string;
  quick: number[];
  formatQuick: (n: number) => string;
  /** Muestra arriba del teclado el campo y su valor (cuando el teclado queda lejos del campo). */
  display: boolean;
};

/**
 * Campo de importe en pesos ligado al teclado en pantalla de la fila. Guarda lo que el cajero
 * teclea mientras sea un importe válido y se vuelve a poner con el valor del borrador cuando este
 * cambia por otro lado (un cambio de modo, "Exacto", un porcentaje de propina; `sync` cambia con
 * cada uno de esos toques, aunque el valor sea el mismo). Un texto que no es un importe NO entra
 * al borrador: se avisa al padre (`onValidity`) para bloquear Confirmar y se muestra el motivo.
 *
 * El campo no abre el teclado del dispositivo (`inputMode="none"`) pero acepta teclado físico.
 * Al enfocarlo (`onActivate`) pasa a ser el campo activo; solo el activo monta el teclado
 * (`keypad`), por portal, en el nodo que le da la fila: así hay UN solo teclado en pantalla.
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
  active,
  onActivate,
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
  /** Es el campo al que escribe el teclado en pantalla. */
  active: boolean;
  onActivate: () => void;
  keypad: KeypadSpec | null;
}) {
  const id = useId();
  const errId = useId();
  const [text, setText] = useState(toText(value));
  const [seen, setSeen] = useState(value);
  const [seenSync, setSeenSync] = useState(sync);
  // La primera tecla tras un valor puesto por la pantalla (el exacto de inicio, "Exacto", un
  // porcentaje, un cambio de modo) lo reemplaza: así el cajero teclea 100 sin borrar 35.00 antes.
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
        // El teclado del dispositivo taparía el cobro: se usa el de pantalla; un teclado físico sigue sirviendo.
        inputMode="none"
        autoComplete="off"
        placeholder="0.00"
        disabled={disabled}
        value={text}
        aria-invalid={bad}
        aria-describedby={bad ? errId : undefined}
        aria-current={active ? "true" : undefined}
        className={bad ? moneyFieldBad : active ? moneyFieldOn : moneyField}
        onFocus={onActivate}
        onChange={(e) => {
          let next = e.target.value;
          // Con un valor puesto por la pantalla, el primer carácter del teclado físico lo reemplaza
          // (igual que la primera tecla de pantalla): si solo se añadió al final, se queda con lo
          // añadido. Borrar o editar a mitad del texto se respeta tal cual.
          if (replaceNext && next.length > text.length && next.startsWith(text)) next = next.slice(text.length);
          setReplaceNext(false);
          applyText(next);
        }}
      />
      {bad && (
        <p id={errId} className={errorText}>
          {invalidText}
        </p>
      )}
      {keypad?.target &&
        createPortal(
          <fieldset disabled={disabled} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
            <legend className="sr-only">{keypad.legend}</legend>
            {keypad.display && (
              <div aria-hidden="true" className="flex flex-col gap-1 rounded-xl bg-surface-2 px-4 py-3">
                <span className="text-sm font-medium text-ink-2">{keypad.legend}</span>
                <span className="tnum break-all text-right text-3xl font-semibold">{text === "" ? "0.00" : text}</span>
              </div>
            )}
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
          </fieldset>,
          keypad.target,
        )}
    </div>
  );
}

export default function PaymentRow({
  index,
  count,
  payment,
  amountEditable,
  canRemove,
  problems,
  tipWarned,
  disabled,
  active,
  expanded,
  highlight,
  wide,
  asideSlot,
  onActivate,
  onChange,
  onRemove,
  onValidity,
}: {
  index: number;
  /** Cuántos pagos hay en el borrador. */
  count: number;
  payment: PaymentInput;
  amountEditable: boolean;
  canRemove: boolean;
  problems: DraftErrorCode[];
  tipWarned: boolean;
  disabled: boolean;
  /** Es la fila activa: la que tiene el teclado en pantalla. */
  active: boolean;
  /**
   * Se muestra completa (campos y, si es la activa, teclado). Si no, una fila compacta: forma de
   * pago, resumen e importe; tocarla o enfocarla la hace la activa.
   */
  expanded: boolean;
  /** Resalta la fila activa (solo tiene sentido con más de una fila). */
  highlight: boolean;
  /** Pantalla de dos columnas: el teclado va en `asideSlot`; si no, dentro de la fila. */
  wide: boolean;
  asideSlot: HTMLElement | null;
  onActivate: () => void;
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

  // Campo que el cajero eligió (null: ninguno aún). Se olvida si el modo cambia o si la forma de
  // pago oculta el campo; `resolveField` da el que de verdad usa el teclado.
  const ctx: RowFieldsContext = { amountEditable, isCash };
  const [chosenField, setChosenField] = useState<KeypadField | null>(null);
  const [prevCtx, setPrevCtx] = useState(ctx);
  if (prevCtx.amountEditable !== ctx.amountEditable || prevCtx.isCash !== ctx.isCash) {
    setPrevCtx(ctx);
    setChosenField(fieldAfterChange(chosenField, prevCtx, ctx));
  }
  const activeField = resolveField(chosenField, ctx);
  const activate = (f: KeypadField) => {
    setChosenField(f);
    onActivate();
  };

  // Nodo del teclado dentro de la fila (pantallas angostas). En estado para que el campo activo
  // vuelva a pintarse cuando exista.
  const [rowSlot, setRowSlot] = useState<HTMLDivElement | null>(null);
  const target = wide ? asideSlot : rowSlot;
  const labels: KeypadLabels = { back: t("keypadBack"), clear: t("keypadClear"), dot: t("keypadDot"), key: (k) => k };
  const formatQuick = (v: number) => formatCents(Math.round(v * 100), locale);
  const keypadFor = (f: KeypadField, label: string): KeypadSpec | null =>
    active && activeField === f
      ? {
          target,
          labels,
          legend: t("keypadFor", { field: label, n }),
          quick: keypadQuick(f, exact),
          formatQuick,
          display: wide,
        }
      : null;
  const isOn = (f: KeypadField) => active && activeField === f;

  // Al abrir una fila compacta, su botón desaparece: el foco pasa al campo activo de la fila
  // (el que recibe el teclado) para no perderse en la página.
  const liRef = useRef<HTMLLIElement>(null);
  // "last": se llegó hacia atrás con Shift+Tab; el foco va al último campo de la fila, no al activo.
  const focusOnExpand = useRef<false | "active" | "last">(false);
  useEffect(() => {
    const mode = focusOnExpand.current;
    if (!expanded || !mode) return;
    focusOnExpand.current = false;
    const li = liRef.current;
    if (!li) return;
    if (mode === "last") {
      const inputs = li.querySelectorAll<HTMLInputElement>("input:not(:disabled)");
      const last = inputs[inputs.length - 1];
      if (last) {
        last.focus();
        return;
      }
    }
    li.querySelector<HTMLInputElement>('input[aria-current="true"]')?.focus();
  }, [expanded]);

  const notes = (
    <>
      {tipWarned && <p className="text-sm font-medium text-warn-ink">{t("tipWarn", { n })}</p>}
      {problems.map((code) => (
        <p key={code} className={errorText}>
          {t("rowProblem", { n, message: t(`problems.${code}`) })}
        </p>
      ))}
    </>
  );

  const removeButton = canRemove && (
    <button
      type="button"
      disabled={disabled}
      aria-label={t("removePayment", { n })}
      className={removeBtn}
      onClick={onRemove}
    >
      <XIcon />
    </button>
  );

  if (!expanded) {
    const money = (cents: number) => formatCents(cents, locale);
    const s = paymentRowSummary(payment);
    let detail =
      s.kind === "cash"
        ? s.changeCents === null
          ? t("rowCashShort", { received: money(s.receivedCents) })
          : t("rowCash", { received: money(s.receivedCents), change: money(s.changeCents) })
        : s.kind === "reference"
          ? t("rowReference", { reference: s.reference })
          : t("rowCapturing");
    if (payment.tipCents > 0) detail += ` · ${t("rowTip", { amount: money(payment.tipCents) })}`;
    const Icon = METHOD_ICON[payment.method];
    const open = (backwards = false) => {
      focusOnExpand.current = backwards ? "last" : "active";
      onActivate();
    };
    // Con teclado (focus-visible), si el foco venía de algo que está DESPUÉS de esta fila,
    // se llegó con Shift+Tab: la fila se abre en su último campo.
    const openOnFocus = (e: React.FocusEvent<HTMLButtonElement>) => {
      let keyboard = false;
      try {
        keyboard = e.currentTarget.matches(":focus-visible");
      } catch {
        keyboard = false;
      }
      const from = e.relatedTarget;
      const backwards =
        keyboard &&
        from instanceof Node &&
        !!liRef.current &&
        (liRef.current.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      open(backwards);
    };
    return (
      <li ref={liRef} className={`${card} flex min-w-0 flex-col gap-2`}>
        <div className="flex min-w-0 items-center gap-2">
          {/* Abre la fila al tocarla o al llegar con Tab; el nombre dice qué pago es y qué tiene. */}
          <button type="button" className={compactBtn} onClick={() => open()} onFocus={openOnFocus}>
            <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-surface text-ink-2">
              <Icon />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="break-words font-semibold">
                <span className="sr-only">{t("rowEdit", { n })} </span>
                {t(`methods.${payment.method}`)}
              </span>
              <span className="tnum break-words text-sm text-ink-2">{detail}</span>
              <span className="break-words text-xs font-semibold text-warn-ink">{t("rowPending", { n, total: count })}</span>
            </span>
            <span className="tnum shrink-0 text-base font-semibold">{money(payment.amountCents)}</span>
          </button>
          {removeButton}
        </div>
        {notes}
      </li>
    );
  }

  return (
    <li
      ref={liRef}
      className={`${card} flex min-w-0 flex-col gap-3 border ${highlight && active ? "border-accent" : "border-transparent"}`}
      // Tocar cualquier parte de la fila (o enfocar algo en ella) la hace la fila activa.
      onFocus={onActivate}
      onPointerDown={onActivate}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 break-words text-lg font-semibold">
          {t("paymentTitle", { n })}
          {!amountEditable && <span className="tnum ml-2 font-normal">· {formatCents(payment.amountCents, locale)}</span>}
        </h3>
        {removeButton}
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
            active={isOn("amount")}
            onActivate={() => activate("amount")}
            keypad={keypadFor("amount", t("amount"))}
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
          active={isOn("tip")}
          onActivate={() => activate("tip")}
          keypad={keypadFor("tip", t("tip"))}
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
              {t("tipPercentAmount", { percent: pct, amount: formatCents(cents, locale) })}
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
            active={isOn("received")}
            onActivate={() => activate("received")}
            keypad={keypadFor("received", t("received"))}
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
              <p className="tnum text-lg font-semibold" role="status">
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
            maxLength={60}
            disabled={disabled}
            value={payment.reference ?? ""}
            className={field}
            onChange={(e) => onChange({ reference: e.target.value })}
          />
        </div>
      )}

      {/* Un solo lugar fijo para el teclado dentro de la fila: no salta al cambiar de campo. */}
      {active && !wide && <div ref={setRowSlot} className="min-w-0" />}

      {notes}
    </li>
  );
}
