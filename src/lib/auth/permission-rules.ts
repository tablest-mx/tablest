import { isStaffRole, type MemberRole } from "./roles";

/**
 * Permisos que SOLO se dan a puestos con cuenta de correo (dueño y gerente). Cajero, mesero y
 * cocina entran con PIN (cuenta interna): un PIN de 4 a 6 dígitos no debe abrir los reportes de
 * ventas ni los costos y márgenes del inventario. La base lo impone dos veces (0049, 0053): un
 * disparador en `role_permissions` rechaza darlos a esos puestos y las funciones y políticas
 * (`sales_report`, `inventory_access`, `inventory_quote_price`) rechazan a toda cuenta interna
 * aunque tenga el permiso. Puro: lo usan la pantalla de permisos, `setRolePermission` y las pruebas.
 */
export const EMAIL_ONLY_PERMISSIONS: readonly string[] = ["reports.view", "inventory.view", "inventory.manage"];

/** ¿Se puede dar `permissionKey` al puesto `role`? */
export const isGrantable = (role: MemberRole, permissionKey: string): boolean =>
  !(isStaffRole(role) && EMAIL_ONLY_PERMISSIONS.includes(permissionKey));
