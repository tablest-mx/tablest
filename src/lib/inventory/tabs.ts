// Pestañas de /inventario (puro, sin React ni servidor: sirve en el servidor y en el navegador).

export type InventoryTab = "insumos" | "recetas" | "costos" | "existencias" | "compras" | "conteos";

export type InventoryTabItem = {
  key: InventoryTab;
  href: string;
  /** La cuenta solo puede consultar (tiene `inventory.view` pero no `inventory.manage`). */
  readOnly: boolean;
};

const TABS: readonly InventoryTab[] = ["insumos", "recetas", "costos", "existencias", "compras", "conteos"];

/**
 * Pestañas de la sección, en orden. Quien tiene `inventory.view` ve las seis (necesita consultar
 * precios, recetas y costos aunque no pueda cambiarlos); `canManage` solo decide si salen para
 * editar o en solo lectura. Es comodidad de la pantalla: las acciones y la base vuelven a exigir
 * `inventory.manage` en cada escritura. Solo un `true` estricto concede escritura.
 */
export function inventoryTabs(canManage: boolean): InventoryTabItem[] {
  const readOnly = canManage !== true;
  return TABS.map((key) => ({ key, href: `/inventario/${key}`, readOnly }));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uuidOrNull = (v: string | null | undefined): string | null => (typeof v === "string" && UUID.test(v) ? v.toLowerCase() : null);

/**
 * Query que conserva el negocio y la sucursal elegidos (`?org=&branch=`) al pasar de una pestaña a
 * otra. Solo copia UUID válidos: nunca texto libre de la dirección. "" si no hay nada que conservar.
 */
export function inventoryScopeQuery(scope: { org?: string | null; branch?: string | null } | null | undefined): string {
  const org = uuidOrNull(scope?.org);
  const branch = uuidOrNull(scope?.branch);
  const parts = [org ? `org=${org}` : null, branch ? `branch=${branch}` : null].filter((p): p is string => p !== null);
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}
