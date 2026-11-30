"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { btn, fieldFixed } from "@/components/ui/classes";
import { EXTRA_COPY_BPS, buildOptionSave, linesToDrafts, scaleLines } from "@/lib/inventory/recipe-view";
import type { ConsumptionRow } from "@/lib/inventory/types";
import LinesEditor, { type EditorItem } from "./LinesEditor";
import SaveBar from "./SaveBar";
import { useDrafts, useRecipeSave } from "./useRecipeForm";

export type CopySource = { id: string; name: string };

/**
 * Consumo de UNA opción (guisado, guisado extra o complemento). En un guisado extra, el ayudante
 * "copiar de un guisado al 50 %" llena los renglones con la mitad del consumo guardado del guisado
 * elegido; el original no se toca y nada se guarda hasta pulsar Guardar.
 */
export default function OptionConsumption({
  orgId,
  branchId,
  modifierId,
  items,
  saved,
  canManage,
  copySources,
  sourceConsumption,
}: {
  orgId: string;
  branchId: string;
  modifierId: string;
  items: EditorItem[];
  saved: ConsumptionRow[];
  canManage: boolean;
  /** Guisados de los que se puede copiar; vacío = sin ayudante (no es un extra). */
  copySources: CopySource[];
  /** Consumo guardado de los guisados de origen, por opción. */
  sourceConsumption: Record<string, ConsumptionRow[]>;
}) {
  const t = useTranslations("inventario.recipes");
  const [drafts, setDrafts] = useDrafts(saved);
  const [invalid, setInvalid] = useState<string[]>([]);
  const [from, setFrom] = useState("");
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const form = useRecipeSave(orgId, branchId);
  const units = new Map(items.map((i) => [i.id, i.baseUnit]));
  const idp = `opt-${modifierId}`;

  const edit = (next: typeof drafts) => {
    form.clear();
    setCopyNote(null);
    setInvalid([]);
    setDrafts(next);
  };

  const copy = () => {
    const rows = sourceConsumption[from] ?? [];
    if (rows.length === 0) {
      setCopyNote(t("option.copyEmpty"));
      return;
    }
    form.clear();
    setInvalid([]);
    setDrafts(linesToDrafts(scaleLines(rows.map((r) => ({ itemId: r.itemId, qtyMilli: r.qtyMilli })), EXTRA_COPY_BPS)));
    setCopyNote(t("option.copied"));
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const built = buildOptionSave(modifierId, drafts, units);
    if (!built.ok) {
      setInvalid(built.invalidLines);
      return;
    }
    setInvalid([]);
    form.run(built.input);
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      {drafts.length === 0 && !canManage && <p className="text-sm text-ink-2">{t("option.empty")}</p>}
      <LinesEditor id={idp} items={items} drafts={drafts} onChange={edit} withApplies={false} disabled={!canManage} invalid={invalid} />
      {canManage && copySources.length > 0 && (
        <div className="flex flex-col gap-2 rounded-lg border border-dashed border-line-strong p-2">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label={t("option.copyFrom")}
              className={`${fieldFixed} min-w-0 flex-1 basis-40`}
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                setCopyNote(null);
              }}
            >
              <option value="">{t("option.copyChoose")}</option>
              {copySources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <button type="button" className={btn} disabled={from === ""} onClick={copy}>
              {t("option.copyButton")}
            </button>
          </div>
          <p className="text-xs text-ink-3">{t("option.copyHint")}</p>
          {copyNote && (
            <p role="status" className="text-sm">
              {copyNote}
            </p>
          )}
        </div>
      )}
      <SaveBar
        canManage={canManage}
        pending={form.pending}
        saved={form.saved}
        error={form.error}
        invalidMessage={invalid.length > 0 ? t("invalidLines") : null}
      />
    </form>
  );
}
