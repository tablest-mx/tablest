"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { btn } from "@/components/ui/classes";
import { stockText } from "@/lib/inventory/stock-screen";
import type { ShoppingRow } from "@/lib/inventory/types";

/** Lista de compras sugerida (par - existencia), copiable como texto para WhatsApp. */
export default function ShoppingList({ rows }: { rows: ShoppingRow[] }) {
  const t = useTranslations("inventario.stock");
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const text = stockText(t("shopping.heading"), rows, (u) => t(`unit.${u === "ml" || u === "pza" ? u : "g"}`));

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line p-3">
      <div>
        <h3 className="font-semibold">{t("shopping.title")}</h3>
        <p className="text-sm text-ink-2">{t("shopping.hint")}</p>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-ink-2">{t("shopping.empty")}</p>
      ) : (
        <>
          <label htmlFor="shopping-text" className="flex flex-col gap-1 text-sm">
            {t("shopping.textLabel")}
            <textarea
              id="shopping-text"
              readOnly
              rows={Math.min(rows.length + 1, 12)}
              className="min-h-11 w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-base text-ink"
              value={text}
            />
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={btn} onClick={copy}>
              {t("shopping.copy")}
            </button>
            <p aria-live="polite" className="text-sm">
              {status === "copied" ? t("shopping.copied") : status === "failed" ? t("shopping.copyFailed") : ""}
            </p>
          </div>
        </>
      )}
    </div>
  );
}
