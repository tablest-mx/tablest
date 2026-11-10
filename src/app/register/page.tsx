import { getTranslations } from "next-intl/server";
import { APP_NAME } from "@/config/app";
import LocaleToggle from "@/components/LocaleToggle";
import ThemeToggle from "@/components/ThemeToggle";
import RegisterForm from "./RegisterForm";

export default async function RegisterPage() {
  const t = await getTranslations("register");

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 p-8">
      <h1 className="text-3xl font-semibold">{t("title", { appName: APP_NAME })}</h1>
      <RegisterForm />
      <div className="flex items-center gap-3">
        <ThemeToggle />
        <LocaleToggle />
      </div>
    </main>
  );
}
