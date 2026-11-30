"use client";

import { useLocale, useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { recordPurchaseAction } from "@/app/inventario/actions";
import PriceChange from "@/app/inventario/insumos/_components/PriceChange";
import { btn, btnPrimary, errorText, field, fieldBad, fieldFixed } from "@/components/ui/classes";
import { CATALOG_ERROR_KEYS } from "@/lib/catalog/error-key";
import { formatCents } from "@/lib/catalog/money";
import { purchaseCostCents } from "@/lib/inventory/item-view";
import {
  MAX_REFERENCE,
  MAX_SUPPLIER,
  lineOutcome,
  purchaseTotalCents,
  validatePurchaseForm,
  type LineFlags,
  type LineOutcome,
  type PurchaseDraftLine,
} from "@/lib/inventory/purchase-view";
import type { ItemRow } from "@/lib/inventory/types";

const errorKeyOf = (key: unknown) => CATALOG_ERROR_KEYS.find((k) => k === key) ?? "failed";
const NO_FLAGS: LineFlags = { itemInvalid: false, qtyInvalid: false, totalInvalid: false };

/** Lo que dejó cada renglón de la compra guardada (congelado al guardar: la lista se refresca después). */
export type SavedLine = { key: string; item: ItemRow; qty: string; totalCents: number; outcome: LineOutcome | null };
export type SavedPurchase = { totalCents: number; lines: SavedLine[] };

/**
 * Resultado de guardar, en una región `aria-live` que existe desde el principio: por renglón, el
 * costo por presentación y la variación contra el último costo (alza en alerta si llega al umbral).
 * Presentacional.
 */
export function PurchaseOutcome({ saved, riseAlertBps }: { saved: SavedPurchase | null; riseAlertBps: number }) {
  const t = useTranslations("inventario.purchases");
  const locale = useLocale() === "en" ? "en" : "es";
  return (
    <div aria-live="polite">
      {saved && (
        <section aria-labelledby="purchase-saved-title" className="flex flex-col gap-2 rounded-xl border border-line bg-surface-2 p-4">
          <h3 id="purchase-saved-title" className="text-base font-semibold">
            {t("savedTitle", { total: formatCents(saved.totalCents, locale) })}
          </h3>
          <ul className="flex flex-col gap-2">
            {saved.lines.map((l) => {
              const perPresentation = l.outcome ? purchaseCostCents(l.outcome.costCc, l.item.purchaseFactor) : null;
              const before = l.outcome ? purchaseCostCents(l.outcome.prevCostCc, l.item.purchaseFactor) : null;
              return (
                <li key={l.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="font-medium">{l.item.name}</span>
                  <span className="text-ink-2">
                    {t("savedQty", { qty: l.qty, label: l.item.purchaseLabel, total: formatCents(l.totalCents, locale) })}
                  </span>
                  {perPresentation !== null && (
                    <span className="tnum font-medium">
                      {t("costPer", { cost: formatCents(perPresentation, locale), label: l.item.purchaseLabel })}
                    </span>
                  )}
                  {l.outcome && l.outcome.bps !== null && <PriceChange bps={l.outcome.bps} riseAlertBps={riseAlertBps} />}
                  {l.outcome && l.outcome.prevCostCc === null && <span className="text-ink-2">{t("firstCost")}</span>}
                  {before !== null && <span className="text-ink-2">{t("before", { cost: formatCents(before, locale) })}</span>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * Entrada de mercancía en una sola pantalla: varios renglones (insumo, cantidad en su presentación
 * de compra, costo total del renglón), proveedor y referencia opcionales y total calculado. El
 * `requestId` se genera por intento y se reutiliza al reintentar el MISMO envío (si falló la red,
 * el servidor no escribe dos veces); si cambian los datos, es otro intento.
 */
export default function PurchaseForm({
  orgId,
  branchId,
  items,
  riseAlertBps,
}: {
  orgId: string;
  branchId: string;
  items: ItemRow[];
  riseAlertBps: number;
}) {
  const t = useTranslations("inventario.purchases");
  const tErr = useTranslations("inventario.errors");
  const locale = useLocale() === "en" ? "en" : "es";
  const seq = useRef(1);
  const blank = (): PurchaseDraftLine => ({ key: `l${seq.current++}`, itemId: "", qty: "", total: "" });
  const [lines, setLines] = useState<PurchaseDraftLine[]>([{ key: "l0", itemId: "", qty: "", total: "" }]);
  const [supplier, setSupplier] = useState("");
  const [reference, setReference] = useState("");
  const [flags, setFlags] = useState<{ lines: Record<string, LineFlags>; supplier: boolean; reference: boolean; noLines: boolean }>({
    lines: {},
    supplier: false,
    reference: false,
    noLines: false,
  });
  const [saved, setSaved] = useState<SavedPurchase | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const attempt = useRef<{ sig: string; id: string } | null>(null);
  const byId = new Map(items.map((i) => [i.id, i]));
  const total = purchaseTotalCents(lines);

  const patch = (key: string, change: Partial<PurchaseDraftLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...change } : l)));
  const remove = (key: string) => setLines((ls) => (ls.length > 1 ? ls.filter((l) => l.key !== key) : ls));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setSaved(null);
    setError(null);
    const check = validatePurchaseForm({ lines, supplier, reference, items });
    if (!check.ok) {
      setFlags({ lines: check.lines, supplier: check.supplierInvalid, reference: check.referenceInvalid, noLines: check.noLines });
      return;
    }
    setFlags({ lines: {}, supplier: false, reference: false, noLines: false });
    const input = { supplier: check.supplier, reference: check.reference, lines: check.lines };
    const sig = JSON.stringify(input);
    if (attempt.current?.sig !== sig) attempt.current = { sig, id: crypto.randomUUID() };
    const requestId = attempt.current.id;
    // Foto de lo que se va a guardar: el costo anterior es el de ANTES de esta compra.
    const snapshot: SavedPurchase = {
      totalCents: check.lines.reduce((s, l) => s + l.totalCostCents, 0),
      lines: lines.map((l, i) => {
        const item = byId.get(l.itemId) as ItemRow;
        const clean = check.lines[i];
        return { key: l.key, item, qty: clean.purchaseQty, totalCents: clean.totalCostCents, outcome: lineOutcome(item, clean.purchaseQty, clean.totalCostCents) };
      }),
    };
    startTransition(async () => {
      const res = await recordPurchaseAction({ ...input, requestId }, orgId, branchId);
      if (res.ok) {
        attempt.current = null; // la siguiente entrada es otra compra
        setSaved(snapshot);
        setLines([blank()]);
        setSupplier("");
        setReference("");
      } else {
        setError(tErr(errorKeyOf(res.error)));
      }
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={submit} noValidate aria-label={t("formLabel")} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start gap-3">
          <label htmlFor="purchase-supplier" className="flex min-w-0 flex-1 basis-56 flex-col gap-1 text-sm">
            {t("supplier")}
            <input
              id="purchase-supplier"
              className={flags.supplier ? fieldBad : field}
              maxLength={MAX_SUPPLIER + 20}
              autoComplete="off"
              value={supplier}
              aria-invalid={flags.supplier}
              aria-describedby={flags.supplier ? "purchase-supplier-error" : undefined}
              onChange={(e) => setSupplier(e.target.value)}
            />
            {flags.supplier && (
              <span id="purchase-supplier-error" role="alert" className={errorText}>
                {t("invalidSupplier", { max: MAX_SUPPLIER })}
              </span>
            )}
          </label>
          <label htmlFor="purchase-reference" className="flex min-w-0 flex-1 basis-56 flex-col gap-1 text-sm">
            {t("reference")}
            <input
              id="purchase-reference"
              className={flags.reference ? fieldBad : field}
              maxLength={MAX_REFERENCE + 20}
              autoComplete="off"
              value={reference}
              aria-invalid={flags.reference}
              aria-describedby={flags.reference ? "purchase-reference-error" : undefined}
              onChange={(e) => setReference(e.target.value)}
            />
            {flags.reference && (
              <span id="purchase-reference-error" role="alert" className={errorText}>
                {t("invalidReference", { max: MAX_REFERENCE })}
              </span>
            )}
          </label>
        </div>

        <ul className="flex flex-col gap-3" aria-label={t("linesTitle")}>
          {lines.map((l, n) => {
            const f = flags.lines[l.key] ?? NO_FLAGS;
            const item = byId.get(l.itemId);
            const id = `purchase-${l.key}`;
            return (
              <li key={l.key} className={`flex flex-wrap items-start gap-2 rounded-lg border p-2 ${f.itemInvalid || f.qtyInvalid || f.totalInvalid ? "border-danger" : "border-line"}`}>
                <label htmlFor={`${id}-item`} className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
                  {t("item", { n: n + 1 })}
                  <select
                    id={`${id}-item`}
                    className={`${fieldFixed} w-full`}
                    value={l.itemId}
                    aria-invalid={f.itemInvalid}
                    aria-describedby={f.itemInvalid ? `${id}-item-error` : undefined}
                    onChange={(e) => patch(l.key, { itemId: e.target.value })}
                  >
                    <option value="">{t("choose")}</option>
                    {items.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label htmlFor={`${id}-qty`} className="flex min-w-0 flex-1 basis-28 flex-col gap-1 text-sm">
                  {item ? t("qtyIn", { label: item.purchaseLabel }) : t("qty")}
                  <input
                    id={`${id}-qty`}
                    className={f.qtyInvalid ? fieldBad : field}
                    inputMode="decimal"
                    autoComplete="off"
                    value={l.qty}
                    aria-invalid={f.qtyInvalid}
                    aria-describedby={f.qtyInvalid ? `${id}-qty-error` : undefined}
                    onChange={(e) => patch(l.key, { qty: e.target.value })}
                  />
                </label>
                <label htmlFor={`${id}-total`} className="flex min-w-0 flex-1 basis-28 flex-col gap-1 text-sm">
                  {t("lineTotal")}
                  <input
                    id={`${id}-total`}
                    className={f.totalInvalid ? fieldBad : field}
                    inputMode="decimal"
                    autoComplete="off"
                    value={l.total}
                    aria-invalid={f.totalInvalid}
                    aria-describedby={f.totalInvalid ? `${id}-total-error` : undefined}
                    onChange={(e) => patch(l.key, { total: e.target.value })}
                  />
                </label>
                <button
                  type="button"
                  className={`${btn} self-end`}
                  disabled={lines.length === 1}
                  aria-label={t("removeLine", { n: n + 1 })}
                  onClick={() => remove(l.key)}
                >
                  {t("remove")}
                </button>
                {f.itemInvalid && (
                  <p id={`${id}-item-error`} role="alert" className={`basis-full ${errorText}`}>
                    {t("invalidItem")}
                  </p>
                )}
                {f.qtyInvalid && (
                  <p id={`${id}-qty-error`} role="alert" className={`basis-full ${errorText}`}>
                    {t("invalidQty")}
                  </p>
                )}
                {f.totalInvalid && (
                  <p id={`${id}-total-error`} role="alert" className={`basis-full ${errorText}`}>
                    {t("invalidTotal")}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        {flags.noLines && (
          <p role="alert" className={errorText}>
            {t("noLines")}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <button type="button" className={btn} onClick={() => setLines((ls) => [...ls, blank()])}>
            {t("addLine")}
          </button>
          <p className="tnum text-lg font-semibold" aria-live="polite">
            {t("total", { total: formatCents(total, locale) })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={pending} className={btnPrimary}>
            {pending ? t("submitting") : t("submit")}
          </button>
          {error && (
            <p role="alert" className={errorText}>
              {error}
            </p>
          )}
        </div>
      </form>
      <PurchaseOutcome saved={saved} riseAlertBps={riseAlertBps} />
    </div>
  );
}
