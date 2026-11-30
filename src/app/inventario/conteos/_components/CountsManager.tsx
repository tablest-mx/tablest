"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { btn, btnOn } from "@/components/ui/classes";
import type { VoidedLine } from "@/lib/inventory/count-view";
import type { StockRow } from "@/lib/inventory/types";
import CountPanel from "./CountPanel";
import ReversePanel from "./ReversePanel";
import WastePanel from "./WastePanel";

type Mode = "week" | "full" | "waste" | "reverse";

/**
 * Pantalla "Conteos y mermas": conteo semanal (lista corta), conteo completo, merma y reverso de
 * una línea anulada. Mientras no exista un conteo inicial explica por qué hace falta y arranca en
 * el conteo completo. Sin `canManage` es de solo lectura (solo se ve lo calculado).
 */
export default function CountsManager({
  orgId,
  branchId,
  rows,
  hasCount,
  voided,
  canManage,
}: {
  orgId: string;
  branchId: string;
  rows: StockRow[];
  hasCount: boolean;
  voided: VoidedLine[];
  canManage: boolean;
}) {
  const t = useTranslations("inventario.counts");
  const tTop = useTranslations("inventario");
  const [mode, setMode] = useState<Mode>(hasCount ? "week" : "full");
  const modes: Mode[] = canManage ? ["week", "full", "waste", "reverse"] : ["week", "full"];
  const label: Record<Mode, string> = {
    week: t("modeWeek"),
    full: t("modeFull"),
    waste: t("modeWaste"),
    reverse: t("modeReverse"),
  };

  return (
    <section aria-labelledby="conteos-title" className="flex flex-col gap-4">
      <h2 id="conteos-title" className="text-xl font-semibold">
        {t("title")}
      </h2>
      {!canManage && (
        <p role="status" className="text-sm text-ink-2">
          {tTop("readOnly")}
        </p>
      )}
      {rows.length === 0 ? (
        <p role="status" className="rounded-lg border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-sm text-ink-2">
          {t("empty")}
        </p>
      ) : (
        <>
          {!hasCount && (
            <aside aria-labelledby="initial-title" className="flex flex-col gap-2 rounded-xl border border-accent bg-surface-2 p-4">
              <h3 id="initial-title" className="text-base font-semibold">
                {t("initialTitle")}
              </h3>
              <p className="text-sm">{t("initialBody")}</p>
              <ol className="list-decimal pl-5 text-sm text-ink-2">
                <li>{t("initialStep1")}</li>
                <li>{t("initialStep2")}</li>
                <li>{t("initialStep3")}</li>
              </ol>
              {canManage && mode !== "full" && (
                <div>
                  <button type="button" className={btn} onClick={() => setMode("full")}>
                    {t("initialStart")}
                  </button>
                </div>
              )}
            </aside>
          )}
          <div role="group" aria-label={t("modesLabel")} className="flex flex-wrap gap-2">
            {modes.map((m) => (
              <button key={m} type="button" className={mode === m ? btnOn : btn} aria-pressed={mode === m} onClick={() => setMode(m)}>
                {label[m]}
              </button>
            ))}
          </div>
          {(mode === "week" || mode === "full") && (
            <CountPanel key={mode} mode={mode} rows={rows} orgId={orgId} branchId={branchId} canManage={canManage} />
          )}
          {mode === "waste" && canManage && <WastePanel rows={rows} orgId={orgId} branchId={branchId} />}
          {mode === "reverse" && canManage && <ReversePanel voided={voided} orgId={orgId} branchId={branchId} />}
        </>
      )}
    </section>
  );
}
