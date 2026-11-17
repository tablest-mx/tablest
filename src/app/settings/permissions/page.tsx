import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { loadPermissionMatrix } from "@/lib/auth/permissions";
import { createServerClient } from "@/lib/supabase/server";
import PermissionsGrid from "./PermissionsGrid";

/**
 * Permisos por rol de un negocio. Solo para quien tiene `settings.manage` ahí (de
 * fábrica, el dueño). Todo se lee con la sesión de quien entra (RLS); el negocio se
 * elige igual que en `/staff` (`?org=`), y solo entre los suyos. Que la pantalla
 * pinte las casillas es comodidad: quien decide cada cambio es la base.
 */
export default async function PermissionsPage({ searchParams }: PageProps<"/settings/permissions">) {
  const t = await getTranslations("settings.permissions");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const { data: orgs } = await supabase.from("orgs").select("id, name").order("created_at");
  const wanted = (await searchParams).org;
  const org = (orgs ?? []).find((o) => o.id === wanted) ?? (orgs ?? [])[0];
  const matrix = org ? await loadPermissionMatrix(supabase, org.id) : null;

  return (
    <main className="flex flex-1 flex-col items-center gap-6 p-8">
      <DeviceIdleLock />
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      {!org ? (
        <p>{t("noBusiness")}</p>
      ) : (
        <>
          <p>{t("business", { name: org.name })}</p>
          {(orgs ?? []).length > 1 && (
            <nav aria-label={t("switchBusiness")} className="flex flex-wrap gap-3 text-sm">
              {(orgs ?? []).map((o) => (
                <Link
                  key={o.id}
                  href={`/settings/permissions?org=${o.id}`}
                  className={o.id === org.id ? "font-semibold" : "underline"}
                >
                  {o.name}
                </Link>
              ))}
            </nav>
          )}
          {!matrix ? (
            <p role="alert">{t("noAccess")}</p>
          ) : (
            <>
              <p className="max-w-3xl text-sm text-ink-2">{t("hint")}</p>
              {/* `key`: al cambiar de negocio las casillas se vuelven a crear con sus datos. */}
              <PermissionsGrid
                key={org.id}
                orgId={org.id}
                permissions={matrix.permissions}
                granted={matrix.granted}
              />
            </>
          )}
        </>
      )}
      <Link href="/dashboard" className="inline-flex min-h-11 items-center text-sm underline">
        {t("back")}
      </Link>
    </main>
  );
}
