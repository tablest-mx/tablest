import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { createServerClient } from "@/lib/supabase/server";
import { btn } from "../../_components/ui";

/**
 * PROVISIONAL (Tarea 8): solo evita el 404 al tocar una mesa. La Tarea 9 construye aquí la cuenta
 * (productos, líneas, enviar a cocina). No lee la cuenta ni acepta nada del navegador.
 */
export default async function AccountPage({ params }: PageProps<"/caja/cuenta/[id]">) {
  const t = await getTranslations("caja.account");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  await params;

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-4">
      <DeviceIdleLock />
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      <p className="opacity-80">{t("placeholder")}</p>
      <Link href="/caja" className={`${btn} self-start`}>
        {t("back")}
      </Link>
    </main>
  );
}
