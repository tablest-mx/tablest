import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { APP_NAME } from "@/config/app";
import LocaleToggle from "@/components/LocaleToggle";
import ThemeToggle from "@/components/ThemeToggle";

export default async function Home() {
  const t = await getTranslations("home");
  const tCommon = await getTranslations("common");

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 p-8">
      <h1 className="text-3xl font-semibold">{t("title", { appName: APP_NAME })}</h1>
      <nav className="flex items-center gap-4">
        <Link href="/login" className="rounded bg-foreground px-4 py-2 text-background">
          {tCommon("login")}
        </Link>
        <Link href="/register" className="underline">
          {tCommon("register")}
        </Link>
      </nav>
      <div className="flex items-center gap-3">
        <ThemeToggle />
        <LocaleToggle />
      </div>
    </main>
  );
}
