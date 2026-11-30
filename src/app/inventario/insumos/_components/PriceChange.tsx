"use client";

import { useLocale, useTranslations } from "next-intl";
import { isRise } from "@/lib/inventory/price-change";
import { formatVariationPct } from "@/lib/inventory/item-view";

/**
 * Variación contra la cotización anterior. Una alza que llega al umbral (`riseAlertBps`, inclusivo)
 * va en alerta (color de aviso y marca `data-alert`); una alza menor y una baja son neutras. La
 * flecha y el texto dicen lo mismo que el color: nunca solo color.
 */
export default function PriceChange({ bps, riseAlertBps }: { bps: number | null; riseAlertBps: number }) {
  const t = useTranslations("inventario.items");
  const locale = useLocale() === "en" ? "en" : "es";
  if (bps === null) return null;
  if (bps === 0) return <span className="text-sm text-ink-2">{t("flat")}</span>;
  const pct = formatVariationPct(bps, locale);
  if (bps < 0) return <span className="whitespace-nowrap text-sm text-ink-2">{t("down", { pct })}</span>;
  const alert = isRise(bps, riseAlertBps);
  return (
    <span
      className={alert ? "whitespace-nowrap text-sm font-semibold text-warn-ink" : "whitespace-nowrap text-sm text-ink-2"}
      data-alert={alert ? "true" : undefined}
      title={alert ? t("riseAlert") : undefined}
    >
      {t("up", { pct })}
      {alert && <span className="sr-only"> {t("riseAlert")}</span>}
    </span>
  );
}
