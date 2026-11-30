"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { linesToDrafts, type LineDraft } from "@/lib/inventory/recipe-view";
import type { AppliesTo, RecipeInput } from "@/lib/inventory/types";
import { saveRecipeAction } from "../../actions";

/**
 * Borradores de líneas de un editor: arrancan de lo guardado y se rearman solos cuando llega algo
 * guardado distinto (tras `router.refresh()`), sin remontar el componente (conserva el aviso).
 */
export function useDrafts(saved: readonly { itemId: string; qtyMilli: number; appliesTo?: AppliesTo }[]) {
  const sig = saved.map((l) => `${l.itemId}|${l.appliesTo ?? ""}=${l.qtyMilli}`).join(",");
  const [drafts, setDrafts] = useState<LineDraft[]>(() => linesToDrafts(saved));
  const [seen, setSeen] = useState(sig);
  if (seen !== sig) {
    setSeen(sig);
    setDrafts(linesToDrafts(saved));
  }
  return [drafts, setDrafts] as const;
}

/** Guardado de una receta: estado de envío, aviso "Guardado" y error con llave cerrada. */
export function useRecipeSave(orgId: string, branchId: string) {
  const t = useTranslations("inventario");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = (input: RecipeInput) => {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const res = await saveRecipeAction(input, orgId, branchId);
      if (res.ok) {
        setSaved(true);
        router.refresh();
      } else {
        setError(t(`errors.${res.error}`));
      }
    });
  };
  return { pending, saved, error, run, clear: () => setSaved(false) };
}
