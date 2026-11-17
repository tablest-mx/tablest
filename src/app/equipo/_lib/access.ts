import "server-only";
import { redirect } from "next/navigation";
import { resolveSessionContext } from "@/lib/auth/context";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";

const TEAM_PERMISSIONS = ["clock.view", "schedule.manage", "staff.manage"] as const;

/**
 * Permisos de quien mira, solo para decidir qué pestañas pintar (comodidad: cada página y cada
 * acción vuelve a exigir el suyo). Sin sesión manda a /login; sin negocio, lista vacía.
 */
export async function loadTeamPermissions(): Promise<string[]> {
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const ctx = await resolveSessionContext(supabase, await readDevice(), null);
  if (!ctx) return [];
  const checks = await Promise.all(
    TEAM_PERMISSIONS.map((key) => supabase.rpc("has_permission", { p_org: ctx.orgId, p_key: key })),
  );
  return TEAM_PERMISSIONS.filter((_, i) => checks[i]?.data === true);
}
