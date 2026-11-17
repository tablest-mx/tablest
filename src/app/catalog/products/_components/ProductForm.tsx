"use client";

import { useTranslations } from "next-intl";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { parsePesosToCents } from "@/lib/catalog/money";
import { createProductAction, updateProductAction } from "../../actions";
import { btn, errorText, field } from "./ui";

export type ProductFormInitial = {
  name: string;
  description: string;
  categoryId: string;
  taxId: string;
  priceCents: number;
  satProductKey: string;
  satUnitKey: string;
};

/** Datos básicos del producto. Sin `productId` crea (y abre el editor); con `productId` guarda cambios. */
export default function ProductForm({
  orgId,
  productId,
  initial,
  categories,
  taxes,
}: {
  orgId: string;
  productId?: string;
  initial: ProductFormInitial;
  categories: { id: string; name: string }[];
  taxes: { id: string; name: string }[];
}) {
  const t = useTranslations("catalog.products.form");
  const tErr = useTranslations("catalog.errors");
  const router = useRouter();
  const org = useSearchParams().get("org");
  const [v, setV] = useState({
    name: initial.name,
    description: initial.description,
    categoryId: initial.categoryId || categories[0]?.id || "",
    taxId: initial.taxId || taxes[0]?.id || "",
    price: (initial.priceCents / 100).toFixed(2),
    satProductKey: initial.satProductKey,
    satUnitKey: initial.satUnitKey,
  });
  const [priceError, setPriceError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => {
    setSaved(false);
    setV((p) => ({ ...p, [k]: e.target.value }));
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setSaved(false);
    setError(null);
    const cents = parsePesosToCents(v.price);
    if (cents === null) {
      setPriceError(true);
      return;
    }
    setPriceError(false);
    const body = {
      name: v.name,
      description: v.description,
      categoryId: v.categoryId,
      taxId: v.taxId,
      basePriceCents: cents,
      satProductKey: v.satProductKey,
      satUnitKey: v.satUnitKey,
    };
    startTransition(async () => {
      const res = productId
        ? await updateProductAction(productId, body, orgId)
        : await createProductAction(body, orgId);
      if (!res.ok) {
        setError(tErr(catalogErrorKey(res.error)));
        return;
      }
      if (productId) setSaved(true);
      else {
        const created = res.data as { id: string };
        router.push(`/catalog/products/${created.id}${org ? `?org=${encodeURIComponent(org)}` : ""}`);
      }
    });
  };

  const noOptions = categories.length === 0 || taxes.length === 0;

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <label htmlFor="p-name" className="flex flex-col gap-1 text-sm">
        {t("name")}
        <input id="p-name" className={field} value={v.name} maxLength={120} required onChange={set("name")} />
      </label>
      <label htmlFor="p-desc" className="flex flex-col gap-1 text-sm">
        {t("description")}
        <textarea id="p-desc" className={field} rows={2} maxLength={500} value={v.description} onChange={set("description")} />
      </label>
      <div className="flex flex-wrap gap-3">
        <label htmlFor="p-cat" className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
          {t("category")}
          <select id="p-cat" className={field} value={v.categoryId} required onChange={set("categoryId")}>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="p-tax" className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
          {t("tax")}
          <select id="p-tax" className={field} value={v.taxId} required onChange={set("taxId")}>
            {taxes.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label htmlFor="p-price" className="flex w-40 flex-col gap-1 text-sm">
        {t("price")}
        <input
          id="p-price"
          className={field}
          inputMode="decimal"
          value={v.price}
          aria-invalid={priceError}
          aria-describedby={priceError ? "p-price-error" : "p-price-hint"}
          onChange={(e) => {
            setPriceError(false);
            set("price")(e);
          }}
        />
      </label>
      <p id="p-price-hint" className="text-xs text-ink-3">
        {t("priceHint")}
      </p>
      {priceError && (
        <p id="p-price-error" role="alert" className={errorText}>
          {t("invalidPrice")}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <label htmlFor="p-sat-product" className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
          {t("satProduct")}
          <input id="p-sat-product" className={field} maxLength={20} value={v.satProductKey} onChange={set("satProductKey")} />
        </label>
        <label htmlFor="p-sat-unit" className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
          {t("satUnit")}
          <input id="p-sat-unit" className={field} maxLength={20} value={v.satUnitKey} onChange={set("satUnitKey")} />
        </label>
      </div>
      <p className="text-xs text-ink-3">{t("satHint")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending || noOptions} className={btn}>
          {pending ? t(productId ? "saving" : "creating") : t(productId ? "save" : "create")}
        </button>
        {saved && <span role="status" className="text-sm">{t("saved")}</span>}
      </div>
      {noOptions && <p className="text-sm text-ink-2">{t("needSetup")}</p>}
      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}
    </form>
  );
}
