import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isStaffAccount } from "@/lib/auth/accounts";
import type { DeviceLink } from "@/lib/auth/device";
import { isMemberRole, type MemberRole } from "@/lib/auth/roles";
import { fallbackBusinessName } from "@/lib/branding/names";
import { BUSINESS_LOGO_BUCKET, LOGO_URL_TTL_SECONDS } from "@/lib/branding/service";
import { DEFAULT_KITCHEN_MODE, parseKitchenMode, type KitchenMode } from "@/lib/kitchen/config";
import { NAV_PERMISSION_KEYS, shellOrgFrom, type ShellData } from "./shell";

type UserLike = { id: string; email?: string | null; app_metadata?: Record<string, unknown> | null };

/** Renglón de `nav_context` (0052). */
type NavRow = {
  org_id: string;
  org_name: string;
  role: string;
  display_name: string | null;
  permissions: string[] | null;
  kitchen_mode: string | null;
  brand_name: string | null;
  logo_path: string | null;
  logo_mono_path: string | null;
};

/** URL firmada de cada logo (una sola llamada a Storage, con la sesión de quien mira). Nunca lanza. */
async function signLogos(db: SupabaseClient, paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (paths.length === 0) return out;
  try {
    const { data, error } = await db.storage.from(BUSINESS_LOGO_BUCKET).createSignedUrls(paths, LOGO_URL_TTL_SECONDS);
    if (error || !data) return out;
    for (const d of data) if (d.path && !d.error && d.signedUrl) out.set(d.path, d.signedUrl);
  } catch {
    // Sin logo: queda el nombre.
  }
  return out;
}

/**
 * Lee, con la sesión de quien mira, un renglón por negocio en el que puede operar: su puesto, sus
 * permisos del menú EN ESE negocio, la modalidad de cocina y la marca. Con correo: todas sus
 * membresías activas; con PIN: solo el negocio de su caja vinculada. El negocio por omisión es el
 * de la caja vinculada si es suyo; si no, el primero (por fecha de alta).
 *
 * Costo: UNA consulta (`nav_context`, 0052) más, solo si hay logos, UNA firma en Storage (antes:
 * negocios, membresías, 9 `has_permission`, cocina y perfil por negocio). Si la base falla, lanza:
 * quien llama deja el menú mínimo.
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

  const { data, error } = await db.rpc("nav_context", { p_keys: [...NAV_PERMISSION_KEYS] });
  if (error || !Array.isArray(data)) throw new Error(`nav_context: ${error?.code ?? "sin datos"}`);

  const rows = (data as NavRow[])
    .map((r) => ({ ...r, org_id: String(r.org_id).toLowerCase() }))
    .filter((r) => isMemberRole(r.role))
    // Una cuenta de empleado solo opera en el negocio de su caja vinculada.
    .filter((r) => hasEmailSession || r.org_id === deviceOrg);

  const logos = await signLogos(
    db,
    rows.flatMap((r) => (typeof r.logo_path === "string" && typeof r.logo_mono_path === "string" ? [r.logo_path] : [])),
  );

  const orgs = rows.map((r) => {
    const role = r.role as MemberRole;
    // Si la base no devolvió permisos legibles, se trata como "ninguno" (nunca se ofrece de más).
    const granted = Array.isArray(r.permissions) ? r.permissions : [];
    const permissions = NAV_PERMISSION_KEYS.filter((k) => granted.includes(k));
    const kitchenMode: KitchenMode =
      permissions.includes("kitchen.manage") && role !== "cook"
        ? (parseKitchenMode(r.kitchen_mode) ?? DEFAULT_KITCHEN_MODE)
        : DEFAULT_KITCHEN_MODE;
    return shellOrgFrom({
      orgId: r.org_id,
      role,
      permissions,
      hasEmailSession,
      kitchenMode,
      business: {
        name: r.brand_name ?? fallbackBusinessName(r.org_name),
        logoUrl: (r.logo_path && logos.get(r.logo_path)) || null,
      },
      user: { name: r.display_name || fallbackName, roleLabel: roleLabel(role) },
    });
  });

  const defaultOrgId = orgs.find((o) => o.orgId === deviceOrg)?.orgId ?? orgs[0]?.orgId ?? null;
  return { orgs, defaultOrgId, hasEmailSession, fallbackUser: { name: fallbackName, roleLabel: "" } };
}
