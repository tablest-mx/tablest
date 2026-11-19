import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readDevice } from "@/lib/auth/session";
import { todayRange } from "@/lib/nav/shell";
import { getSalesReport } from "@/lib/reports/service";

export type TodayFigures = {
  branchName: string;
  salesCents: number;
  ordersCount: number;
  openAccounts: number;
};

/**
 * Cifras del día para el tablero: ventas netas y cuentas cobradas de hoy (`sales_report` "summary",
 * que exige `reports.view` en la base) y cuentas abiertas ahora. Una sola sucursal (la de la caja
 * vinculada o, si no hay, la primera por nombre) y solo dos consultas ligeras; ante cualquier fallo
 * devuelve `null` y el tablero muestra un aviso sin romperse. Quien llama ya comprobó `reports.view`
 * y la sesión con correo (comodidad: la base lo vuelve a exigir).
 */
export async function loadTodayFigures(
  db: SupabaseClient,
  orgId: string,
  now: Date = new Date(),
): Promise<TodayFigures | null> {
  try {
    const { data } = await db.from("branches").select("id, name, timezone").eq("org_id", orgId).order("name");
    const branches = (data ?? []) as { id: string; name: string; timezone: string }[];
    const device = await readDevice();
    const branch =
      (device && device.orgId.toLowerCase() === orgId.toLowerCase()
        ? branches.find((b) => b.id.toLowerCase() === device.branchId.toLowerCase())
        : undefined) ?? branches[0];
    if (!branch) return null;
    const range = todayRange(now, branch.timezone);
    if (!range) return null;

    const [summary, open] = await Promise.all([
      getSalesReport({ db, orgId, branchId: branch.id }, "summary", range),
      db
        .from("orders")
        .select("id", { count: "exact", head: true })
        .eq("org_id", orgId)
        .eq("branch_id", branch.id)
        .eq("status", "open"),
    ]);
    if (!summary.ok || open.error) return null;
    return {
      branchName: branch.name,
      salesCents: summary.data.netSalesCents,
      ordersCount: summary.data.ordersCount,
      openAccounts: open.count ?? 0,
    };
  } catch (e) {
    console.error("tablero: no se pudieron leer las cifras del día", e instanceof Error ? e.message : "error");
    return null;
  }
}
