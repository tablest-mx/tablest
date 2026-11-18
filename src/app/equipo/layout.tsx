import { getTranslations } from "next-intl/server";
import Link from "next/link";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import PlatformFooter from "@/components/PlatformFooter";
import { teamTabItems } from "@/lib/clock/team-view";
import { errorText } from "@/app/caja/_components/ui";
import TeamNav from "./_components/TeamNav";
import { loadTeamPermissions } from "./_lib/access";

/**
 * Marco de /equipo: exige sesión y pinta las pestañas que permiten los permisos de quien mira.
 * Cada página y cada acción vuelven a exigir su permiso (esto es comodidad).
 */
export default async function TeamLayout({ children }: LayoutProps<"/equipo">) {
  const t = await getTranslations("equipo");
  const items = teamTabItems(await loadTeamPermissions());
  return (
    <>
    <main className="mx-auto flex w-full max-w-4xl min-w-0 flex-1 flex-col gap-5 px-4 py-6">
      <DeviceIdleLock />
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      {items.length === 0 ? (
        <p role="alert" className={errorText}>
          {t("noAccess")}
        </p>
      ) : (
        <>
          <TeamNav items={items} />
          {children}
        </>
      )}
      <Link href="/dashboard" className="inline-flex min-h-11 items-center text-sm underline">
        {t("back")}
      </Link>
    </main>
      <PlatformFooter />
    </>
  );
}
