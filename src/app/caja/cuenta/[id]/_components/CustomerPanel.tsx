"use client";

import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import type { CustomerErrorKey, CustomerResult } from "@/lib/customers/errors";
import { panelMode, stampsText } from "@/lib/customers/panel-view";
import { maskPhone } from "@/lib/customers/phone";
import { availableToRedeem, unlinkBlocked } from "@/lib/customers/redeem-view";
import type { CustomerSummary, OrderLoyaltyState } from "@/lib/customers/types";
import { displayNameOf } from "@/lib/customers/validate";
import { badge, btn, btnPrimary, card, errorText, field } from "../../../_components/ui";
import StampsAdjustForm, { type AdjustInput } from "./StampsAdjustForm";

const MAX_PHONE = 25;
const MAX_NAME = 60;

type Registered = { created: boolean; customer: CustomerSummary | null };

/** Nombre (o "Sin nombre") con el teléfono enmascarado: nunca se muestra el número completo. */
function useCustomerLabel() {
  const t = useTranslations("caja.customerPanel");
  return (c: CustomerSummary) => `${c.displayName ?? t("noName")} ${maskPhone(c.phoneLast4)}`;
}

/** Resumen de un cliente: nombre, ••••1234, sellos (si el programa está encendido) e insignias. */
function CustomerCard({ customer, programActive }: { customer: CustomerSummary; programActive: boolean }) {
  const t = useTranslations("caja.customerPanel");
  const label = useCustomerLabel();
  const stamps = stampsText(customer);
  return (
    <div className="flex flex-col gap-1">
      <p className="break-words text-lg font-semibold">{label(customer)}</p>
      <div className="flex flex-wrap items-center gap-2">
        {programActive ? (
          <span className="tnum font-medium">{t("stamps", { count: stamps.text })}</span>
        ) : (
          <span className={badge}>{t("programOff")}</span>
        )}
        {programActive && stamps.ready && (
          <span className={`${badge} border-accent font-semibold text-accent`}>{t("rewardReady")}</span>
        )}
        {customer.isStaff && <span className={badge}>{t("staff")}</span>}
      </div>
    </div>
  );
}

/**
 * Alta de cliente: nombre de pila opcional y casilla obligatoria del aviso de privacidad (sin ella
 * no se habilita Registrar). El teléfono es el que se buscó.
 */
