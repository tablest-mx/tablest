"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { btn, fieldFixed } from "@/components/ui/classes";
import { buildProductSave, percentText, type GroupRole } from "@/lib/inventory/recipe-view";
import type { ConsumptionRow, OverrideRow, PortionRow, RecipeLineRow } from "@/lib/inventory/types";
import LinesEditor, { type EditorItem } from "./LinesEditor";
import OverrideEditor from "./OverrideEditor";
import SaveBar from "./SaveBar";
import { useDrafts, useRecipeSave } from "./useRecipeForm";

export type PortionGroup = { id: string; name: string; role: GroupRole };
export type OverrideChoice = { id: string; name: string };

/**
 * Receta de UN producto: insumos base (con mesa/llevar), factor de porción de Guisado y Guisado
 * extra en % (se guarda en bps) y, aparte, los reemplazos por (producto, opción).
 */
export default function ProductRecipe({
  orgId,
  branchId,
  productId,
  items,
  lines,
  portions,
  portionGroups,
  overrides,
  overrideChoices,
  optionConsumption,
  canManage,
}: {
  orgId: string;
  branchId: string;
  productId: string;
  items: EditorItem[];
  lines: RecipeLineRow[];
  /** Factores guardados de ESTE producto (todos sus grupos). */
  portions: PortionRow[];
  /** Grupos del producto que llevan factor (Guisado y Guisado extra). */
  portionGroups: PortionGroup[];
  overrides: OverrideRow[];
  /** Opciones que el producto puede reemplazar. */
  overrideChoices: OverrideChoice[];
  /** Consumo general de cada opción (punto de partida de un reemplazo nuevo). */
  optionConsumption: Record<string, ConsumptionRow[]>;
  canManage: boolean;
}) {
  const t = useTranslations("inventario.recipes");
  const [drafts, setDrafts] = useDrafts(lines);
  const savedText = (groupId: string) => {
    const p = portions.find((x) => x.groupId === groupId);
    return p ? percentText(p.factorBps) : "100";
  };
  const portionSig = portionGroups.map((g) => `${g.id}=${savedText(g.id)}`).join(",");
  const [texts, setTexts] = useState<Record<string, string>>(() => Object.fromEntries(portionGroups.map((g) => [g.id, savedText(g.id)])));
  const [seen, setSeen] = useState(portionSig);
  if (seen !== portionSig) {
    setSeen(portionSig);
    setTexts(Object.fromEntries(portionGroups.map((g) => [g.id, savedText(g.id)])));
  }
  const [invalid, setInvalid] = useState<string[]>([]);
  const [invalidPortions, setInvalidPortions] = useState<string[]>([]);
  const [newOverride, setNewOverride] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const form = useRecipeSave(orgId, branchId);
  const units = new Map(items.map((i) => [i.id, i.baseUnit]));
  const shown = new Set(portionGroups.map((g) => g.id));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const built = buildProductSave({
      productId,
      drafts,
      units,
      portionTexts: portionGroups.map((g) => ({ groupId: g.id, text: texts[g.id] ?? "" })),
      keep: portions.filter((p) => !shown.has(p.groupId)),
    });
    if (!built.ok) {
      setInvalid(built.invalidLines);
      setInvalidPortions(built.invalidPortions);
      return;
    }
    setInvalid([]);
    setInvalidPortions([]);
    form.run(built.input);
  };

  const overrideIds = [...new Set([...overrides.map((o) => o.modifierId), ...picked])];
  const nameOf = (id: string) => overrideChoices.find((c) => c.id === id)?.name ?? id;
  const invalidGroups = portionGroups.filter((g) => invalidPortions.includes(g.id)).map((g) => g.name);
  const invalidMessage = [
    invalid.length > 0 ? t("invalidLines") : null,
    invalidGroups.length > 0 ? t("invalidPortions", { groups: invalidGroups.join(", ") }) : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <h4 className="font-medium">{t("base.title")}</h4>
        {drafts.length === 0 && <p className="text-sm text-ink-2">{t("base.empty")}</p>}
        <LinesEditor
          id={`prod-${productId}`}
          items={items}
          drafts={drafts}
          onChange={(next) => {
            form.clear();
            setInvalid([]);
            setDrafts(next);
          }}
          withApplies
          disabled={!canManage}
          invalid={invalid}
        />
        {portionGroups.length > 0 && (
          <fieldset className="flex flex-col gap-2 rounded-lg border border-line p-3">
            <legend className="px-1 text-sm font-medium">{t("portions.title")}</legend>
            {portionGroups.map((g) => (
              <label key={g.id} className="flex flex-wrap items-center gap-3 text-sm">
                <span className="min-w-0 flex-1 basis-32 break-words">
                  {g.name}
                  {g.name !== t(`roles.${g.role}`) && <span className="text-ink-3"> ({t(`roles.${g.role}`)})</span>}
                </span>
                <input
                  inputMode="decimal"
                  aria-label={t("portions.aria", { group: g.name })}
                  aria-invalid={invalidPortions.includes(g.id)}
                  disabled={!canManage}
                  className={`${fieldFixed} w-24 text-right`}
                  value={texts[g.id] ?? ""}
                  onChange={(e) => {
                    form.clear();
                    setInvalidPortions((p) => p.filter((x) => x !== g.id));
                    setTexts((p) => ({ ...p, [g.id]: e.target.value }));
                  }}
                />
                <span>{t("portions.suffix")}</span>
              </label>
            ))}
            <p className="text-xs text-ink-3">{t("portions.hint")}</p>
          </fieldset>
        )}
        <SaveBar canManage={canManage} pending={form.pending} saved={form.saved} error={form.error} invalidMessage={invalidMessage || null} />
      </form>

      {(overrideChoices.length > 0 || overrideIds.length > 0) && (
        <section className="flex flex-col gap-2" aria-label={t("override.title")}>
          <h4 className="font-medium">{t("override.title")}</h4>
          <p className="text-xs text-ink-3">{t("override.hint")}</p>
          {overrideIds.length === 0 && <p className="text-sm text-ink-2">{t("override.empty")}</p>}
          {overrideIds.map((modifierId) => {
            const own = overrides.filter((o) => o.modifierId === modifierId);
            const start = own.length > 0 ? own : (optionConsumption[modifierId] ?? []);
            return (
              <OverrideEditor
                key={modifierId}
                orgId={orgId}
                branchId={branchId}
                productId={productId}
                modifierId={modifierId}
                optionName={nameOf(modifierId)}
                items={items}
                initial={start.map((r) => ({ itemId: r.itemId, qtyMilli: r.qtyMilli }))}
                canManage={canManage}
              />
            );
          })}
          {canManage && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={t("override.add")}
                className={`${fieldFixed} min-w-0 flex-1 basis-40`}
                value={newOverride}
                onChange={(e) => setNewOverride(e.target.value)}
              >
                <option value="">{t("override.choose")}</option>
                {overrideChoices
                  .filter((c) => !overrideIds.includes(c.id))
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                className={btn}
                disabled={newOverride === ""}
                onClick={() => {
                  setPicked((p) => [...p, newOverride]);
                  setNewOverride("");
                }}
              >
                {t("override.start")}
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
