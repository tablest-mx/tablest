"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { field } from "@/components/ui/classes";
import { formatPct } from "@/lib/inventory/costing-view";
import { LightBadge } from "./CostTable";
import type { Light } from "@/lib/inventory/margin";

export type AffectedItem = { id: string; name: string; changedBps: number | null };
export type AffectedRow = { label: string; kind: "dish" | "extra" | "complement"; light: Light };

/**
 * "Si sube este insumo": al elegir un insumo lista los platillos, extras y complementos que lo
 * llevan, con su semáforo de hoy. Arranca en el insumo que más subió. Solo lectura.
 */
export default function AffectedByRise({ items, affected }: { items: AffectedItem[]; affected: Record<string, AffectedRow[]> }) {
  const t = useTranslations("inventario.costs.affected");
  const locale = useLocale() === "en" ? "en" : "es";
  const biggest = items.reduce<AffectedItem | null>((a, i) => ((i.changedBps ?? 0) > (a?.changedBps ?? 0) ? i : a), null);
  const [itemId, setItemId] = useState(biggest && (biggest.changedBps ?? 0) > 0 ? biggest.id : "");
  const chosen = items.find((i) => i.id === itemId) ?? null;
  const list = chosen ? (affected[chosen.id] ?? []) : [];
  return (
    <div className="flex flex-col gap-3">
      <label htmlFor="affected-item" className="flex max-w-md flex-col gap-1 text-sm">
        {t("choose")}
        <select id="affected-item" className={field} value={itemId} onChange={(e) => setItemId(e.target.value)}>
          <option value="">{t("placeholder")}</option>
          {items.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
              {i.changedBps !== null && i.changedBps > 0 ? ` (↑ ${formatPct(i.changedBps, locale)})` : ""}
            </option>
          ))}
        </select>
      </label>
      {chosen === null ? (
        <p className="text-sm text-ink-2">{t("hint")}</p>
      ) : list.length === 0 ? (
        <p role="status" className="text-sm text-ink-2">{t("none", { name: chosen.name })}</p>
      ) : (
        <div role="status" className="flex flex-col gap-2">
          <p className="text-sm font-medium">{t("count", { count: list.length, name: chosen.name })}</p>
          <ul className="flex flex-col gap-1 text-sm">
            {list.map((r, i) => (
              <li key={`${r.label}-${i}`} className="flex flex-wrap items-center gap-2">
                <span>{r.label}</span>
                <span className="text-xs text-ink-2">{t(`kind.${r.kind}`)}</span>
                <LightBadge light={r.light} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
