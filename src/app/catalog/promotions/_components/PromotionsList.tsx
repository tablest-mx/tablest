"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { describePromotion } from "@/lib/catalog/promo-form";
import type { PromotionWithTargets } from "@/lib/catalog/service-promotions";
import { setPromotionActiveAction } from "../../actions";
import { badge, btn, errorText } from "../../products/_components/ui";

const SHOWN_TARGETS = 3;

/** Lista de promociones: regla, objetivos, interruptor de activo. Las inactivas van atenuadas. */
export default function PromotionsList({
  orgId,
  promotions,
  productNames,
  sectionNames,
}: {
  orgId: string;
  promotions: PromotionWithTargets[];
  productNames: Record<string, string>;
  sectionNames: Record<string, string>;
}) {
  const t = useTranslations("catalog.promotions");
  const tErr = useTranslations("catalog.errors");
  const tSec = useTranslations("catalog.products");
  const locale = useLocale() === "en" ? "en" : "es";
  const org = useSearchParams().get("org");
  const suffix = org ? `?org=${encodeURIComponent(org)}` : "";
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const toggle = (p: PromotionWithTargets) => {
    setError(null);
    startTransition(async () => {
      const res = await setPromotionActiveAction(p.id, !p.active, orgId);
      if (!res.ok) setError(tErr(catalogErrorKey(res.error)));
    });
  };

  const targetsOf = (p: PromotionWithTargets) => {
    if (p.targets.length === 0) return t("noTargets");
    const names = p.targets.map((x) => {
      const name = productNames[x.product_id] ?? t("unknownProduct");
      return x.section_id ? `${name} (${sectionNames[x.section_id] ?? tSec("unknownSection")})` : name;
    });
    const rest = names.length - SHOWN_TARGETS;
    return rest > 0
      ? t("targetsMore", { names: names.slice(0, SHOWN_TARGETS).join(", "), count: rest })
      : t("targets", { names: names.join(", ") });
  };

  return (
    <section className="flex flex-col gap-4">
      <div>
        <Link href={`/catalog/promotions/new${suffix}`} className={`${btn} inline-block`}>
          {t("new")}
        </Link>
      </div>

      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}

      {promotions.length === 0 ? (
        <p className="text-sm opacity-80">{t("empty")}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {promotions.map((p) => (
            <li
              key={p.id}
              className={`flex flex-wrap items-center gap-3 rounded-xl border border-line p-3 ${p.active ? "" : "opacity-60"}`}
            >
              <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
                <Link href={`/catalog/promotions/${p.id}${suffix}`} className="inline-flex min-h-11 items-center break-words font-medium underline">
                  {p.name}
                </Link>
                <span className="text-sm">{describePromotion(p, locale)}</span>
                <span className="break-words text-xs opacity-80">{targetsOf(p)}</span>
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
      )}
    </section>
  );
}
