import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { isStaffAccount } from "@/lib/auth/accounts";
import { NAV_PERMISSION_KEYS, buildNavSafe } from "@/lib/nav/shell";
import { MINIMAL_NAV, type NavGroup } from "@/lib/nav/menu";
import { isMemberRole, type MemberRole } from "@/lib/auth/roles";
import { readDevice } from "@/lib/auth/session";
import { getBusinessProfile } from "@/lib/branding/service";
import { DEFAULT_KITCHEN_MODE, getKitchenMode, type KitchenMode } from "@/lib/kitchen/config";
import { createServerClient } from "@/lib/supabase/server";

export type ShellData = {
  nav: NavGroup[];
  business: { name: string; logoUrl: string | null };
  user: { name: string; roleLabel: string };
  /** Datos para que una página (el tablero) decida qué mostrar sin volver a leerlos. */
  role: MemberRole | null;
  orgId: string | null;
  permissions: string[];
  hasEmailSession: boolean;
  kitchenMode: KitchenMode;
};

/**
 * Lo que necesita el marco de administración: menú ya filtrado por los permisos reales de quien
 * mira, negocio y usuario. Se lee UNA vez por petición (`cache`) y es comodidad de la pantalla:
 * las páginas y las acciones vuelven a exigir sus permisos. Sin sesión manda a /login; cualquier
 * otro fallo deja el menú mínimo (Inicio y Cerrar sesión), nunca rompe la página.
 */
export const loadShell = cache(async (): Promise<ShellData> => {
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const t = await getTranslations("common");
  const fallbackName = auth.user.email ?? "";
  const minimal: ShellData = {
    nav: MINIMAL_NAV,
    business: { name: "", logoUrl: null },
    user: { name: fallbackName, roleLabel: "" },
    role: null,
    orgId: null,
    permissions: [],
    hasEmailSession: !isStaffAccount(auth.user),
    kitchenMode: DEFAULT_KITCHEN_MODE,
  };

  try {
    const hasEmailSession = !isStaffAccount(auth.user);
    const device = await readDevice();
    const [{ data: orgs }, { data: memberships }] = await Promise.all([
      supabase.from("orgs").select("id, name").order("created_at"),
      supabase
        .from("memberships")
        .select("org_id, role, display_name")
        .eq("user_id", auth.user.id)
        .eq("active", true),
    ]);
    const mine = (memberships ?? []) as { org_id: string; role: string; display_name: string }[];
    const own = (orgs ?? []).filter((o) => mine.some((m) => m.org_id === o.id));
    // Negocio actual: el de la caja vinculada si es suyo; si no, el primero (igual que las pantallas sin ?org=).
    const org = own.find((o) => o.id.toLowerCase() === device?.orgId.toLowerCase()) ?? own[0];
    const member = org ? mine.find((m) => m.org_id === org.id) : undefined;
    if (!org || !member || !isMemberRole(member.role)) return minimal;
    // Una cuenta de empleado solo opera en el negocio de su caja vinculada.
    if (!hasEmailSession && device?.orgId.toLowerCase() !== org.id.toLowerCase()) return minimal;

    const checks = await Promise.all(
      NAV_PERMISSION_KEYS.map((key) => supabase.rpc("has_permission", { p_org: org.id, p_key: key })),
    );
    // Si la base falló al leer algún permiso, se trata como "no" (nunca se ofrece de más).
    const permissions = NAV_PERMISSION_KEYS.filter((_, i) => !checks[i]?.error && checks[i]?.data === true);

    let kitchenMode: KitchenMode = DEFAULT_KITCHEN_MODE;
    if (permissions.includes("kitchen.manage") && member.role !== "cook") {
      const mode = await getKitchenMode({ db: supabase, orgId: org.id });
      if (mode.ok) kitchenMode = mode.data;
    }

    const profile = await getBusinessProfile({ db: supabase, orgId: org.id }).catch(() => null);
    const nav = buildNavSafe({ role: member.role, permissions, hasEmailSession, kitchenMode }, org.id);
    return {
      nav,
      business: {
        name: profile?.ok ? profile.data.displayName : org.name,
        logoUrl: profile?.ok ? profile.data.logoUrl : null,
      },
      user: { name: member.display_name || fallbackName, roleLabel: t(`roles.${member.role}`) },
      role: member.role,
      orgId: org.id,
      permissions,
      hasEmailSession,
      kitchenMode,
    };
  } catch (e) {
    console.error("shell: no se pudo leer el menú", e instanceof Error ? e.message : "error");
    return minimal;
  }
});
