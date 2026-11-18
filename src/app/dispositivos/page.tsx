import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { errorText } from "@/components/ui/classes";
import { isStaffAccount } from "@/lib/auth/accounts";
import { listDevices, type DeviceRow } from "@/lib/auth/devices";
import { formatLastSeen } from "@/lib/devices/view";
import { createServerClient } from "@/lib/supabase/server";
import DevicesList, { type DeviceItem } from "./_components/DevicesList";

/**
 * Dispositivos: las computadoras vinculadas como caja. Solo dueño o gerente activo con
 * sesión de correo (una cuenta de empleado no entra). El RLS filtra la lista por negocio y
 * `listDevices`/las acciones lo comprueban otra vez.
 */
export default async function DevicesPage({ searchParams }: PageProps<"/dispositivos">) {
  const t = await getTranslations("dispositivos");
  const locale = (await getLocale()) === "en" ? "en" : "es";
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const shell = (body: React.ReactNode) => (
    <main className="mx-auto flex w-full max-w-3xl min-w-0 flex-1 flex-col gap-5 px-4 py-6">
      <DeviceIdleLock />
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      {body}
      <Link href="/dashboard" className="inline-flex min-h-11 items-center text-sm underline">
        {t("back")}
      </Link>
    </main>
  );
  const denied = shell(
    <p role="alert" className={errorText}>
      {t("noAccess")}
    </p>,
  );

  if (isStaffAccount(auth.user)) return denied;

  const { data: managed } = await supabase
    .from("memberships")
    .select("org_id")
    .eq("user_id", auth.user.id)
    .eq("active", true)
    .in("role", ["owner", "manager"]);
  const orgIds = [...new Set((managed ?? []).map((m) => m.org_id as string))];
  if (orgIds.length === 0) return denied;
  const { data: orgs } = await supabase.from("orgs").select("id, name").in("id", orgIds).order("name");
  const orgList = (orgs ?? []) as { id: string; name: string }[];
  const wanted = (await searchParams).org;
  const org = orgList.find((o) => o.id === (Array.isArray(wanted) ? wanted[0] : wanted)) ?? orgList[0];
  if (!org) return denied;

  let rows: DeviceRow[] = [];
  let failed = false;
  const zones = new Map<string, string>();
  try {
    rows = await listDevices(supabase, org.id);
    const { data: branches } = await supabase.from("branches").select("id, timezone").eq("org_id", org.id);
    for (const b of (branches ?? []) as { id: string; timezone: string }[]) zones.set(b.id, b.timezone);
  } catch {
    failed = true;
  }

  const now = new Date();
  const items: DeviceItem[] = rows.map((d) => {
    const tz = zones.get(d.branchId);
    return {
      id: d.id,
      name: d.name,
      branchName: d.branchName,
      linkedByName: d.linkedByName,
      linkedAtText: formatLastSeen(d.linkedAt, now, locale, tz),
      lastSeenText: formatLastSeen(d.lastSeenAt, now, locale, tz),
    };
  });

  return shell(
    <>
      {orgList.length > 1 && (
        <nav aria-label={t("switchBusiness")} className="flex flex-wrap gap-2">
          {orgList.map((o) => (
            <Link
              key={o.id}
              href={`/dispositivos?org=${o.id}`}
              aria-current={o.id === org.id ? "page" : undefined}
              className={`inline-flex min-h-11 max-w-full items-center break-words rounded-full border px-4 text-sm font-semibold ${
                o.id === org.id ? "border-accent text-accent" : "border-line text-ink"
              }`}
            >
              {o.name}
            </Link>
          ))}
        </nav>
      )}
      <p className="text-sm text-ink-2">{t("intro")}</p>
      {failed ? (
        <p role="alert" className={errorText}>
          {t("loadFailed")}
        </p>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-xl bg-surface-2 p-4">
          <p>{t("empty")}</p>
          <Link href="/caja/link" className="inline-flex min-h-11 items-center text-sm font-semibold underline">
            {t("linkOne")}
          </Link>
        </div>
      ) : (
        <DevicesList orgId={org.id} devices={items} />
      )}
    </>,
  );
}
