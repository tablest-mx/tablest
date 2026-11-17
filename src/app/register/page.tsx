import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { APP_NAME } from "@/config/app";
import LocaleToggle from "@/components/LocaleToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { redirect } from "next/navigation";
import { isStaffAccount } from "@/lib/auth/accounts";
import { createServerClient } from "@/lib/supabase/server";
import RegisterForm from "./RegisterForm";

export default async function RegisterPage() {
  const t = await getTranslations("register");
  const tCommon = await getTranslations("common");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  let orgOnly = false;
  if (auth.user) {
    // Una cuenta interna de empleado no registra negocios (la base también lo impide).
    if (isStaffAccount(auth.user)) redirect("/caja");
    const { data: orgs } = await supabase.from("orgs").select("id").limit(1);
    if (orgs && orgs.length > 0) redirect("/dashboard");
    orgOnly = true; // sesión sin negocio: solo falta crearlo
  }

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 p-8">
      <h1 className="text-3xl font-semibold">{t("title", { appName: APP_NAME })}</h1>
      {orgOnly && <p>{t("orgOnlyHint")}</p>}
      <RegisterForm orgOnly={orgOnly} />
      {!orgOnly && (
        <p className="text-sm">
          {t("haveAccount")}{" "}
          <Link href="/login" className="inline-flex min-h-11 items-center underline">
            {tCommon("login")}
          </Link>
        </p>
      )}
      <div className="flex items-center gap-3">
        <ThemeToggle />
        <LocaleToggle />
      </div>
    </main>
  );
}
