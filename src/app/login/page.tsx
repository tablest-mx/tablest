import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import BrandLogo from "@/components/BrandLogo";
import LocaleToggle from "@/components/LocaleToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { APP_NAME } from "@/config/app";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import { authCard, authLink } from "@/components/ui/classes";
import LoginForm from "./LoginForm";

export default async function LoginPage() {
  const t = await getTranslations("login");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (auth.user) redirect("/dashboard");
  const device = await readDevice();

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 p-4 sm:p-8">
      <div className={`${authCard} items-center text-center`}>
      <BrandLogo priority />
      <h1 className="text-2xl font-semibold break-words">{t("title", { appName: APP_NAME })}</h1>
      <p className="text-sm text-ink-2">{t("hint")}</p>
      <LoginForm />
      <p className="text-sm text-ink-2">
        {t("noAccount")}{" "}
        <Link href="/register" className={authLink}>
          {(await getTranslations("common"))("register")}
        </Link>
      </p>
      {device && (
        <Link href="/caja/unlock" className={authLink}>
          {t("backToPin")}
        </Link>
      )}
      </div>
      <div className="flex items-center gap-3">
        <ThemeToggle />
        <LocaleToggle />
      </div>
    </main>
  );
}
