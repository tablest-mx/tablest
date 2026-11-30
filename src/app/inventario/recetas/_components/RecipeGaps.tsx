import { useTranslations } from "next-intl";
import type { RecipeGapsData } from "@/lib/inventory/recipe-view";

/** Reporte de huecos: productos activos sin receta y opciones activas sin consumo. */
export default function RecipeGaps({ gaps }: { gaps: RecipeGapsData }) {
  const t = useTranslations("inventario.recipes");
  const none = gaps.products.length === 0 && gaps.options.length === 0;
  return (
    <section aria-labelledby="recipe-gaps-title" className="flex flex-col gap-3 rounded-xl bg-surface-2 p-4">
      <h3 id="recipe-gaps-title" className="text-lg font-semibold">
        {t("gaps.title")}
      </h3>
      {none ? (
        <p role="status" className="text-sm text-ink-2">
          {t("gaps.none")}
        </p>
      ) : (
        <>
          <p className="text-sm text-ink-2">{t("gaps.intro")}</p>
          {gaps.products.length > 0 && (
            <div className="flex flex-col gap-1">
              <h4 className="text-sm font-medium">{t("gaps.products", { count: gaps.products.length })}</h4>
              <ul className="flex flex-wrap gap-2">
                {gaps.products.map((p) => (
                  <li key={p.id} className="rounded-full border border-warn-ink px-3 py-1 text-sm">
                    {p.name}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {gaps.options.length > 0 && (
            <div className="flex flex-col gap-1">
              <h4 className="text-sm font-medium">{t("gaps.options", { count: gaps.options.length })}</h4>
              <ul className="flex flex-wrap gap-2">
                {gaps.options.map((o) => (
                  <li key={o.id} className="rounded-full border border-warn-ink px-3 py-1 text-sm">
                    {o.name} <span className="text-ink-3">· {t(`roles.${o.role}`)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
