import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readDevice } from "@/lib/auth/session";

export type DashBranch = { id: string; name: string; timezone: string };

/**
 * Sucursal que muestra el tablero: la de la caja vinculada si es de este negocio y, si no, la
 * primera por nombre. `null` sin sucursales.
 */
export async function pickDashboardBranch(db: SupabaseClient, orgId: string): Promise<DashBranch | null> {
  const { data } = await db.from("branches").select("id, name, timezone").eq("org_id", orgId).order("name");
  const branches = (data ?? []) as DashBranch[];
  const device = await readDevice();
  return (
    (device && device.orgId.toLowerCase() === orgId.toLowerCase()
      ? branches.find((b) => b.id.toLowerCase() === device.branchId.toLowerCase())
      : undefined) ??
    branches[0] ??
    null
  );
}
