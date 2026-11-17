"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { buildPriceGrid, gridToPayload, type GridPrice, type GridSection } from "@/lib/catalog/product-ui";
import { setSectionPricesAction } from "../../actions";
import { btn, errorText, fieldFixed } from "./ui";

/** Cuadrícula de precios de un grupo con secciones: una fila y una casilla por sección. */
export default function PriceGrid({
  orgId,
  productId,
  groupId,
  groupName,
  sections,
  prices,
}: {
  orgId: string;
  productId: string;
  groupId: string;
  groupName: string;
  sections: GridSection[];
  prices: GridPrice[];
}) {
  const t = useTranslations("catalog.products.grid");
  const tErr = useTranslations("catalog.errors");
  const [rows, setRows] = useState(() => buildPriceGrid(sections, prices));
  // Al llegar precios guardados nuevos se reconstruye la cuadrícula sin remontar (conserva el aviso y el foco).
  const sig = [...sections.map((s) => `${s.id}:${s.name}:${s.sort_order}`), ...prices.map((p) => `${p.section_id}=${p.price_cents}`)].join("|");
  const [seen, setSeen] = useState(sig);
  if (seen !== sig) {
    setSeen(sig);
    setRows(buildPriceGrid(sections, prices));
  }
  const [invalid, setInvalid] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaved(false);
    const payload = gridToPayload(rows);
    if (!payload.ok) {
      setInvalid(payload.invalid);
      return;
    }
    setInvalid([]);
    if (payload.prices.length === 0) {
      setError(t("nothing"));
      return;
    }
    startTransition(async () => {
      const res = await setSectionPricesAction(productId, payload.prices, orgId);
      if (res.ok) setSaved(true);
      else setError(tErr(catalogErrorKey(res.error)));
    });
  };

  const gid = `grid-${groupId}`;
  const invalidNames = rows.filter((r) => invalid.includes(r.sectionId)).map((r) => r.name);

  return (
    <form onSubmit={save} aria-labelledby={`${gid}-title`} className="flex flex-col gap-2 rounded-xl border border-line p-3">
      <h4 id={`${gid}-title`} className="font-medium">
        {t("title", { group: groupName })}
      </h4>
      {rows.map((r) => (
        <label key={r.sectionId} htmlFor={`${gid}-${r.sectionId}`} className="flex flex-wrap items-center gap-3 text-sm">
          <span className="min-w-0 flex-1 basis-32 break-words">{r.name}</span>
          <input
            id={`${gid}-${r.sectionId}`}
            className={`${fieldFixed} w-32`}
            inputMode="decimal"
            placeholder={t("placeholder")}
            aria-label={t("cell", { section: r.name, group: groupName })}
            aria-invalid={invalid.includes(r.sectionId)}
            value={r.text}
            onChange={(e) => {
              setSaved(false);
              setInvalid((p) => p.filter((x) => x !== r.sectionId));
              setRows((p) => p.map((x) => (x.sectionId === r.sectionId ? { ...x, text: e.target.value } : x)));
            }}
          />
        </label>
      ))}
      <p className="text-xs text-ink-3">{t("hint")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={btn}>
          {pending ? t("saving") : t("save")}
        </button>
        {saved && <span role="status" className="text-sm">{t("saved")}</span>}
      </div>
      {invalidNames.length > 0 && (
        <p role="alert" className={errorText}>
          {t("invalid", { names: invalidNames.join(", ") })}
        </p>
      )}
      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}
    </form>
  );
}
