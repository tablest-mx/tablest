import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { isStaffRole, type MemberRole } from "@/lib/auth/roles";
import { createServerClient } from "@/lib/supabase/server";
import { AddStaffForm, ResetPinForm, ToggleActiveForm } from "./StaffForms";

interface Member {
  id: string;
  role: MemberRole;
  display_name: string;
  active: boolean;
}

/**
 * Empleados del negocio: alta, desactivación y restablecer PIN.
 *
 * Todo lo que se muestra sale de la sesión de quien entra (RLS). Los botones solo se
 * pintan a quien tiene `staff.manage`, pero eso es comodidad: quien decide es el
 * servidor en cada acción. El PIN nunca se muestra: solo se puede fijar uno nuevo.
 * Aquí se restablece el PIN de entrada de cajeros y meseros; el PIN de autorización de
 * un gerente o dueño solo se lo fija él mismo (`/settings/authorization-pin`).
 */
export default async function StaffPage({ searchParams }: PageProps<"/staff">) {
  const t = await getTranslations("staff");
  const tRoles = await getTranslations("common.roles");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const { data: orgs } = await supabase.from("orgs").select("id, name").order("created_at");
  const wanted = (await searchParams).org;
  const org = (orgs ?? []).find((o) => o.id === wanted) ?? (orgs ?? [])[0];

  let canManage = false;
  let isOwner = false;
  let members: Member[] = [];
  if (org) {
    const [manage, owner] = await Promise.all([
      supabase.rpc("has_permission", { p_org: org.id, p_key: "staff.manage" }),
      supabase.rpc("is_org_owner", { p_org: org.id }),
    ]);
    canManage = manage.data === true;
    isOwner = owner.data === true;
    if (canManage) {
      const { data } = await supabase
        .from("memberships")
        .select("id, role, display_name, active")
        .eq("org_id", org.id)
        .order("display_name");
      members = (data ?? []) as Member[];
    }
  }

  return (
    <main className="flex flex-1 flex-col items-center gap-6 p-8">
      <DeviceIdleLock />
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      {!org ? (
        <p>{t("noBusiness")}</p>
      ) : (
        <>
          <p>{t("business", { name: org.name })}</p>
          {(orgs ?? []).length > 1 && (
            <nav aria-label={t("switchBusiness")} className="flex flex-wrap gap-3 text-sm">
              {(orgs ?? []).map((o) => (
                <Link
                  key={o.id}
                  href={`/staff?org=${o.id}`}
                  className={o.id === org.id ? "font-semibold" : "underline"}
                >
                  {o.name}
                </Link>
              ))}
            </nav>
          )}
          {!canManage ? (
            <p role="alert">{t("noAccess")}</p>
          ) : (
            <>
              <AddStaffForm orgId={org.id} />
              <section className="flex w-full max-w-3xl flex-col gap-3">
                <h2 className="text-xl font-semibold">{t("list.title")}</h2>
                {members.length === 0 ? (
                  <p>{t("empty")}</p>
                ) : (
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr>
                        <th className="py-2">{t("list.name")}</th>
                        <th className="py-2">{t("list.role")}</th>
                        <th className="py-2">{t("list.status")}</th>
                        <th className="py-2">{t("list.actions")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {members.map((m) => {
                        // Las filas de dueño solo las toca un dueño (el servidor lo exige).
                        const editable = m.role !== "owner" || isOwner;
                        const entersWithPin = isStaffRole(m.role);
                        return (
                          <tr key={m.id} className="border-t border-line align-top">
                            <td className="py-2">{m.display_name}</td>
                            <td className="py-2">{tRoles(m.role)}</td>
                            <td className="py-2">{m.active ? t("list.active") : t("list.inactive")}</td>
                            <td className="py-2">
                              {editable && (
                                <div className="flex flex-col gap-2">
                                  {entersWithPin ? (
                                    <ResetPinForm orgId={org.id} membershipId={m.id} />
                                  ) : (
                                    <p className="text-xs text-ink-3">{t("list.ownPinOnly")}</p>
                                  )}
                                  <ToggleActiveForm orgId={org.id} membershipId={m.id} active={m.active} />
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </section>
            </>
          )}
        </>
      )}
      <Link href="/dashboard" className="inline-flex min-h-11 items-center text-sm underline">
        {t("back")}
      </Link>
    </main>
  );
}
