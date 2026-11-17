"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { formatCents } from "@/lib/catalog/money";
import { filterProducts, groupByCategory, missingOf, priceLabel, sectionLabels } from "@/lib/catalog/product-ui";
import { setProductActiveAction } from "../../actions";
import { badge, btn, errorText, field } from "./ui";

export type ProductItem = {
  id: string;
  name: string;
  categoryId: string;
  active: boolean;
  baseCents: number;
  requiredGroups: number[][];
  imageUrl: string | null;
};

/** Lista agrupada por categoría con búsqueda en el cliente e interruptor de activo. */
export default function ProductsList({
  orgId,
  products,
  categories,
  sectionNames,
}: {
  orgId: string;
  products: ProductItem[];
  categories: { id: string; name: string }[];
  sectionNames: Record<string, string>;
}) {
  const t = useTranslations("catalog.products");
  const tErr = useTranslations("catalog.errors");
  const locale = useLocale() === "en" ? "en" : "es";
  const org = useSearchParams().get("org");
  const suffix = org ? `?org=${encodeURIComponent(org)}` : "";
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const toggle = (p: ProductItem) => {
    setError(null);
    startTransition(async () => {
      const res = await setProductActiveAction(p.id, !p.active, orgId);
      if (res.ok) return;
      const names = sectionLabels(missingOf(res), sectionNames, t("unknownSection"));
      setError(
        names.length > 0
          ? t("missingPrices", { name: p.name, names: names.join(", ") })
          : tErr(catalogErrorKey(res.error)),
      );
    });
  };

  const money = (c: number) => formatCents(c, locale);
  const label = (p: ProductItem) => {
    const l = priceLabel(p.baseCents, p.requiredGroups);
    if (l.kind === "fixed") return money(l.cents);
    if (l.kind === "range") return t("priceRange", { min: money(l.min), max: money(l.max) });
    return t("noPrice");
  };

  const groups = groupByCategory(filterProducts(products, query), categories);

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <label htmlFor="product-search" className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
          {t("search")}
          <input
            id="product-search"
            type="search"
            className={field}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <Link href={`/catalog/products/new${suffix}`} className={btn}>
          {t("new")}
        </Link>
      </div>

      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}

      {products.length === 0 ? (
        <p className="text-sm opacity-80">{t("empty")}</p>
      ) : groups.length === 0 ? (
        <p className="text-sm opacity-80">{t("noResults")}</p>
      ) : (
        groups.map(({ category, products: items }) => (
          <section key={category.id} aria-labelledby={`cat-${category.id}`} className="flex flex-col gap-2">
            <h3 id={`cat-${category.id}`} className="font-semibold">
              {category.name}
            </h3>
            <ul className="flex flex-col gap-2">
              {items.map((p) => (
                <li
                  key={p.id}
                  className={`flex flex-wrap items-center gap-3 rounded-md border border-line p-3 ${p.active ? "" : "opacity-60"}`}
                >
                  {p.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.imageUrl} alt={t("photo.alt", { name: p.name })} className="h-12 w-12 rounded-md object-cover" />
                  ) : (
                    <span className="flex h-12 w-12 items-center justify-center rounded-md border border-dashed border-line text-center text-[10px] opacity-70">
                      {t("photo.none")}
                    </span>
                  )}
                  <div className="flex min-w-0 flex-1 basis-40 flex-col">
                    <Link href={`/catalog/products/${p.id}${suffix}`} className="inline-flex min-h-11 items-center break-words font-medium underline">
                      {p.name}
                    </Link>
                    <span className="text-sm">{label(p)}</span>
                  </div>
                  {!p.active && <span className={badge}>{t("inactive")}</span>}
                  <button
                    type="button"
                    className={btn}
                    disabled={pending}
                    aria-label={t(p.active ? "deactivateLabel" : "activateLabel", { name: p.name })}
                    onClick={() => toggle(p)}
                  >
                    {p.active ? t("deactivate") : t("activate")}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </section>
  );
}
