import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import BusinessMark from "@/components/BusinessMark";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import PlatformFooter from "@/components/PlatformFooter";
import { APP_NAME } from "@/config/app";
import { isStaffAccount } from "@/lib/auth/accounts";
import {
  canSeeReportsLink,
  canSeeStaffLink,
  canSeeTeamLink,
  canSeeTipsLink,
  CLOCK_VIEW_PERMISSION,
  REPORTS_PERMISSION,
  SETTINGS_PERMISSION,
  STAFF_PERMISSION,
} from "@/lib/auth/nav-links";
import { getBusinessProfile } from "@/lib/branding/service";
import { canSeeCatalog, CATALOG_PERMISSION } from "@/lib/catalog/access";
import { createServerClient } from "@/lib/supabase/server";
import { logoutAction } from "../login/actions";

/** Inicio autenticado provisional: confirma sesión y muestra el negocio (vía RLS). */
export default async function DashboardPage() {
  const t = await getTranslations("dashboard");
  const tCommon = await getTranslations("common");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const { data: orgs } = await supabase.from("orgs").select("id, name").order("created_at");
  const hasOrg = Boolean(orgs && orgs.length > 0);
  // Nombre comercial y logo de cada negocio; si no se pueden leer, queda el nombre del negocio.
  const profiles = await Promise.all(
    (orgs ?? []).map((o) => getBusinessProfile({ db: supabase, orgId: o.id }).catch(() => null)),
  );
  // Enlace a Catálogo solo con `catalog.manage` en algún negocio propio (comodidad: las acciones lo exigen).
  const perms = await Promise.all(
    (orgs ?? []).map((o) => supabase.rpc("has_permission", { p_org: o.id, p_key: CATALOG_PERMISSION })),
  );
  const catalogOrg = (orgs ?? []).find((_, i) =>
    canSeeCatalog(perms[i]?.data === true ? [CATALOG_PERMISSION] : []),
  );
  // Igual con Empleados: solo con `staff.manage` en algún negocio propio (la pantalla lo exige de nuevo).
  const staffPerms = await Promise.all(
    (orgs ?? []).map((o) => supabase.rpc("has_permission", { p_org: o.id, p_key: STAFF_PERMISSION })),
  );
  const staffOrg = (orgs ?? []).find((_, i) =>
    canSeeStaffLink(staffPerms[i]?.data === true ? [STAFF_PERMISSION] : []),
  );

  // Y con Propinas: solo con `settings.manage` (la pantalla y la base lo exigen de nuevo).
  const settingsPerms = await Promise.all(
    (orgs ?? []).map((o) => supabase.rpc("has_permission", { p_org: o.id, p_key: SETTINGS_PERMISSION })),
  );
  const showTips = settingsPerms.some((r) =>
    canSeeTipsLink(r.data === true ? [SETTINGS_PERMISSION] : []),
  );

  // Y con Equipo (presentes y checadas): solo con `clock.view` (las pantallas y la base lo exigen de nuevo).
  const clockPerms = await Promise.all(
    (orgs ?? []).map((o) => supabase.rpc("has_permission", { p_org: o.id, p_key: CLOCK_VIEW_PERMISSION })),
  );
  const showTeam = clockPerms.some((r) => canSeeTeamLink(r.data === true ? [CLOCK_VIEW_PERMISSION] : []));

  // Y con la pantalla de cocina: solo con `kitchen.manage` en algún negocio propio (la pantalla y la base lo exigen de nuevo).
  const kitchenPerms = await Promise.all(
    (orgs ?? []).map((o) => supabase.rpc("has_permission", { p_org: o.id, p_key: "kitchen.manage" })),
  );
  const kitchenOrg = (orgs ?? []).find((_, i) => kitchenPerms[i]?.data === true);

  // Y con Reportes de ventas: solo con `reports.view` (la pantalla y la base lo exigen de nuevo).
  const reportsPerms = await Promise.all(
    (orgs ?? []).map((o) => supabase.rpc("has_permission", { p_org: o.id, p_key: REPORTS_PERMISSION })),
  );
  const reportsOrg = (orgs ?? []).find((_, i) =>
    canSeeReportsLink(reportsPerms[i]?.data === true ? [REPORTS_PERMISSION] : []),
  );

  return (
    <>
    <main className="flex flex-1 flex-col items-center justify-center gap-5 p-4 sm:p-8">
      <DeviceIdleLock />
      <h1 className="text-3xl font-semibold">{t("title", { appName: APP_NAME })}</h1>
      {hasOrg ? (
        <ul className="flex flex-col gap-1">
          {orgs!.map((o, i) => (
            <li key={o.id} className="flex justify-center">
              <BusinessMark
                name={profiles[i]?.ok ? profiles[i].data.displayName : o.name}
                logoUrl={profiles[i]?.ok ? profiles[i].data.logoUrl : null}
                size="lg"
              />
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {t("noBusiness")} <Link href="/register" className="inline-flex min-h-11 items-center font-semibold underline">{t("registerLink")}</Link>
        </p>
      )}
      {hasOrg && (
        <nav className="grid w-full max-w-2xl grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {staffOrg && (
            <Link href={`/staff?org=${staffOrg.id}`} className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
              {t("staffLink")}
            </Link>
          )}
          {showTeam && (
            <Link href="/equipo" className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
              {t("teamLink")}
            </Link>
          )}
          <Link href="/caja" className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
            {t("registerScreenLink")}
          </Link>
          {kitchenOrg && (
            <Link href={`/cocina?org=${kitchenOrg.id}`} className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
              {t("kitchenLink")}
            </Link>
          )}
          {reportsOrg && !isStaffAccount(auth.user) && (
            <Link href={`/reportes?org=${reportsOrg.id}`} className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
              {t("reportsLink")}
            </Link>
          )}
          {catalogOrg && (
            <Link href={`/catalog?org=${catalogOrg.id}`} className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
              {t("catalogLink")}
            </Link>
          )}
          {!isStaffAccount(auth.user) && (
            <>
              <Link href="/caja/link" className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
                {t("linkDeviceLink")}
              </Link>
              <Link href="/dispositivos" className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
                {t("devicesLink")}
              </Link>
              <Link href="/settings/negocio" className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
                {t("businessLink")}
              </Link>
              <Link href="/settings/impresion" className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
                {t("printLink")}
              </Link>
              <Link href="/settings/cocina" className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
                {t("kitchenSettingsLink")}
              </Link>
              <Link href="/settings/permissions"className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
                {t("permissionsLink")}
              </Link>
              {showTips && (
                <Link href="/settings/tips" className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
                  {t("tipsLink")}
                </Link>
              )}
              <Link href="/settings/authorization-pin" className="flex min-h-20 items-center rounded-xl bg-surface-2 p-4 text-base font-semibold text-ink">
                {t("authPinLink")}
              </Link>
            </>
          )}
        </nav>
      )}
      <form action={logoutAction}>
        <button type="submit" className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface-2 px-4 text-sm font-semibold text-ink">
          {tCommon("logout")}
        </button>
      </form>
    </main>
      <PlatformFooter />
    </>
  );
}
