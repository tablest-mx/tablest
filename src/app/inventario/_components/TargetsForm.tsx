"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition, type FormEvent } from "react";
import { btnPrimary, errorText, field, fieldBad } from "@/components/ui/classes";
import { bpsToPercentText, parsePercentToBps } from "@/lib/inventory/costing-view";
import { saveTargetsAction } from "../actions";

export type TargetProduct = { id: string; name: string; targetBps: number | null };

/**
 * Metas de costo (% máximo del precio sin IVA): una general, una por producto (vacía = usa la
 * general) y el umbral de alza de un insumo. Sin `inventory.manage` es de solo lectura.
 */
export default function TargetsForm({
  orgId,
  branchId,
  canManage,
  generalBps,
  riseAlertBps,
  products,
}: {
  orgId: string;
  branchId: string;
  canManage: boolean;
  generalBps: number | null;
  riseAlertBps: number;
  products: TargetProduct[];
}) {
  const t = useTranslations("inventario.costs.targets");
  const tErr = useTranslations("inventario.errors");
  const router = useRouter();
  const [general, setGeneral] = useState(generalBps === null ? "" : bpsToPercentText(generalBps));
  const [rise, setRise] = useState(bpsToPercentText(riseAlertBps));
  const [per, setPer] = useState<Record<string, string>>(() =>
    Object.fromEntries(products.map((p) => [p.id, p.targetBps === null ? "" : bpsToPercentText(p.targetBps)])),
  );
  const [bad, setBad] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setError(null);
    setSaved(false);
    const invalid = new Set<string>();
    const g = general.trim() === "" ? null : parsePercentToBps(general);
    if (general.trim() !== "" && g === null) invalid.add("general");
    const r = parsePercentToBps(rise);
    if (r === null) invalid.add("rise");
    const byProduct: Record<string, number | null> = {};
    for (const p of products) {
      const text = per[p.id] ?? "";
      const bps = text.trim() === "" ? null : parsePercentToBps(text);
      if (text.trim() !== "" && bps === null) {
        invalid.add(p.id);
        continue;
      }
      if (bps !== p.targetBps) byProduct[p.id] = bps;
    }
    setBad(invalid);
    if (invalid.size > 0 || r === null) {
      setError(t("invalid"));
      return;
    }
    startTransition(async () => {
      const res = await saveTargetsAction({ generalBps: g, riseAlertBps: r, byProduct }, orgId, branchId);
      if (res.ok) {
        setSaved(true);
        router.refresh();
      } else setError(tErr(res.error));
    });
  };

  const input = (id: string, value: string, onChange: (v: string) => void, label: string, placeholder?: string) => (
    <label key={id} htmlFor={`target-${id}`} className="flex min-w-0 flex-col gap-1 text-sm">
      {label}
      <span className="flex items-center gap-2">
        <input
          id={`target-${id}`}
          inputMode="decimal"
          className={`${bad.has(id) ? fieldBad : field} tnum w-44 max-w-full text-right`}
          value={value}
          placeholder={placeholder}
          readOnly={!canManage}
          aria-invalid={bad.has(id) || undefined}
          onChange={(e) => onChange(e.target.value)}
        />
        <span aria-hidden="true">%</span>
      </span>
    </label>
  );

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <div className="flex flex-wrap gap-x-6 gap-y-3">
        {input("general", general, setGeneral, t("general"), t("none"))}
        {input("rise", rise, setRise, t("rise"))}
      </div>
      <p className="text-xs text-ink-2">{t("hint")}</p>
      {products.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">{t("perProduct")}</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            {products.map((p) => input(p.id, per[p.id] ?? "", (v) => setPer((s) => ({ ...s, [p.id]: v })), p.name, t("useGeneral")))}
          </div>
        </fieldset>
      )}
      {canManage ? (
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className={btnPrimary} disabled={pending}>
            {pending ? t("saving") : t("save")}
          </button>
          {saved && (
            <span role="status" className="text-sm text-accent">
              {t("saved")}
            </span>
          )}
        </div>
      ) : (
        <p className="text-sm text-ink-2">{t("readOnly")}</p>
      )}
      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}
    </form>
  );
}
