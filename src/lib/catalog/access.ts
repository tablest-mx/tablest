/** Permiso que abre toda la sección Catálogo. */
export const CATALOG_PERMISSION = "catalog.manage";

/** Solo `catalog.manage` deja ver el catálogo. Comodidad de la pantalla: las acciones lo vuelven a exigir. */
export function canSeeCatalog(permissions: string[]): boolean {
  return Array.isArray(permissions) && permissions.includes(CATALOG_PERMISSION);
}
