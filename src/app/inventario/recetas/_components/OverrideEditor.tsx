"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { btn } from "@/components/ui/classes";
import { buildOverrideSave } from "@/lib/inventory/recipe-view";
import LinesEditor, { type EditorItem } from "./LinesEditor";
import SaveBar from "./SaveBar";
import { useDrafts, useRecipeSave } from "./useRecipeForm";

/**
 * Reemplazo del consumo de UNA opción para UN producto. Guardarlo sin renglones lo quita (la opción
 * vuelve a su consumo general). `initial` es lo guardado del reemplazo o, si es nuevo, el consumo
 * general de la opción como punto de partida.
 */
export default function OverrideEditor({
  orgId,
  branchId,
  productId,
  modifierId,
  optionName,
  items,
  initial,
  canManage,
}: {
  orgId: string;
  branchId: string;
  productId: string;
  modifierId: string;
  optionName: string;
  items: EditorItem[];
  initial: { itemId: string; qtyMilli: number }[];
  canManage: boolean;
}) {
  const t = useTranslations("inventario.recipes");
  const [drafts, setDrafts] = useDrafts(initial);
  const [invalid, setInvalid] = useState<string[]>([]);
  const form = useRecipeSave(orgId, branchId);
  const units = new Map(items.map((i) => [i.id, i.baseUnit]));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const built = buildOverrideSave(productId, modifierId, drafts, units);
    if (!built.ok) {
      setInvalid(built.invalidLines);
      return;
    }
    setInvalid([]);
    form.run(built.input);
  };

  return (
    <form onSubmit={submit} aria-label={t("override.for", { option: optionName })} className="flex flex-col gap-2 rounded-lg border border-line p-2">
      <h5 className="text-sm font-medium">{t("override.for", { option: optionName })}</h5>
      <LinesEditor
        id={`ovr-${productId}-${modifierId}`}
        items={items}
        drafts={drafts}
        onChange={(next) => {
          form.clear();
          setInvalid([]);
          setDrafts(next);
        }}
        withApplies={false}
        disabled={!canManage}
        invalid={invalid}
      />
      <SaveBar
        canManage={canManage}
        pending={form.pending}
        saved={form.saved}
        error={form.error}
        invalidMessage={invalid.length > 0 ? t("invalidLines") : null}
      />
      {canManage && initial.length > 0 && (
        <div>
          <button
            type="button"
            className={btn}
            disabled={form.pending}
            onClick={() => {
              setInvalid([]);
              setDrafts([]);
              form.run({ scope: "override", productId, modifierId, lines: [] });
            }}
          >
            {t("override.removeOverride")}
          </button>
        </div>
      )}
    </form>
  );
}
