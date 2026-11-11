"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { copySectionPricesAction } from "../../actions";
import { btn, errorText, field } from "./ui";

/** Copia los precios por sección de otro producto a este (mezcla: conserva los que el otro no tiene). */
export default function CopyPrices({
  orgId,
  productId,
  others,
}: {
  orgId: string;
  productId: string;
  others: { id: string; name: string }[];
}) {
  const t = useTranslations("catalog.products.copy");
  const tErr = useTranslations("catalog.errors");
  const [from, setFrom] = useState("");
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (others.length === 0) return <p className="text-sm opacity-80">{t("none")}</p>;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-3">
        <label htmlFor="copy-from" className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
          {t("from")}
          <select id="copy-from" className={field} value={from} onChange={(e) => setFrom(e.target.value)}>
            <option value="">{t("choose")}</option>
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={btn}
          disabled={pending || from === ""}
          onClick={() => {
            setError(null);
            setCount(null);
            startTransition(async () => {
              const res = await copySectionPricesAction(from, productId, orgId);
              if (res.ok) setCount(res.data);
              else setError(tErr(catalogErrorKey(res.error)));
            });
          }}
        >
          {pending ? t("copying") : t("button")}
        </button>
      </div>
      {count !== null && (
        <p role="status" className="text-sm">
          {t("done", { count })}
        </p>
      )}
      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}
    </div>
  );
}
