import { useLocale, useTranslations } from "next-intl";
import { moneyText } from "@/components/ui/classes";
import { formatCents } from "@/lib/catalog/money";
import { ccToCents, type SectionSuggestion } from "@/lib/inventory/costing-view";

/**
 * Precio sugerido por (producto, sección) para recuperar la meta: muestra el guisado más caro y el
 * promedio ponderado, marca los guisados que ya no caben con el precio de hoy y redondea hacia
 * arriba al peso. Solo informa: nunca cambia precios.
 */
export default function SuggestedPrices({ suggestions }: { suggestions: SectionSuggestion[] }) {
  const t = useTranslations("inventario.costs.suggest");
  const locale = useLocale() === "en" ? "en" : "es";
  if (suggestions.length === 0) return <p className="text-sm text-ink-2">{t("none")}</p>;
  const money = (cents: number | null) => (cents === null ? <span className="text-ink-2">{t("noTarget")}</span> : formatCents(cents, locale));
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full min-w-[44rem] border-collapse text-left text-sm">
        <caption className="sr-only">{t("caption")}</caption>
        <thead>
          <tr className="border-b border-line text-ink-2">
            <th scope="col" className="px-3 py-2 font-medium">{t("product")}</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">{t("current")}</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">{t("worst")}</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">{t("weighted")}</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">{t("suggestedWorst")}</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">{t("suggestedWeighted")}</th>
            <th scope="col" className="px-3 py-2 font-medium">{t("notFitting")}</th>
          </tr>
        </thead>
        <tbody>
          {suggestions.map((s) => (
            <tr key={s.sectionKey} className="border-b border-line align-top last:border-b-0">
              <th scope="row" className="px-3 py-2 font-medium">
                {s.productName}
                {s.sectionName ? <span className="font-normal text-ink-2"> · {s.sectionName}</span> : null}
              </th>
              <td className={`${moneyText} px-3 py-2 text-right`}>{s.priceCents > 0 ? formatCents(s.priceCents, locale) : <span className="text-ink-2">{t("noPrice")}</span>}</td>
              <td className={`${moneyText} px-3 py-2 text-right`}>
                {formatCents(ccToCents(s.worstCostCc), locale)}
                {s.worstGuisadoName ? <span className="block text-xs text-ink-2">{s.worstGuisadoName}</span> : null}
              </td>
              <td className={`${moneyText} px-3 py-2 text-right`}>
                {formatCents(ccToCents(s.weightedCostCc), locale)}
                <span className="block text-xs text-ink-2">{s.usesSimpleAverage ? t("simpleAverage") : t("byVolume")}</span>
              </td>
              <td className={`${moneyText} px-3 py-2 text-right font-semibold`}>{money(s.suggestedPriceCents)}</td>
              <td className={`${moneyText} px-3 py-2 text-right`}>{money(s.suggestedWeightedCents)}</td>
              <td className="px-3 py-2">
                {s.notFitting.length > 0 ? <span className="font-medium text-warn-ink">{s.notFitting.join(", ")}</span> : <span className="text-ink-2">{t("allFit")}</span>}
                {s.incompleteCount > 0 ? <span className="block text-xs text-ink-2">{t("incompleteSome", { count: s.incompleteCount })}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
