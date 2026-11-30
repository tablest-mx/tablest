import { useLocale, useTranslations } from "next-intl";
import { formatCents } from "@/lib/catalog/money";
import { formatDay } from "@/lib/inventory/item-view";
import type { PurchaseRow } from "@/lib/inventory/types";

/** Compras recientes de la sucursal (las últimas 20). Presentacional; vacío = mensaje, no tabla. */
export default function PurchaseHistory({ purchases }: { purchases: PurchaseRow[] }) {
  const t = useTranslations("inventario.purchases");
  const locale = useLocale() === "en" ? "en" : "es";
  return (
    <section aria-labelledby="purchase-history-title" className="flex flex-col gap-2">
      <h3 id="purchase-history-title" className="text-base font-semibold">
        {t("historyTitle")}
      </h3>
      {purchases.length === 0 ? (
        <p role="status" className="rounded-lg border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-sm text-ink-2">
          {t("historyEmpty")}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
          {purchases.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm">
              <span className="flex min-w-0 flex-col">
                <span className="font-medium">{p.supplier ?? t("noSupplier")}</span>
                <span className="text-ink-2">
                  {formatDay(p.createdAt, locale)}
                  {p.reference ? ` · ${t("refShort", { reference: p.reference })}` : ""}
                </span>
              </span>
              <span className="tnum font-semibold">{formatCents(p.totalCents, locale)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
