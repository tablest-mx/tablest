import { useLocale, useTranslations } from "next-intl";
import { badge, moneyText } from "@/components/ui/classes";
import { formatCents } from "@/lib/catalog/money";
import { ccToCents, formatPct, type CostRow } from "@/lib/inventory/costing-view";
import type { Light } from "@/lib/inventory/margin";

const LIGHT_CLASS: Record<Light, string> = {
  green: "bg-success-bg text-accent",
  amber: "bg-due-bg text-warn-ink",
  red: "bg-danger-bg text-danger",
  none: "text-ink-3",
};

/** Etiqueta con TEXTO (no solo color) del semáforo. */
export function LightBadge({ light }: { light: Light }) {
  const t = useTranslations("inventario.costs.light");
  return <span className={`${badge} ${LIGHT_CLASS[light]} whitespace-nowrap font-semibold`}>{t(light)}</span>;
}

/**
 * Tabla de costos de UN tipo de fila (platillos, extras o complementos): costo de hoy, precio,
 * margen en $ y %, y semáforo. Una fila incompleta (insumo sin costo o sin receta) no muestra
 * costo, margen ni semáforo. Solo lectura: nunca cambia precios.
 */
export default function CostTable({ rows, kind }: { rows: CostRow[]; kind: "dish" | "extra" | "complement" }) {
  const t = useTranslations("inventario.costs.table");
  const locale = useLocale() === "en" ? "en" : "es";
  const body = rows.filter((r) => r.kind === kind);
  if (body.length === 0) return <p className="text-sm text-ink-2">{t("noRows")}</p>;
  const dash = <span aria-label={t("noValue")}>—</span>;
  return (
    <>
    <ul aria-label={t(`caption.${kind}`)} className="flex flex-col gap-2 md:hidden">
      {body.map((r) => (
        <li key={`${r.productId}:${r.guisadoId ?? "-"}:${r.sectionId ?? "-"}`} className="flex flex-col gap-1 rounded-xl border border-line p-3 text-sm">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="break-words font-medium">{r.productName}</p>
              <p className="break-words text-ink-2">
                {r.guisadoName ?? t("noOption")}
                {r.sectionName ? ` · ${r.sectionName}` : null}
              </p>
            </div>
            <LightBadge light={r.light} />
          </div>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
            <dt className="text-ink-2">{t("price")}</dt>
            <dd className={`${moneyText} text-right`}>{r.priceCents > 0 ? formatCents(r.priceCents, locale) : <span className="text-ink-2">{t("noPrice")}</span>}</dd>
            <dt className="text-ink-2">{t("cost")}</dt>
            <dd className={`${moneyText} text-right`}>
              {r.costCc === null ? (
                <span className="font-medium text-warn-ink">{r.noRecipe ? t("noRecipe") : t("incomplete")}</span>
              ) : (
                formatCents(ccToCents(r.costCc), locale)
              )}
            </dd>
            <dt className="text-ink-2">{t("margin")}</dt>
            <dd className={`${moneyText} text-right ${r.marginCents !== null && r.marginCents < 0 ? "font-semibold text-danger" : ""}`}>
              {r.marginCents === null ? dash : formatCents(r.marginCents, locale)}
            </dd>
            <dt className="text-ink-2">{t("costPct")}</dt>
            <dd className={`${moneyText} text-right`}>{r.costPctBps === null ? dash : formatPct(r.costPctBps, locale)}</dd>
          </dl>
        </li>
      ))}
    </ul>
    <div className="hidden overflow-x-auto rounded-xl border border-line md:block">
      <table className="w-full min-w-[40rem] border-collapse text-left text-sm">
        <caption className="sr-only">{t(`caption.${kind}`)}</caption>
        <thead>
          <tr className="border-b border-line text-ink-2">
            <th scope="col" className="px-3 py-2 font-medium">
              {t("product")}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {kind === "dish" ? t("guisado") : t("option")}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              {t("price")}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              {t("cost")}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              {t("margin")}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              {t("costPct")}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {t("light")}
            </th>
          </tr>
        </thead>
        <tbody>
          {body.map((r) => (
            <tr key={`${r.productId}:${r.guisadoId ?? "-"}:${r.sectionId ?? "-"}`} className="border-b border-line last:border-b-0">
              <th scope="row" className="px-3 py-2 font-medium">
                {r.productName}
              </th>
              <td className="px-3 py-2">
                {r.guisadoName ?? t("noOption")}
                {r.sectionName ? <span className="text-ink-2"> · {r.sectionName}</span> : null}
              </td>
              <td className={`${moneyText} px-3 py-2 text-right`}>{r.priceCents > 0 ? formatCents(r.priceCents, locale) : <span className="text-ink-2">{t("noPrice")}</span>}</td>
              <td className={`${moneyText} px-3 py-2 text-right`}>
                {r.costCc === null ? (
                  <span className="font-medium text-warn-ink">{r.noRecipe ? t("noRecipe") : t("incomplete")}</span>
                ) : (
                  formatCents(ccToCents(r.costCc), locale)
                )}
              </td>
              <td className={`${moneyText} px-3 py-2 text-right ${r.marginCents !== null && r.marginCents < 0 ? "font-semibold text-danger" : ""}`}>
                {r.marginCents === null ? dash : formatCents(r.marginCents, locale)}
              </td>
              <td className={`${moneyText} px-3 py-2 text-right`}>{r.costPctBps === null ? dash : formatPct(r.costPctBps, locale)}</td>
              <td className="px-3 py-2">
                <LightBadge light={r.light} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}
