import { getTranslations } from "next-intl/server";
import Link from "next/link";
import BusinessMark from "@/components/BusinessMark";
import CountUp from "@/components/motion/CountUp";
import Reveal from "@/components/motion/Reveal";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { APP_NAME } from "@/config/app";
import { loadShell } from "@/lib/nav/load-shell";
import { activeShell, dashboardLinks } from "@/lib/nav/shell";
import { createServerClient } from "@/lib/supabase/server";
import { formatQty } from "@/lib/inventory/units";
import { LOW_STOCK_PERMISSION, loadLowStock } from "./_lib/low-stock";
import { loadTodayFigures } from "./_lib/today";

const tile =
  "flex min-h-20 flex-col justify-center gap-1 rounded-xl border border-line bg-surface-2 p-4 text-base font-semibold text-ink";

/**
 * Inicio: resumen útil del negocio que se ve (`?org=` propio o el de por omisión). Accesos rápidos
 * por negocio (como antes del menú lateral): los del negocio activo y, de las pantallas que eligen
 * negocio, las que solo permite otro negocio de quien mira, marcadas con su nombre. Las cifras del
 * día (`REPORTS_PERMISSION` y sesión con correo) son SOLO del negocio activo. Las pantallas siguen
 * exigiendo su permiso; esto es comodidad.
 */
export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ org?: string | string[] }> }) {
  const t = await getTranslations("dashboard");
  const tAll = await getTranslations();
  const { org } = await searchParams;
  const data = await loadShell();
  const shell = activeShell(data, typeof org === "string" ? org : null);
  const { orgId, role, hasEmailSession, business } = shell;

  const admin = role === "owner" || role === "manager";
  const links = dashboardLinks(data, shell);
  const quick = links.quick;
  const extras: { href: string; label: string; business: string | null }[] = [];
  if (links.staff) extras.push({ href: links.staff.href, label: t("staffLink"), business: links.staff.business });
  if (admin && hasEmailSession) extras.push({ href: "/caja/link", label: t("linkDeviceLink"), business: null });

  const showFigures = links.showFigures;
  const db = showFigures || (orgId && hasEmailSession) ? await createServerClient() : null;
  const figures = showFigures && db ? await loadTodayFigures(db, orgId!) : null;
  const showLowStock = !!orgId && hasEmailSession && shell.permissions.includes(LOW_STOCK_PERMISSION);
  const lowStock = showLowStock && db ? await loadLowStock(db, orgId!) : null;
  const unit = (u: string) => tAll(`inventario.stock.unit.${u}`);

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 px-4 py-6">
      <DeviceIdleLock />
      <div className="flex flex-col gap-1">
        <h1 className="text-3xl font-semibold">{t("title", { appName: APP_NAME })}</h1>
        {orgId ? <BusinessMark name={business.name} logoUrl={business.logoUrl} size="lg" /> : null}
      </div>

      {!orgId ? (
        <p>
          {t("noBusiness")}{" "}
          <Link href="/register" className="inline-flex min-h-11 items-center font-semibold underline">
            {t("registerLink")}
          </Link>
        </p>
      ) : (
        <>
          {showFigures ? (
            <section aria-labelledby="today-title" className="flex flex-col gap-3">
              <h2 id="today-title" className="text-xl font-semibold">
                {figures ? t("todayTitle", { branch: figures.branchName }) : t("todayTitleShort")}
              </h2>
              {figures ? (
                <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-line bg-surface-2 p-4">
                    <dt className="text-sm text-ink-2">{t("todaySales")}</dt>
                    <dd className="text-2xl font-semibold text-ink">
                      <CountUp value={figures.salesCents} kind="money" />
                    </dd>
                  </div>
                  <div className="rounded-xl border border-line bg-surface-2 p-4">
                    <dt className="text-sm text-ink-2">{t("todayOrders")}</dt>
                    <dd className="text-2xl font-semibold text-ink">
                      <CountUp value={figures.ordersCount} kind="count" />
                    </dd>
                  </div>
                  <div className="rounded-xl border border-line bg-surface-2 p-4">
                    <dt className="text-sm text-ink-2">{t("openAccounts")}</dt>
                    <dd className="text-2xl font-semibold text-ink">
                      <CountUp value={figures.openAccounts} kind="count" />
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className="text-base text-ink-2">{t("figuresUnavailable")}</p>
              )}
            </section>
          ) : null}

          {lowStock && lowStock.items.length > 0 ? (
            <section aria-labelledby="low-stock-title" className="flex flex-col gap-3">
              <h2 id="low-stock-title" className="text-xl font-semibold">
                {t("lowStockTitle", { branch: lowStock.branchName })}
              </h2>
              <ul className="flex flex-col gap-2">
                {lowStock.items.map((i) => (
                  <li
                    key={i.name}
                    className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-xl border border-line bg-surface-2 p-4"
                  >
                    <span className="text-base font-semibold text-ink">
                      {i.name}
                      {i.negative ? <span className="ml-2 text-sm font-normal text-danger">{t("lowStockNegative")}</span> : null}
                    </span>
                    <span className="tnum text-sm text-ink-2">
                      {t("lowStockLeft", { qty: formatQty(i.qtyMilli), unit: unit(i.unit) })}
                      {i.buyMilli > 0 ? ` · ${t("lowStockBuy", { qty: formatQty(i.buyMilli), unit: unit(i.unit) })}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
              {lowStock.total > lowStock.items.length ? (
                <p className="text-sm text-ink-2">{t("lowStockMore", { count: lowStock.total - lowStock.items.length })}</p>
              ) : null}
              <Link
                href={`/inventario/existencias?org=${orgId}&branch=${lowStock.branchId}`}
                className="inline-flex min-h-11 items-center font-semibold underline"
              >
                {t("lowStockLink")}
              </Link>
            </section>
          ) : null}

          <section aria-labelledby="quick-title" className="flex flex-col gap-3">
            <h2 id="quick-title" className="text-xl font-semibold">
              {t("quickTitle")}
            </h2>
            {quick.length + extras.length === 0 ? (
              <p className="text-base text-ink-2">{t("noAccessYet")}</p>
            ) : (
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {quick.map((q, i) => (
                  <Reveal as="li" index={i} key={q.id}>
                    <Link href={q.href} className={tile}>
                      <span>{tAll(q.labelKey)}</span>
                      {q.business ? (
                        <span className="text-sm font-normal text-ink-2">{t("business", { name: q.business })}</span>
                      ) : null}
                    </Link>
                  </Reveal>
                ))}
                {extras.map((e) => (
                  <li key={e.href}>
                    <Link href={e.href} className={tile}>
                      <span>{e.label}</span>
                      {e.business ? (
                        <span className="text-sm font-normal text-ink-2">{t("business", { name: e.business })}</span>
                      ) : null}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  );
}