export function CustomerRegisterForm({
  phone,
  busy,
  onSubmit,
  onCancel,
}: {
  phone: string;
  busy: boolean;
  onSubmit: (displayName: string | null) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslations("caja.customerPanel");
  const tErr = useTranslations("caja.errors");
  const id = useId();
  const [name, setName] = useState("");
  const [consent, setConsent] = useState(false);
  const [invalid, setInvalid] = useState(false);

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !consent) return;
        const displayName = displayNameOf(name);
        if (displayName === undefined) {
          setInvalid(true);
          return;
        }
        void onSubmit(displayName);
      }}
    >
      <p className="font-semibold">{t("registerTitle")}</p>
      <p className="tnum break-words text-sm text-ink-2">{phone}</p>
      <label htmlFor={`${id}-name`} className="flex flex-col gap-1 text-sm font-medium">
        {t("nameLabel")}
        <input
          id={`${id}-name`}
          className={`${field} font-normal`}
          autoComplete="off"
          value={name}
          maxLength={MAX_NAME}
          onChange={(e) => {
            setName(e.target.value);
            setInvalid(false);
          }}
        />
      </label>
      <label className="flex min-h-11 items-center gap-3 text-base">
        <input
          type="checkbox"
          className="size-6 shrink-0"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
        />
        <span>{t("consent")}</span>
      </label>
      {invalid && (
        <p role="alert" className={errorText}>
          {tErr("invalid")}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={btnPrimary} disabled={busy || !consent}>
          {busy ? t("registering") : t("register")}
        </button>
        <button type="button" className={btn} disabled={busy} onClick={onCancel}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}

/** Resumen de solo lectura en el cobro: "Cliente: Ana ••••4567 · Sellos 7/10". */
export function CustomerCheckoutSummary({ state }: { state: OrderLoyaltyState }) {
  const t = useTranslations("caja.customerPanel");
  const label = useCustomerLabel();
  const c = state.customer;
  if (!c) return null;
  const stamps = stampsText(c);
  return (
    <p className={`${card} tnum flex flex-wrap items-center gap-2 font-medium`}>
      <span className="break-words">
        {state.programActive
          ? t("checkout", { name: label(c), count: stamps.text })
          : t("checkoutNoProgram", { name: label(c) })}
      </span>
      {state.programActive && stamps.ready && (
        <span className={`${badge} border-accent font-semibold text-accent`}>{t("rewardReady")}</span>
      )}
    </p>
  );
}

type Phase =
  | { kind: "idle" }
  | { kind: "found"; customer: CustomerSummary }
  | { kind: "notFound" }
  | { kind: "register" }
  | { kind: "duplicate" };

/**
 * Cliente frecuente de la cuenta abierta: buscar por teléfono (un solo campo: Enter envía; sirve al
 * lector USB de la Etapa 3), registrar con aviso de privacidad (al registrarse se liga solo), ligar,
 * quitar y ajustar sellos. Todo lo decide la base; el teléfono completo nunca vuelve del servidor.
 */
export default function CustomerPanel({
  state,
  busy,
  canAdjust,
  onLookup,
  onRegister,
  onLink,
  onAdjust,
  onChanged,
}: {
  state: OrderLoyaltyState;
  /** La cuenta tiene otra acción en curso. */
  busy: boolean;
  /** Quien opera tiene `loyalty.adjust`; si no, el ajuste lo autoriza un gerente. */
  canAdjust: boolean;
  onLookup: (phone: string) => Promise<CustomerResult<CustomerSummary | null>>;
  onRegister: (raw: { phone: string; displayName: string | null; consent: boolean }) => Promise<CustomerResult<Registered>>;
  /** Liga (o con null quita) el cliente; true si se hizo. La cuenta se relee por su camino de siempre. */
  onLink: (customerId: string | null) => Promise<boolean>;
  onAdjust: (input: AdjustInput) => Promise<CustomerResult<{ ledgerId: string; balance: number; stamps: number }>>;
  /** Algo cambió (ajuste de sellos): volver a leer el estado del cliente. */
  onChanged: () => void;
}) {
  const t = useTranslations("caja.customerPanel");
  const tErr = useTranslations("caja.errors");
  const id = useId();
  const [phone, setPhone] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [pending, setPending] = useState<"search" | "register" | "link" | null>(null);
  const [error, setError] = useState<CustomerErrorKey | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const [adjusted, setAdjusted] = useState(false);
  const inFlight = useRef(false);
  const phoneRef = useRef<HTMLInputElement>(null);

  const mode = panelMode(state);
  // El campo toma el foco (lo que teclee el lector USB cae aquí) SIN desplazar la cuenta: con el
  // atributo de foco automático la página saltaba hasta el panel al abrirla. Oculto (pestaña Productos en
  // teléfono) no puede tomar el foco y no pasa nada.
  useEffect(() => {
    if (mode === "search") phoneRef.current?.focus({ preventScroll: true });
  }, [mode]);
  if (mode === "hidden") return null;

  /** Una petición a la vez; lo que lanza cuenta como `failed`. */
  const guarded = async <T,>(kind: "search" | "register" | "link", call: () => Promise<T>): Promise<T | null> => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setPending(kind);
    setError(null);
    try {
      return await call();
    } catch {
      setError("failed");
      return null;
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  };

  const link = async (customerId: string | null) => {
    const done = await guarded("link", () => onLink(customerId));
    if (done) {
      setPhone("");
      setPhase({ kind: "idle" });
      setAdjusting(false);
      setAdjusted(false);
    }
  };

  const search = async () => {
    const r = await guarded("search", () => onLookup(phone));
    if (!r) return;
    if (!r.ok) setError(r.error);
    else setPhase(r.data ? { kind: "found", customer: r.data } : { kind: "notFound" });
  };

  const register = async (displayName: string | null) => {
    const r = await guarded("register", () => onRegister({ phone, displayName, consent: true }));
    if (!r) return;
    if (!r.ok) {
      setError(r.error);
      return;
    }
    if (!r.data.created || !r.data.customer) {
      setPhase({ kind: "duplicate" });
      return;
    }
    // Recién registrado: se liga solo a esta cuenta.
    const customer = r.data.customer;
    setPhase({ kind: "found", customer });
    await link(customer.id);
  };

  const locked = busy || pending !== null;
  // Con canjes en la cuenta no se quita ni se cambia el cliente (la base lo rechaza con `conflict`).
  const blocked = unlinkBlocked(state);
  const available = availableToRedeem(state);
  const errorLine = error && (
    <p role="alert" className={errorText}>
      {tErr(error)}
    </p>
  );

  return (
    <section aria-labelledby={`${id}-title`} className={`${card} flex flex-col gap-3`}>
      <h3 id={`${id}-title`} className="font-semibold">
        {t("title")}
      </h3>

      {mode === "linked" && state.customer ? (
        <>
          <CustomerCard customer={state.customer} programActive={state.programActive} />
          {available !== null && (
            <p className="tnum text-sm font-medium">{t("availableToRedeem", { count: available })}</p>
          )}
          {errorLine}
          {adjusted && !adjusting && (
            <p role="status" className="text-sm text-ink-2">
              {t("adjustDone")}
            </p>
          )}
          {!adjusting && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={btn}
                disabled={locked || blocked}
                aria-describedby={blocked ? `${id}-unlink-blocked` : undefined}
                onClick={() => void link(null)}
              >
                {pending === "link" ? t("linking") : t("unlink")}
              </button>
              <button
                type="button"
                className={btn}
                disabled={locked}
                onClick={() => {
                  setAdjusted(false);
                  setAdjusting(true);
                }}
              >
                {t("adjust")}
              </button>
            </div>
          )}
          {!adjusting && blocked && (
            <p id={`${id}-unlink-blocked`} className="text-sm text-ink-2">
              {t("unlinkBlocked")}
            </p>
          )}
          {adjusting && (
            <StampsAdjustForm
              customer={state.customer}
              canAdjust={canAdjust}
              disabled={locked}
              onAdjust={onAdjust}
              onDone={() => {
                setAdjusting(false);
                setAdjusted(true);
                onChanged();
              }}
              onCancel={() => setAdjusting(false)}
            />
          )}
        </>
      ) : (
        <>
          {phase.kind !== "register" && (
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!locked && phone.trim() !== "") void search();
              }}
            >
              <label htmlFor={`${id}-phone`} className="text-sm font-medium">
                {t("phoneLabel")}
              </label>
              <div className="flex gap-2">
                <input
                  id={`${id}-phone`}
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  ref={phoneRef}
                  className={`${field} tnum`}
                  value={phone}
                  maxLength={MAX_PHONE}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    setPhase({ kind: "idle" });
                    setError(null);
                  }}
                />
                <button type="submit" className={`${btnPrimary} shrink-0`} disabled={locked || phone.trim() === ""}>
                  {pending === "search" ? t("searching") : t("search")}
                </button>
              </div>
            </form>
          )}
          {errorLine}

          {phase.kind === "found" && (
            <div className="flex flex-col gap-2">
              <CustomerCard customer={phase.customer} programActive={state.programActive} />
              <button
                type="button"
                className={`${btnPrimary} self-start`}
                disabled={locked}
                onClick={() => void link(phase.customer.id)}
              >
                {pending === "link" ? t("linking") : t("link")}
              </button>
            </div>
          )}
          {phase.kind === "notFound" && (
            <div role="status" className="flex flex-col items-start gap-2">
              <p className="text-sm">{t("notFound")}</p>
              <button type="button" className={btn} disabled={locked} onClick={() => setPhase({ kind: "register" })}>
                {t("registerOffer")}
              </button>
            </div>
          )}
          {phase.kind === "duplicate" && (
            <p role="alert" className={errorText}>
              {t("duplicate")}
            </p>
          )}
          {phase.kind === "register" && (
            <CustomerRegisterForm
              phone={phone}
              busy={locked}
              onSubmit={register}
              onCancel={() => setPhase({ kind: "idle" })}
            />
          )}
        </>
      )}
    </section>
  );
}
