import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStaffAccount } from "@/lib/auth/accounts";
import type { DeviceLink } from "@/lib/auth/device";
import { isMemberRole, type MemberRole } from "@/lib/auth/roles";
import { getBusinessProfile } from "@/lib/branding/service";
import { DEFAULT_KITCHEN_MODE, getKitchenMode, type KitchenMode } from "@/lib/kitchen/config";
import { NAV_PERMISSION_KEYS, shellOrgFrom, type ShellData, type ShellOrg } from "./shell";

type UserLike = { id: string; email?: string | null; app_metadata?: Record<string, unknown> | null };

/**
 * Lee, con la sesión de quien mira (RLS), un renglón por negocio en el que puede operar: su
 * puesto, sus permisos del menú EN ESE negocio, la modalidad de cocina y la marca. Con correo:
 * todas sus membresías activas; con PIN: solo el negocio de su caja vinculada. El negocio por
 * omisión es el de la caja vinculada si es suyo; si no, el primero (por fecha de alta).
 * Puede lanzar: quien llama cae al menú mínimo.
 */
export async function readShellData(
  db: SupabaseClient,
  user: UserLike,
  device: DeviceLink | null,
  roleLabel: (role: MemberRole) => string,
): Promise<ShellData> {
  const hasEmailSession = !isStaffAccount(user);
  const fallbackName = user.email ?? "";
  const deviceOrg = device?.orgId.toLowerCase() ?? null;

  const [{ data: orgRows }, { data: memberRows }] = await Promise.all([
    db.from("orgs").select("id, name").order("created_at"),
    db.from("memberships").select("org_id, role, display_name").eq("user_id", user.id).eq("active", true),
  ]);
  const mine = (memberRows ?? []) as { org_id: string; role: string; display_name: string | null }[];
  const candidates = ((orgRows ?? []) as { id: string; name: string }[])
    .map((o) => ({ ...o, id: o.id.toLowerCase(), member: mine.find((m) => m.org_id.toLowerCase() === o.id.toLowerCase()) }))
    .filter((o) => o.member && isMemberRole(o.member.role))
    // Una cuenta de empleado solo opera en el negocio de su caja vinculada.
    .filter((o) => hasEmailSession || o.id === deviceOrg);

  const orgs: ShellOrg[] = await Promise.all(
    candidates.map(async (o) => {
      const role = o.member!.role as MemberRole;
      const checks = await Promise.all(
        NAV_PERMISSION_KEYS.map((key) => db.rpc("has_permission", { p_org: o.id, p_key: key })),
      );
      // Si la base falló al leer algún permiso, se trata como "no" (nunca se ofrece de más).
      const permissions = NAV_PERMISSION_KEYS.filter((_, i) => !checks[i]?.error && checks[i]?.data === true);
      let kitchenMode: KitchenMode = DEFAULT_KITCHEN_MODE;
      if (permissions.includes("kitchen.manage") && role !== "cook") {
        const mode = await getKitchenMode({ db, orgId: o.id });
        if (mode.ok) kitchenMode = mode.data;
      }
      const profile = await getBusinessProfile({ db, orgId: o.id }).catch(() => null);
      return shellOrgFrom({
        orgId: o.id,
        role,
        permissions,
        hasEmailSession,
        kitchenMode,
        business: {
          name: profile?.ok ? profile.data.displayName : o.name,
          logoUrl: profile?.ok ? profile.data.logoUrl : null,
        },
        user: { name: o.member!.display_name || fallbackName, roleLabel: roleLabel(role) },
      });
    }),
  );

  const defaultOrgId = orgs.find((o) => o.orgId === deviceOrg)?.orgId ?? orgs[0]?.orgId ?? null;
  return { orgs, defaultOrgId, hasEmailSession, fallbackUser: { name: fallbackName, roleLabel: "" } };
}
