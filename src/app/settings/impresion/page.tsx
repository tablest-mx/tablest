import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { errorText } from "@/components/ui/classes";
import { isStaffAccount } from "@/lib/auth/accounts";
import { fallbackBusinessName } from "@/lib/branding/names";
import { getBusinessProfile } from "@/lib/branding/service";
import { getPrintConfig } from "@/lib/print/config";
import { createServerClient } from "@/lib/supabase/server";
import PrintSettingsForm from "./_components/PrintSettingsForm";

/**
 * Impresión de tickets: ancho del papel, encabezado y pie. Solo dueño o gerente activo con sesión
 * de correo (una cuenta de empleado no entra), como /dispositivos. El negocio sale de los que
 * administra la sesión (`?org=` solo elige entre ellos); guardar vuelve a comprobarlo en el
 * servidor y la base.
 */
export default async function PrintSettingsPage({ searchParams }: PageProps<"/settings/impresion">) {
  const t = await getTranslations("settings.impresion");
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

  const config = await getPrintConfig({ db: supabase, orgId: org.id });
  // Nombre comercial (manda sobre el encabezado en el ticket); si no se puede leer, la vista previa no lo usa.
  const profile = await getBusinessProfile({ db: supabase, orgId: org.id }).catch(() => null);
  const commercialName = profile && profile.ok ? profile.data.commercialName : null;

  return shell(
    <>
      {orgList.length > 1 && (
        <nav aria-label={t("switchBusiness")} className="flex flex-wrap gap-2">
          {orgList.map((o) => (
            <Link
              key={o.id}
              href={`/settings/impresion?org=${o.id}`}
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
      {config.ok ? (
        // `key`: al cambiar de negocio el formulario empieza de cero con la configuración de ese negocio.
        <PrintSettingsForm
          key={org.id}
          orgId={org.id}
          initial={config.data}
          commercialName={commercialName}
          fallbackName={fallbackBusinessName(org.name)}
        />
      ) : (
        <p role="alert" className={errorText}>
          {t("loadFailed")}
        </p>
      )}
    </>,
  );
}
