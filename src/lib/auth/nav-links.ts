// Qué enlaces de navegación se muestran según los permisos reales de quien mira (sin React ni
// servidor). Es comodidad de la pantalla: las páginas y acciones vuelven a exigir el permiso.

/** Permiso que abre la pantalla de Empleados. */
export const STAFF_PERMISSION = "staff.manage";
/** Permiso para abrir turno, registrar movimientos y hacer el corte. */
export const SHIFT_PERMISSION = "shift.manage";

const has = (permissions: unknown, key: string): boolean =>
  Array.isArray(permissions) && permissions.includes(key);

/** El enlace "Empleados" solo se muestra con `staff.manage`. */
export function canSeeStaffLink(permissions: string[]): boolean {
  return has(permissions, STAFF_PERMISSION);
}

/** El enlace "Turno de caja" solo se muestra con `shift.manage`. */
export function canSeeShiftLink(permissions: string[]): boolean {
  return has(permissions, SHIFT_PERMISSION);
}

/** Permiso para configurar el negocio (propinas, permisos por puesto). */
export const SETTINGS_PERMISSION = "settings.manage";

/** El enlace "Propinas" solo se muestra con `settings.manage`. */
export function canSeeTipsLink(permissions: string[]): boolean {
  return has(permissions, SETTINGS_PERMISSION);
}

/** Permiso que abre la sección Equipo (presentes, checadas, resumen). */
export const CLOCK_VIEW_PERMISSION = "clock.view";

/** El enlace "Equipo" solo se muestra con `clock.view`. */
export function canSeeTeamLink(permissions: string[]): boolean {
  return has(permissions, CLOCK_VIEW_PERMISSION);
}

/** Permiso que abre los reportes de ventas. */
export const REPORTS_PERMISSION = "reports.view";

/** El enlace "Reportes" solo se muestra con `reports.view`. */
export function canSeeReportsLink(permissions: string[]): boolean {
  return has(permissions, REPORTS_PERMISSION);
}

/** Permiso que abre la sección Inventario (costos, recetas y márgenes); solo con correo. */
export const INVENTORY_PERMISSION = "inventory.view";

/** Permiso que abre la sección Clientes (lista, ficha y programa de sellos); solo con correo. */
export const CUSTOMERS_PERMISSION = "customer.manage";
