import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { APP_NAME } from "@/config/app";
import { isStaffAccount } from "@/lib/auth/accounts";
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

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 p-8">
      <DeviceIdleLock />
      <h1 className="text-3xl font-semibold">{t("title", { appName: APP_NAME })}</h1>
      {hasOrg ? (
        <ul className="flex flex-col gap-1">
          {orgs!.map((o) => (
            <li key={o.id}>{t("business", { name: o.name })}</li>
          ))}
        </ul>
      ) : (
        <p>
          {t("noBusiness")} <Link href="/register" className="underline">{t("registerLink")}</Link>
        </p>
      )}
      {hasOrg && (
        <nav className="flex flex-wrap justify-center gap-4 text-sm">
          <Link href="/staff" className="underline">
            {t("staffLink")}
          </Link>
          <Link href="/caja" className="underline">
            {t("registerScreenLink")}
          </Link>
          {!isStaffAccount(auth.user) && (
            <>
              <Link href="/caja/link" className="underline">
                {t("linkDeviceLink")}
              </Link>
              <Link href="/settings/permissions" className="underline">
                {t("permissionsLink")}
              </Link>
              <Link href="/settings/authorization-pin" className="underline">
                {t("authPinLink")}
              </Link>
            </>
          )}
        </nav>
      )}
      <form action={logoutAction}>
        <button type="submit" className="text-sm underline">
          {tCommon("logout")}
        </button>
      </form>
    </main>
  );
}
