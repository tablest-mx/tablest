import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import LocaleToggle from "@/components/LocaleToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { APP_NAME } from "@/config/app";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import LoginForm from "./LoginForm";

export default async function LoginPage() {
  const t = await getTranslations("login");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (auth.user) redirect("/dashboard");
  const device = await readDevice();

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 p-8">
      <h1 className="text-3xl font-semibold">{t("title", { appName: APP_NAME })}</h1>
      <p className="max-w-sm text-center text-sm text-ink-2">{t("hint")}</p>
      <LoginForm />
      <p className="text-sm">
        {t("noAccount")}{" "}
        <Link href="/register" className="inline-flex min-h-11 items-center underline">
          {(await getTranslations("common"))("register")}
        </Link>
      </p>
      {device && (
        <Link href="/caja/unlock" className="inline-flex min-h-11 items-center text-sm underline">
          {t("backToPin")}
        </Link>
      )}
      <div className="flex items-center gap-3">
        <ThemeToggle />
        <LocaleToggle />
      </div>
    </main>
  );
}
