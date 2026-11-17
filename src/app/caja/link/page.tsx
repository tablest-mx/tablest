import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { isStaffAccount } from "@/lib/auth/accounts";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import { unlinkDeviceAction } from "./actions";
import LinkForm, { type BranchOption } from "./LinkForm";

/**
 * Vincular esta computadora como caja. La lista de sucursales sale de la sesión de
 * quien entra (RLS): solo las de negocios donde es dueño o gerente activo. La acción
 * vuelve a comprobarlo todo en el servidor.
 */
export default async function LinkDevicePage() {
  const t = await getTranslations("caja.link");
  const tStaff = await getTranslations("staff");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const device = await readDevice();
  const staffAccount = isStaffAccount(auth.user);

  const options: BranchOption[] = [];
  if (!staffAccount) {
    const { data: managed } = await supabase
      .from("memberships")
      .select("org_id")
      .eq("user_id", auth.user.id)
      .eq("active", true)
      .in("role", ["owner", "manager"]);
    const orgIds = (managed ?? []).map((m) => m.org_id as string);
    if (orgIds.length > 0) {
      const [{ data: orgs }, { data: branches }] = await Promise.all([
        supabase.from("orgs").select("id, name").in("id", orgIds),
        supabase.from("branches").select("id, org_id, name").in("org_id", orgIds).order("name"),
      ]);
      const orgName = new Map((orgs ?? []).map((o) => [o.id as string, o.name as string]));
      for (const b of branches ?? []) {
        options.push({
          orgId: b.org_id as string,
          branchId: b.id as string,
          orgName: orgName.get(b.org_id as string) ?? "",
          branchName: b.name as string,
        });
      }
    }
  }
  const current = device ? options.find((o) => o.branchId === device.branchId) : undefined;

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 p-8">
      <DeviceIdleLock />
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      {staffAccount ? (
        <p className="max-w-sm text-center">{t("staffAccount")}</p>
      ) : options.length === 0 ? (
        <p className="max-w-sm text-center">{t("noBranches")}</p>
      ) : (
        <>
          <p className="max-w-sm text-center text-sm opacity-80">{t("hint")}</p>
          {device && (
            <p className="max-w-sm text-center text-sm">
              {current
                ? t("current", { org: current.orgName, branch: current.branchName })
                : t("currentOther")}
            </p>
          )}
          <LinkForm options={options} />
          {current && (
            <form action={unlinkDeviceAction}>
              <button type="submit" className="inline-flex min-h-11 items-center text-sm underline">
                {t("unlink")}
              </button>
            </form>
          )}
        </>
      )}
      {device && (
        <div className="flex max-w-sm flex-col items-center gap-1 text-center">
          <Link href="/checador" className="inline-flex min-h-11 items-center text-sm underline">
            {t("openClock")}
          </Link>
          {/* El checador no convive con una sesión: allí se pide cerrarla (I1). */}
          <p className="text-xs opacity-80">{t("openClockHint")}</p>
        </div>
      )}
      <Link href="/dashboard" className="inline-flex min-h-11 items-center text-sm underline">
        {tStaff("back")}
      </Link>
    </main>
  );
}
