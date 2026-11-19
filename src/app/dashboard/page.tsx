import { getTranslations } from "next-intl/server";
import Link from "next/link";
import BusinessMark from "@/components/BusinessMark";
import CountUp from "@/components/motion/CountUp";
import Reveal from "@/components/motion/Reveal";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { APP_NAME } from "@/config/app";
import { REPORTS_PERMISSION, STAFF_PERMISSION } from "@/lib/auth/nav-links";
import { loadShell } from "@/lib/nav/load-shell";
import { quickLinksFor } from "@/lib/nav/shell";
import { createServerClient } from "@/lib/supabase/server";
import { loadTodayFigures } from "./_lib/today";

const tile =
  "flex min-h-20 items-center rounded-xl border border-line bg-surface-2 p-4 text-base font-semibold text-ink";

/**
 * Inicio: resumen útil. Accesos rápidos del puesto (salen del mismo menú ya filtrado por permisos) y
 * las cifras del día (ventas de hoy, cuentas cobradas y abiertas) solo con `reports.view` y sesión
 * con correo. Las pantallas siguen exigiendo su permiso; esto es comodidad.
 */
export default async function DashboardPage() {
  const t = await getTranslations("dashboard");
  const tAll = await getTranslations();
  const shell = await loadShell();
  const { orgId, role, permissions, hasEmailSession, business } = shell;

  const admin = role === "owner" || role === "manager";
  const quick = quickLinksFor(shell.nav);
  const extras: { href: string; label: string }[] = [];
  if (orgId && admin && permissions.includes(STAFF_PERMISSION)) {
    extras.push({ href: `/staff?org=${orgId}`, label: t("staffLink") });
  }
  if (admin && hasEmailSession) extras.push({ href: "/caja/link", label: t("linkDeviceLink") });

  const showFigures = Boolean(orgId) && hasEmailSession && permissions.includes(REPORTS_PERMISSION);
  const figures = showFigures ? await loadTodayFigures(await createServerClient(), orgId!) : null;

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
                      {tAll(q.labelKey)}
                    </Link>
                  </Reveal>
                ))}
                {extras.map((e) => (
                  <li key={e.href}>
                    <Link href={e.href} className={tile}>
                      {e.label}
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
