"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { recordCountAction } from "@/app/inventario/actions";
import { btn, btnPrimary, errorText, field, fieldBad } from "@/components/ui/classes";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { buildCountLines, defaultShortList, formatDiff } from "@/lib/inventory/count-view";
import type { StockRow } from "@/lib/inventory/types";
import { formatQty } from "@/lib/inventory/units";
import { useAttempt } from "./useAttempt";

const storageKey = (branchId: string) => `inventario.weeklyCount.${branchId}`;

function readRaw(branchId: string): string | null {
  try {
    return window.localStorage.getItem(storageKey(branchId));
  } catch {
    return null;
  }
}

function parseSaved(raw: string | null): string[] | null {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : null;
  } catch {
    return null;
  }
}

const noopSubscribe = () => () => {};

/**
 * Conteo físico. `week`: lista corta marcable (se recuerda por sucursal en este navegador);
 * `full`: todos los insumos. Antes de guardar muestra la diferencia contra la existencia calculada
 * y pide confirmación. Sin `canManage` solo muestra lo calculado.
 */
export default function CountPanel({
  mode,
  rows,
  orgId,
  branchId,
  canManage,
}: {
  mode: "week" | "full";
  rows: StockRow[];
  orgId: string;
  branchId: string;
  canManage: boolean;
}) {
  const t = useTranslations("inventario.counts");
  const tErr = useTranslations("inventario.errors");
  const [entries, setEntries] = useState<Record<string, string>>({});
  const [reviewing, setReviewing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [override, setOverride] = useState<string[] | null>(null);
  // La lista marcada vive en este navegador: se lee sin setState en un efecto (en el servidor, la sugerida).
  const storedRaw = useSyncExternalStore(noopSubscribe, () => readRaw(branchId), () => null);
  const shortList = useMemo(() => override ?? parseSaved(storedRaw) ?? defaultShortList(rows), [override, storedRaw, rows]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const [pending, startTransition] = useTransition();
  const attempt = useAttempt();

  const toggle = (id: string) => {
    const next = shortList.includes(id) ? shortList.filter((x) => x !== id) : [...shortList, id];
    setOverride(next);
    try {
      window.localStorage.setItem(storageKey(branchId), JSON.stringify(next));
    } catch {
      /* sin almacenamiento: la lista dura mientras la pantalla esté abierta */
    }
  };

  const visible = useMemo(() => (mode === "full" ? rows : rows.filter((r) => shortList.includes(r.itemId))), [mode, rows, shortList]);
  const built = useMemo(() => buildCountLines(visible, entries), [visible, entries]);
  const showList = mode === "full" || !choosing;

  const review = () => {
    setError(null);
    setSaved(null);
    if (built.invalid.length > 0) return;
    if (built.lines.length === 0) {
      setError(t("nothingCounted"));
      return;
    }
    setReviewing(true);
  };

  const confirm = () => {
    const lines = built.lines.map((l) => ({ itemId: l.itemId, countedQty: l.countedQty }));
    const requestId = attempt.idFor(JSON.stringify(lines));
    setError(null);
    startTransition(async () => {
      const res = await recordCountAction({ lines, requestId }, orgId, branchId);
      if (res.ok) {
        attempt.done();
        setSaved(lines.length);
        setEntries({});
        setReviewing(false);
      } else {
        setError(tErr(catalogErrorKey(res.error)));
      }
    });
  };

  if (reviewing) {
    return (
      <section aria-label={t("reviewTitle")} className="flex flex-col gap-3">
        <h3 className="text-lg font-semibold">{t("reviewTitle")}</h3>
        <p className="text-sm text-ink-2">{t("reviewHint")}</p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-ink-2">
                <th scope="col" className="py-1 pr-3">{t("itemCol")}</th>
                <th scope="col" className="py-1 pr-3 text-right">{t("calcCol")}</th>
                <th scope="col" className="py-1 pr-3 text-right">{t("countedCol")}</th>
                <th scope="col" className="py-1 text-right">{t("diffCol")}</th>
              </tr>
            </thead>
            <tbody>
              {built.lines.map((l) => {
                const unit = rows.find((r) => r.itemId === l.itemId)?.baseUnit ?? "";
                return (
                  <tr key={l.itemId} className="border-t border-line">
                    <th scope="row" className="py-2 pr-3 text-left font-medium">{l.name}</th>
                    <td className="tnum py-2 pr-3 text-right">{formatQty(l.expectedMilli)} {unit}</td>
                    <td className="tnum py-2 pr-3 text-right">{formatQty(l.countedMilli)} {unit}</td>
                    <td className={`tnum py-2 text-right font-semibold ${l.diffMilli === 0 ? "text-ink-2" : "text-warn-ink"}`}>
                      {l.diffMilli === 0 ? t("noDiff") : `${formatDiff(l.diffMilli)} ${unit}`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {error && (
          <p role="alert" className={errorText}>
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnPrimary} disabled={pending} onClick={confirm}>
            {pending ? t("saving") : t("confirmCount", { n: built.lines.length })}
          </button>
          <button type="button" className={btn} disabled={pending} onClick={() => setReviewing(false)}>
            {t("back")}
          </button>
        </div>
      </section>
    );
  }

  return (
    <section aria-label={mode === "week" ? t("modeWeek") : t("modeFull")} className="flex flex-col gap-3">
      <p className="text-sm text-ink-2">{mode === "week" ? t("weekIntro") : t("fullIntro")}</p>
      {mode === "week" && canManage && (
        <div>
          <button type="button" className={btn} aria-pressed={choosing} onClick={() => setChoosing((v) => !v)}>
            {choosing ? t("chooseDone") : t("chooseItems")}
          </button>
        </div>
      )}
      {mode === "week" && choosing && (
        <ul className="flex flex-col gap-1">
          {rows.map((r) => (
            <li key={r.itemId}>
              <label className="flex min-h-11 items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  className="size-5"
                  checked={shortList.includes(r.itemId)}
                  onChange={() => toggle(r.itemId)}
                  aria-label={t("weekMark", { name: r.name })}
                />
                <span>{r.name}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {showList && visible.length === 0 && (
        <p role="status" className="rounded-lg border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-sm text-ink-2">
          {t("weekEmpty")}
        </p>
      )}
      {showList && visible.length > 0 && (
        <ul className="flex flex-col divide-y divide-line">
          {visible.map((r) => {
            const bad = built.invalid.includes(r.itemId);
            const id = `count-${mode}-${r.itemId}`;
            return (
              <li key={r.itemId} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                <div className="min-w-0 flex-1 basis-40">
                  <p className="font-medium">{r.name}</p>
                  <p className="tnum text-sm text-ink-2">{t("expected", { qty: formatQty(r.qtyMilli), unit: r.baseUnit })}</p>
                </div>
                {canManage && (
                  <div className="flex w-40 flex-col gap-1">
                    <label htmlFor={id} className="sr-only">
                      {t("countedLabel", { name: r.name, unit: r.baseUnit })}
                    </label>
                    <input
                      id={id}
                      className={bad ? fieldBad : field}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder={r.baseUnit}
                      value={entries[r.itemId] ?? ""}
                      aria-invalid={bad}
                      aria-describedby={bad ? `${id}-error` : undefined}
                      onChange={(e) => setEntries((cur) => ({ ...cur, [r.itemId]: e.target.value }))}
                    />
                    {bad && (
                      <p id={`${id}-error`} role="alert" className={errorText}>
                        {t("invalidCount")}
                      </p>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div aria-live="polite">
        {saved !== null && <p className="text-sm font-medium text-ink">{t("countSaved", { n: saved })}</p>}
        {error && (
          <p role="alert" className={errorText}>
            {error}
          </p>
        )}
      </div>
      {canManage && showList && visible.length > 0 && (
        <div>
          <button type="button" className={btnPrimary} onClick={review}>
            {t("review")}
          </button>
        </div>
      )}
    </section>
  );
}
