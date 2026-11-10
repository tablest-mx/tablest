import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { APP_NAME } from "@/config/app";
import { createServerClient } from "@/lib/supabase/server";

/** Inicio autenticado provisional: confirma sesión y muestra el negocio (vía RLS). */
export default async function DashboardPage() {
  const t = await getTranslations("dashboard");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/register");

  const { data: orgs } = await supabase.from("orgs").select("id, name").order("created_at");

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 p-8">
      <h1 className="text-3xl font-semibold">{t("title", { appName: APP_NAME })}</h1>
      {orgs && orgs.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {orgs.map((o) => (
            <li key={o.id}>{t("business", { name: o.name })}</li>
          ))}
        </ul>
      ) : (
        <p>
          {t("noBusiness")} <Link href="/register" className="underline">{t("registerLink")}</Link>
        </p>
      )}
    </main>
  );
}
