import "server-only";
import { requireInventoryCtx } from "@/lib/inventory/context";
import { inventoryAccessFrom, scopeFrom, type InventoryAccess, type SearchParams } from "@/lib/inventory/access-state";
import { loadActiveShell, loadShell } from "@/lib/nav/load-shell";
import { createServerClient } from "@/lib/supabase/server";

export type { InventoryAccess, InventoryNotice, SearchParams } from "@/lib/inventory/access-state";

const MANAGE = "inventory.manage";

/**
 * Acceso de una PANTALLA de /inventario (cada `page.tsx` real lo llama con sus `searchParams` ya
 * esperados y, si `state` no es "ok", pinta `<AccessNotice state={access} />` en su lugar):
 *
 *   const access = await loadInventoryAccess(await searchParams);
 *   if (access.state !== "ok") return <AccessNotice state={access} />;
 *
 * El negocio es el del menú de la persona (`?org=` si opera en él; si no, el de su caja o el
 * primero: el mismo que muestra la barra lateral) y la sucursal sale de `?branch=` o, sin ella, de
 * la caja vinculada o de la única del negocio (`requireInventoryCtx`, que exige `inventory.view` y
 * una cuenta con correo; la base lo exige otra vez en cada lectura). Además averigua si puede
 * escribir (`inventory.manage`) para que la pantalla muestre u oculte los botones; las acciones y
 * la base vuelven a exigirlo. Una falla inesperada es el estado `error` (solo el envío a /login sin
 * sesión sale como excepción de Next).
 */
export async function loadInventoryAccess(searchParams: SearchParams | null | undefined): Promise<InventoryAccess> {
  const { org, branch } = scopeFrom(searchParams);
  // Sin sesión, `loadShell` redirige a /login: esa excepción de Next debe salir, no capturarse.
  const shell = await loadActiveShell(org);
  if (!shell.orgId) return { state: "noAccess" };
  try {
    const read = await requireInventoryCtx({ orgId: shell.orgId, branchId: branch, write: false });
    if (!read.ok) return inventoryAccessFrom(read, false);
    let canManage = false;
    try {
      const { data, error } = await read.data.db.rpc("has_permission", { p_org: read.data.orgId, p_key: MANAGE });
      canManage = !error && data === true;
    } catch {
      canManage = false;
    }
    return inventoryAccessFrom(read, canManage);
  } catch (e) {
    console.error("loadInventoryAccess falló", e instanceof Error ? e.message : "error");
    return { state: "error", error: "failed" };
  }
}

/**
 * Lo que necesita el marco (`layout.tsx`) para las pestañas. Un layout no ve `?org=` y no se vuelve
 * a pintar al navegar, así que NO decide por un negocio: `canView` es que algún negocio de la
 * persona le da el grupo Inventario (cuenta con correo, dueño o gerente con `inventory.view`) y
 * `canManage`, que en alguno de ellos también puede escribir. Es comodidad de la pantalla: cada
 * página vuelve a resolver SU negocio con `loadInventoryAccess`. Sin sesión manda a /login.
 */
export async function loadInventoryLayoutState(): Promise<{ canView: boolean; canManage: boolean }> {
  const shell = await loadShell();
  const orgs = shell.hasEmailSession ? shell.orgs.filter((o) => o.nav.some((g) => g.id === "inventario")) : [];
  if (orgs.length === 0) return { canView: false, canManage: false };
  try {
    const supabase = await createServerClient();
    const checks = await Promise.all(orgs.map((o) => supabase.rpc("has_permission", { p_org: o.orgId, p_key: MANAGE })));
    return { canView: true, canManage: checks.some((c) => !c.error && c.data === true) };
  } catch (e) {
    console.error("loadInventoryLayoutState falló", e instanceof Error ? e.message : "error");
    return { canView: true, canManage: false };
  }
}
