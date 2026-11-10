import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { IDLE_LOCK_MS } from "@/config/app";
import { isStaffAccount } from "@/lib/auth/accounts";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import { lockAction } from "./actions";

/**
 * Pantalla de caja (provisional: aquí irá la venta). Ya trae lo que toca a esta
 * tarea: quién atiende, "cambiar usuario" y el bloqueo por inactividad.
 */
export default async function CajaPage() {
  const t = await getTranslations("caja");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const device = await readDevice();

  const { data: memberships } = await supabase
    .from("memberships")
    .select("org_id, display_name")
    .eq("user_id", auth.user.id);
  const me =
    (memberships ?? []).find((m) => m.org_id === device?.orgId) ?? (memberships ?? [])[0] ?? null;

  let branchName: string | null = null;
  if (device) {
    const { data: branch } = await supabase
      .from("branches")
      .select("name")
      .eq("id", device.branchId)
      .eq("org_id", device.orgId)
      .maybeSingle<{ name: string }>();
    branchName = branch?.name ?? null;
  }

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 p-8">
      <DeviceIdleLock />
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      {me && <p>{t("signedInAs", { name: me.display_name })}</p>}
      {branchName && <p>{t("branch", { name: branchName })}</p>}
      <p className="opacity-70">{t("placeholder")}</p>
      {device ? (
        <p className="text-sm opacity-70">
          {t("idleNotice", { minutes: Math.round(IDLE_LOCK_MS / 60_000) })}
        </p>
      ) : (
        <p className="text-sm">
          {t("notLinked")}{" "}
          {!isStaffAccount(auth.user) && (
            <Link href="/caja/link" className="underline">
              {t("link.title")}
            </Link>
          )}
        </p>
      )}
      <form action={lockAction}>
        <button type="submit" className="rounded bg-foreground px-4 py-2 text-background">
          {t("switchUser")}
        </button>
      </form>
    </main>
  );
}
