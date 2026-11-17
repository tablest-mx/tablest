"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { bpsToPercent, percentToBps } from "@/lib/catalog/tax-rate";
import { createTaxAction, updateTaxAction } from "../actions";

export type TaxRow = { id: string; name: string; rateBps: number; kind: "rate" | "exempt" };

const btn = "inline-flex min-h-11 items-center justify-center rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm disabled:opacity-50";
const field = "min-h-11 rounded-lg border border-line-strong bg-surface px-3 py-2 text-base";

/** Formulario de un impuesto (nuevo o editado): nombre, tipo y tasa en porcentaje. */
function TaxForm({
  initial,
  idPrefix,
  submitLabel,
  pendingLabel,
  pending,
  onSubmit,
  onCancel,
}: {
  initial: { name: string; rate: string; kind: "rate" | "exempt" };
  idPrefix: string;
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  onSubmit: (v: { name: string; rateBps: number; kind: "rate" | "exempt" }) => void;
  onCancel?: () => void;
}) {
  const t = useTranslations("catalog.taxes");
  const [name, setName] = useState(initial.name);
  const [rate, setRate] = useState(initial.rate);
  const [kind, setKind] = useState(initial.kind);
  const [rateError, setRateError] = useState(false);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const bps = kind === "exempt" ? 0 : percentToBps(rate);
    if (bps === null) {
      setRateError(true);
      return;
    }
    setRateError(false);
    onSubmit({ name, rateBps: bps, kind });
  };

  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <label htmlFor={`${idPrefix}-name`} className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
        {t("name")}
        <input id={`${idPrefix}-name`} className={field} value={name} maxLength={120} required onChange={(e) => setName(e.target.value)} />
      </label>
      <label htmlFor={`${idPrefix}-kind`} className="flex flex-col gap-1 text-sm">
        {t("kind")}
        <select
          id={`${idPrefix}-kind`}
          className={field}
          value={kind}
          onChange={(e) => {
            const k = e.target.value as "rate" | "exempt";
            setKind(k);
            if (k === "exempt") setRate("0");
          }}
        >
          <option value="rate">{t("kinds.rate")}</option>
          <option value="exempt">{t("kinds.exempt")}</option>
        </select>
      </label>
      <label htmlFor={`${idPrefix}-rate`} className="flex w-28 flex-col gap-1 text-sm">
        {t("rate")}
        <input
          id={`${idPrefix}-rate`}
          className={field}
          inputMode="decimal"
          value={kind === "exempt" ? "0" : rate}
          disabled={kind === "exempt"}
          aria-invalid={rateError}
          aria-describedby={rateError ? `${idPrefix}-rate-error` : undefined}
          onChange={(e) => setRate(e.target.value)}
        />
      </label>
      <button type="submit" disabled={pending} className={btn}>
        {pending ? pendingLabel : submitLabel}
      </button>
      {onCancel && (
        <button type="button" className={btn} onClick={onCancel}>
          {t("cancel")}
        </button>
      )}
      {rateError && (
        <p id={`${idPrefix}-rate-error`} role="alert" className="basis-full text-sm font-medium text-danger">
          {t("invalidRate")}
        </p>
      )}
    </form>
  );
}

/** Lista y edición de impuestos. La tasa se escribe en % y se guarda en puntos base. */
export default function TaxesManager({ orgId, taxes }: { orgId: string; taxes: TaxRow[] }) {
  const t = useTranslations("catalog.taxes");
  const tErr = useTranslations("catalog.errors");
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [formKey, setFormKey] = useState(0);

  const finish = (res: { ok: boolean; error?: string }) => {
    if (res.ok) {
      setError(null);
      return true;
    }
    setError(tErr(catalogErrorKey(res.error)));
    return false;
  };

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 rounded-xl border border-line p-3">
        <h3 className="font-semibold">{t("addTitle")}</h3>
        <TaxForm
          key={formKey}
          idPrefix="new-tax"
          initial={{ name: "", rate: "", kind: "rate" }}
          submitLabel={t("add")}
          pendingLabel={t("adding")}
          pending={pending}
          onSubmit={(v) =>
            startTransition(async () => {
              if (finish(await createTaxAction(v, orgId))) setFormKey((k) => k + 1);
            })
          }
        />
      </div>

      {error && (
        <p role="alert" className="text-sm font-medium text-danger">
          {error}
        </p>
      )}

      {taxes.length === 0 ? (
        <p className="text-sm text-ink-2">{t("empty")}</p>
      ) : (
        <ul aria-label={t("list")} className="flex flex-col gap-3">
          {taxes.map((x) => (
            <li key={x.id} className="rounded-xl border border-line p-3">
              {editing === x.id ? (
                <TaxForm
                  idPrefix={`tax-${x.id}`}
                  initial={{ name: x.name, rate: bpsToPercent(x.rateBps), kind: x.kind }}
                  submitLabel={t("save")}
                  pendingLabel={t("saving")}
                  pending={pending}
                  onCancel={() => setEditing(null)}
                  onSubmit={(v) =>
                    startTransition(async () => {
                      if (finish(await updateTaxAction(x.id, v, orgId))) setEditing(null);
                    })
                  }
                />
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <span className="min-w-0 flex-1 break-words font-medium">{x.name}</span>
                  <span className="text-sm">
                    {x.kind === "exempt" ? t("exemptValue") : t("rateValue", { rate: bpsToPercent(x.rateBps) })}
                  </span>
                  <button
                    type="button"
                    className={btn}
                    aria-label={t("editLabel", { name: x.name })}
                    onClick={() => {
                      setError(null);
                      setEditing(x.id);
                    }}
                  >
                    {t("edit")}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
