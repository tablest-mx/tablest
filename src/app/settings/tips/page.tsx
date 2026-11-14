import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { requireTipCtx } from "@/lib/orders/tip-context";
import { getTipConfig, listTipMembers } from "@/lib/orders/tips";
import { createServerClient } from "@/lib/supabase/server";
import TipsScreen from "./_components/TipsScreen";

/**
 * Configuración de propinas del negocio: solo para quien tiene `settings.manage` (de fábrica, el
 * dueño). El negocio sale de la sesión, nunca de la dirección; todo se lee con la sesión de quien
 * entra (RLS). Que la pantalla se vea es comodidad: cada guardado lo decide la base.
 */
export default async function TipsPage() {
  const t = await getTranslations("settings.tips");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const ctx = await requireTipCtx();
  const config = ctx.ok ? await getTipConfig(ctx.data) : null;
  const members = ctx.ok ? await listTipMembers(ctx.data) : null;
  const failure = !ctx.ok
    ? ctx.error
    : config && !config.ok
      ? config.error
      : members && !members.ok
        ? members.error
        : null;

  return (
    <main className="flex flex-1 flex-col items-center gap-6 p-4 sm:p-8">
      <DeviceIdleLock />
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      {failure || !config?.ok || !members?.ok ? (
        <p role="alert" className="max-w-xl text-center">
          {t(`errors.${failure ?? "failed"}`)}
        </p>
      ) : (
        <>
          <p className="max-w-2xl text-sm opacity-80">{t("hint")}</p>
          <TipsScreen
            initialConfig={config.data}
            initialMembers={members.data}
          />
        </>
      )}
      <Link
        href="/dashboard"
        className="inline-flex min-h-11 items-center text-sm underline"
      >
        {t("back")}
      </Link>
    </main>
  );
}
