"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { btn, errorText, field } from "@/components/ui/classes";
import { filterProducts } from "@/lib/catalog/product-ui";
import type { TargetSet } from "@/lib/customers/program";

export type PickerChoices = {
  products: { id: string; name: string; categoryId: string; active: boolean }[];
  categories: { id: string; name: string }[];
};

const LIMIT = 8;

/**
 * Elige productos y categorías (qué suma sellos o qué se regala). Las categorías son casillas; los
 * productos se buscan por nombre y se agregan con un botón, igual en uso al selector de promociones.
 * Lo elegido que ya no existe en el catálogo se muestra para poder quitarlo.
 */
export default function TargetPicker({
  title,
  hint,
  value,
  onChange,
  choices,
  invalid,
}: {
  title: string;
  hint: string;
  value: TargetSet;
  onChange: (next: TargetSet) => void;
  choices: PickerChoices;
  invalid?: string | null;
}) {
  const t = useTranslations("clientes.picker");
  const id = useId();
  const [query, setQuery] = useState("");
  const productById = new Map(choices.products.map((p) => [p.id, p]));
  const knownCategory = new Set(choices.categories.map((c) => c.id));
  const chosen = new Set(value.products);
  const matches = filterProducts(choices.products, query).slice(0, LIMIT);
  const orphanCategories = value.categories.filter((c) => !knownCategory.has(c));

  const toggleCategory = (cid: string, on: boolean) =>
    onChange({
      ...value,
      categories: on ? [...value.categories, cid] : value.categories.filter((x) => x !== cid),
    });
  const addProduct = (pid: string) => {
    if (!chosen.has(pid)) onChange({ ...value, products: [...value.products, pid] });
  };
  const removeProduct = (pid: string) => onChange({ ...value, products: value.products.filter((x) => x !== pid) });

  return (
    <section aria-labelledby={`${id}-t`} className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4">
      <h2 id={`${id}-t`} className="text-xl font-semibold">
        {title}
      </h2>
      <p className="text-sm text-ink-2">{hint}</p>

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{t("categories")}</legend>
        {choices.categories.length === 0 && orphanCategories.length === 0 ? (
          <p className="text-sm text-ink-2">{t("noCategories")}</p>
        ) : (
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {choices.categories.map((c) => (
              <label key={c.id} htmlFor={`${id}-c-${c.id}`} className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  id={`${id}-c-${c.id}`}
                  type="checkbox"
                  className="h-5 w-5"
                  checked={value.categories.includes(c.id)}
                  onChange={(e) => toggleCategory(c.id, e.target.checked)}
                />
                <span className="break-words">{c.name}</span>
              </label>
            ))}
            {orphanCategories.map((c) => (
              <span key={c} className="flex min-h-11 items-center gap-2 text-sm">
                {t("unknown")}
                <button type="button" className={btn} onClick={() => toggleCategory(c, false)}>
                  {t("remove")}
                </button>
              </span>
            ))}
          </div>
        )}
      </fieldset>

      <div className="flex flex-col gap-2">
        <label htmlFor={`${id}-q`} className="flex flex-col gap-1 text-sm font-medium">
          {t("search")}
          <input id={`${id}-q`} type="search" className={`${field} font-normal`} value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        {choices.products.length === 0 ? (
          <p className="text-sm text-ink-2">{t("noProducts")}</p>
        ) : matches.length === 0 ? (
          <p className="text-sm text-ink-2">{t("noResults")}</p>
        ) : (
          <ul className="flex flex-wrap gap-2" aria-label={t("results")}>
            {matches.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className={btn}
                  aria-label={t("addLabel", { name: p.name })}
                  disabled={chosen.has(p.id)}
                  onClick={() => addProduct(p.id)}
                >
                  {t("add", { name: p.name })}
                  {!p.active && ` ${t("inactive")}`}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">
          {t("chosen")} ({t("products")})
        </p>
        {value.products.length === 0 ? (
          <p className="text-sm text-ink-2">{t("none")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {value.products.map((pid) => {
              const name = productById.get(pid)?.name ?? t("unknown");
              return (
                <li key={pid} className="flex flex-wrap items-center gap-3 rounded-lg border border-line px-3 py-1">
                  <span className="min-w-0 flex-1 break-words">{name}</span>
                  <button type="button" className={btn} aria-label={t("removeLabel", { name })} onClick={() => removeProduct(pid)}>
                    {t("remove")}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {invalid && (
        <p role="alert" className={errorText}>
          {invalid}
        </p>
      )}
    </section>
  );
}
