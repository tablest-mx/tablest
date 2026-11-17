import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { isStaffAccount } from "@/lib/auth/accounts";
import { createServerClient } from "@/lib/supabase/server";
import AuthPinForm from "./AuthPinForm";

/**
 * "Mi PIN de autorización": el gerente o dueño, con su sesión de correo, se fija el
 * PIN con el que autoriza acciones sensibles en la caja. Ese PIN no sirve para entrar
 * y nunca se muestra: solo se puede fijar uno nuevo. El negocio se elige como en
 * `/staff` (`?org=`), entre los negocios donde es gerente o dueño.
 */
export default async function AuthorizationPinPage({
  searchParams,
}: PageProps<"/settings/authorization-pin">) {
  const t = await getTranslations("settings.authPin");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const staff = isStaffAccount(auth.user);

  const { data: own } = await supabase
    .from("memberships")
    .select("org_id")
    .eq("user_id", auth.user.id)
    .eq("active", true)
    .in("role", ["owner", "manager"]);
  const orgIds = (own ?? []).map((m) => m.org_id as string);
  let orgs: { id: string; name: string }[] = [];
  if (orgIds.length > 0) {
    const { data } = await supabase.from("orgs").select("id, name").in("id", orgIds).order("created_at");
    orgs = (data ?? []) as { id: string; name: string }[];
  }
  const wanted = (await searchParams).org;
  const org = orgs.find((o) => o.id === wanted) ?? orgs[0];

  return (
    <main className="flex flex-1 flex-col items-center gap-6 p-8">
      <DeviceIdleLock />
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      {staff ? (
        <p role="alert">{t("staffAccount")}</p>
      ) : !org ? (
        <p role="alert">{t("noAccess")}</p>
      ) : (
        <>
          <p>{t("business", { name: org.name })}</p>
          {orgs.length > 1 && (
            <nav aria-label={t("switchBusiness")} className="flex flex-wrap gap-3 text-sm">
              {orgs.map((o) => (
                <Link
                  key={o.id}
                  href={`/settings/authorization-pin?org=${o.id}`}
                  className={o.id === org.id ? "font-semibold" : "underline"}
                >
                  {o.name}
                </Link>
              ))}
            </nav>
          )}
          <p className="max-w-sm text-center text-sm text-ink-2">{t("hint")}</p>
          <AuthPinForm key={org.id} orgId={org.id} />
        </>
      )}
      <Link href="/dashboard" className="inline-flex min-h-11 items-center text-sm underline">
        {t("back")}
      </Link>
    </main>
  );
}
