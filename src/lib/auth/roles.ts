/**
 * Puestos del negocio (enum `member_role` de la base). Puro, sin imports de servidor: lo usan
 * el proxy, las pantallas de personal y permisos, y las pruebas.
 */

export type MemberRole = "owner" | "manager" | "cashier" | "waiter" | "cook";
/** Orden en que se muestran los puestos. */
export const ROLES: readonly MemberRole[] = ["owner", "manager", "cashier", "waiter", "cook"];
/** Puestos cuyos permisos se pueden editar. Los del dueño son fijos (lo impone la base). */
export const EDITABLE_ROLES: readonly MemberRole[] = ["manager", "cashier", "waiter", "cook"];

/**
 * Puestos que entran con PIN (cuenta interna, sin correo): cajero, mesero y cocina. Un PIN de
 * 4 a 6 dígitos no debe dar poder de administración, así que gerentes y dueños tienen cuenta
 * con correo; la base (`pin_attempt`, 0042) tampoco deja entrar con PIN a otro puesto.
 */
export type StaffRole = "cashier" | "waiter" | "cook";
export const STAFF_ROLES: readonly StaffRole[] = ["cashier", "waiter", "cook"];

export const isMemberRole = (role: unknown): role is MemberRole =>
  typeof role === "string" && (ROLES as readonly string[]).includes(role);

export const isStaffRole = (role: unknown): role is StaffRole =>
  typeof role === "string" && (STAFF_ROLES as readonly string[]).includes(role);
