import { useLocale, useTranslations } from "next-intl";
import { formatCents } from "@/lib/catalog/money";
import type {
  CategoryRow,
  MethodRow,
  ProductRow,
  StaffRow,
  SummaryReport,
} from "@/lib/reports/service";
import { splitTop } from "@/lib/reports/view";

/** Cuántos productos se ven de entrada; el resto, tras "Ver todos". */
export const TOP_PRODUCTS = 10;

type Item = {
  key: string;
  label: string;
  /** Líneas de detalle bajo la etiqueta (cada una en su renglón). */
  details: string[];
  /** Importe ya formateado, a la derecha. */
  value: string;
};

function ItemList({ items }: { items: Item[] }) {
  return (
    <ul className="divide-y divide-line">
      {items.map((it) => (
        <li key={it.key} className="flex min-w-0 items-start justify-between gap-3 py-3">
          <div className="min-w-0">
            <p className="break-words text-base font-medium">{it.label}</p>
            {it.details.map((d, i) => (
              <p key={i} className="tnum break-words text-sm text-ink-2">
                {d}
              </p>
            ))}
          </div>
          <p className="tnum shrink-0 text-right text-base font-semibold">{it.value}</p>
        </li>
      ))}
    </ul>
  );
}

function Block({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-1 rounded-xl bg-surface-2 p-4">
      <h2 id={id} className="text-xl font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** Por forma de pago: las tres siempre, con neto y el detalle de cobrado, propinas y reembolsos. */
export function MethodsBlock({ rows }: { rows: MethodRow[] }) {
  const t = useTranslations("reportes.methods");
  const locale = useLocale() === "en" ? "en" : "es";
  const money = (c: number) => formatCents(c, locale);
  return (
    <Block id="rep-methods" title={t("title")}>
      <ItemList
        items={rows.map((r) => ({
          key: r.method,
          label: t(r.method),
          details: [
            `${t("sales")}: ${money(r.salesCents)} · ${t("payments", { count: r.paymentsCount })}`,
            ...(r.refundsCents !== 0 ? [`${t("refunds")}: ${money(-r.refundsCents)}`] : []),
            ...(r.tipsCents !== 0 ? [`${t("tips")}: ${money(r.tipsCents)}`] : []),
          ],
          value: money(r.netSalesCents),
        }))}
      />
    </Block>
  );
}

/** En mesa y para llevar (del resumen). */
export function KindsBlock({ summary }: { summary: SummaryReport }) {
  const t = useTranslations("reportes.kinds");
  const locale = useLocale() === "en" ? "en" : "es";
  const rows = [
    { key: "dineIn", totals: summary.byKind.dineIn },
    { key: "takeout", totals: summary.byKind.takeout },
  ] as const;
  return (
    <Block id="rep-kinds" title={t("title")}>
      <ItemList
        items={rows.map((r) => ({
          key: r.key,
          label: t(r.key),
          details: [t("orders", { count: r.totals.ordersCount })],
          value: formatCents(r.totals.salesCents, locale),
        }))}
      />
    </Block>
  );
}

/** Productos más vendidos por importe: los primeros 10 y "Ver todos" para el resto. */
export function ProductsBlock({ rows }: { rows: ProductRow[] }) {
  const t = useTranslations("reportes.products");
  const locale = useLocale() === "en" ? "en" : "es";
  const toItem = (r: ProductRow): Item => ({
    key: r.productId,
    label: r.name,
    details: [`${r.categoryName ?? t("uncategorized")} · ${t("qty", { count: r.qty })}`],
    value: formatCents(r.netCents, locale),
  });
  const { top, rest } = splitTop(rows, TOP_PRODUCTS);
  return (
    <Block id="rep-products" title={t("title")}>
      <p className="text-sm text-ink-2">{t("note")}</p>
      <ItemList items={top.map(toItem)} />
      {rest.length > 0 && (
        <details className="min-w-0">
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold underline">
            {t("viewAll", { count: rest.length })}
          </summary>
          <ItemList items={rest.map(toItem)} />
        </details>
      )}
    </Block>
  );
}

export function CategoriesBlock({ rows }: { rows: CategoryRow[] }) {
  const t = useTranslations("reportes");
  const locale = useLocale() === "en" ? "en" : "es";
  return (
    <Block id="rep-categories" title={t("categories.title")}>
      <p className="text-sm text-ink-2">{t("categories.note")}</p>
      <ItemList
        items={rows.map((r) => ({
          key: r.categoryId ?? "none",
          label: r.name ?? t("products.uncategorized"),
          details: [t("categories.qty", { count: r.qty })],
          value: formatCents(r.netCents, locale),
        }))}
      />
    </Block>
  );
}

/** Por empleado: quién abrió y quién cobró las cuentas del periodo, y los premios que canjeó. */
export function StaffBlock({ rows }: { rows: StaffRow[] }) {
  const t = useTranslations("reportes.staff");
  const tRoles = useTranslations("common.roles");
  const locale = useLocale() === "en" ? "en" : "es";
  const money = (c: number) => formatCents(c, locale);
  const role = (r: string) => (["owner", "manager", "cashier", "waiter", "cook"].includes(r) ? tRoles(r as "owner") : r);
  return (
    <Block id="rep-staff" title={t("title")}>
      <ItemList
        items={rows.map((r) => ({
          key: r.membershipId,
          label: `${r.displayName} (${role(r.role)})`,
          details: [
            `${t("closed")}: ${t("accounts", { count: r.closedCount })} · ${money(r.closedSalesCents)}`,
            `${t("opened")}: ${t("accounts", { count: r.openedCount })} · ${money(r.openedSalesCents)}`,
            ...(r.closedTipsCents !== 0 ? [t("tips", { amount: money(r.closedTipsCents) })] : []),
            ...(r.rewardsCount > 0 ? [t("rewards", { count: r.rewardsCount, amount: money(r.rewardsCents) })] : []),
          ],
          value: money(r.closedSalesCents),
        }))}
      />
    </Block>
  );
}
