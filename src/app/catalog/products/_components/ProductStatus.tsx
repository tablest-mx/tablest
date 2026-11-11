"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { missingOf, sectionLabels } from "@/lib/catalog/product-ui";
import { setProductActiveAction } from "../../actions";
import { badge, btn, errorText } from "./ui";

/** Activar/desactivar desde el editor; al activar sin precios muestra las secciones que faltan. */
export default function ProductStatus({
  orgId,
  productId,
  name,
  active,
  sectionNames,
}: {
  orgId: string;
  productId: string;
  name: string;
  active: boolean;
  sectionNames: Record<string, string>;
}) {
  const t = useTranslations("catalog.products");
  const tErr = useTranslations("catalog.errors");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        {!active && <span className={badge}>{t("inactive")}</span>}
        <button
          type="button"
          className={btn}
          disabled={pending}
          aria-label={t(active ? "deactivateLabel" : "activateLabel", { name })}
          onClick={() => {
            setError(null);
            startTransition(async () => {
              const res = await setProductActiveAction(productId, !active, orgId);
              if (res.ok) return;
              const names = sectionLabels(missingOf(res), sectionNames, t("unknownSection"));
              setError(
                names.length > 0
                  ? t("missingPrices", { name, names: names.join(", ") })
                  : tErr(catalogErrorKey(res.error)),
              );
            });
          }}
        >
          {active ? t("deactivate") : t("activate")}
        </button>
      </div>
      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}
    </div>
  );
}
