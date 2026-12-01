// Modelo puro del menú de navegación (sin React ni servidor): qué grupos y enlaces ve cada puesto
// según sus permisos reales. Es comodidad de la pantalla: las páginas y las acciones vuelven a
// exigir el permiso. Los permisos salen de `nav-links.ts` y de las pantallas de cada sección.

import {
  CLOCK_VIEW_PERMISSION,
  CUSTOMERS_PERMISSION,
  INVENTORY_PERMISSION,
  REPORTS_PERMISSION,
  SETTINGS_PERMISSION,
  SHIFT_PERMISSION,
  STAFF_PERMISSION,
} from "@/lib/auth/nav-links";
import type { MemberRole } from "@/lib/auth/roles";
import { CATALOG_PERMISSION } from "@/lib/catalog/access";

export type IconName =
  | "home"
  | "cash"
  | "receipt"
  | "shift"
  | "chart"
  | "box"
  | "tag"
  | "list"
  | "percent"
  | "table"
  | "users"
  | "clock"
  | "calendar"
  | "summary"
  | "kitchen"
  | "settings"
  | "store"
  | "printer"
  | "device"
  | "coins"
  | "shield"
  | "key"
  | "sales"
  | "basket";

export type NavItem = { id: string; href: string; labelKey: string; icon: IconName };
export type NavGroup = { id: string; labelKey: string; icon: IconName; items: NavItem[] };

export type NavInput = {
  role: MemberRole;
  permissions: string[];
  /** Cuenta con correo (no una cuenta interna de PIN). */
  hasEmailSession: boolean;
  kitchenMode: "printer" | "screen";
  /** Negocio actual: las pantallas que eligen negocio con `?org=` lo reciben en su enlace. */
  orgId?: string | null;
};

/** Pantallas que leen `?org=` para elegir negocio (las demás usan el de la sesión). */
export const ORG_SCOPED: ReadonlySet<string> = new Set([
  "reportes", "productos", "categorias", "opciones", "impuestos", "promociones", "mesas",
  "cocina", "negocio", "impresion", "ajustes-cocina", "dispositivos", "permisos", "pin-autorizacion",
  "clientes", "clientes_programa",
  "inventario_insumos", "inventario_recetas", "inventario_costos",
  "inventario_existencias", "inventario_compras", "inventario_conteos",
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Permisos de caja y cocina que no tienen constante en `nav-links.ts`. */
const ORDER_PERMISSION = "order.manage";
const PAYMENT_PERMISSION = "payment.take";
const KITCHEN_PERMISSION = "kitchen.manage";

/** Puestos que trabajan en Ventas y pueden consultar la carta. */
const SALES_ROLES: readonly MemberRole[] = ["owner", "manager", "cashier", "waiter"];

export type GroupId = "ventas" | "clientes" | "reportes" | "catalogo" | "inventario" | "equipo" | "cocina" | "ajustes";

/** Orden y datos fijos de los grupos. */
export const GROUPS: readonly { id: GroupId; icon: IconName }[] = [
  { id: "ventas", icon: "sales" },
  { id: "clientes", icon: "coins" },
  { id: "reportes", icon: "chart" },
  { id: "catalogo", icon: "box" },
  { id: "inventario", icon: "basket" },
  { id: "equipo", icon: "users" },
  { id: "cocina", icon: "kitchen" },
  { id: "ajustes", icon: "settings" },
];

type Ctx = { role: MemberRole; has: (key: string) => boolean; admin: boolean; email: boolean; kitchenMode: "printer" | "screen" };

type Def = { id: string; href: string; icon: IconName; group: GroupId; show: (c: Ctx) => boolean };

/** Todas las pantallas del menú, en el orden en que aparecen dentro de su grupo. */
export const NAV_DEFS: readonly Def[] = [
  { id: "caja", href: "/caja", icon: "cash", group: "ventas", show: (c) => c.has(ORDER_PERMISSION) },
  { id: "ventas", href: "/caja/ventas", icon: "receipt", group: "ventas", show: (c) => c.has(PAYMENT_PERMISSION) },
  { id: "turno", href: "/caja/turno", icon: "shift", group: "ventas", show: (c) => c.has(SHIFT_PERMISSION) },
  // Estación de impresión: la computadora que imprime las comandas de la sucursal (necesita cobrar).
  { id: "estacion", href: "/estacion", icon: "printer", group: "ventas", show: (c) => c.has(PAYMENT_PERMISSION) },
  // Carta de solo lectura: para quien trabaja en Ventas (dueño, gerente, cajero, mesero) y tiene algún permiso de caja.
  { id: "menu", href: "/menu", icon: "list", group: "ventas", show: (c) => SALES_ROLES.includes(c.role) && (c.has(ORDER_PERMISSION) || c.has(PAYMENT_PERMISSION) || c.has(SHIFT_PERMISSION)) },

  // Clientes y programa de sellos: solo dueño y gerente con correo (la base exige correo para `customer.manage`).
  { id: "clientes", href: "/clientes", icon: "users", group: "clientes", show: (c) => c.admin && c.email && c.has(CUSTOMERS_PERMISSION) },
  { id: "clientes_programa", href: "/clientes/programa", icon: "tag", group: "clientes", show: (c) => c.admin && c.email && c.has(CUSTOMERS_PERMISSION) },

  // Los reportes son solo para cuentas con correo (la base rechaza a las de PIN).
  { id: "reportes", href: "/reportes", icon: "chart", group: "reportes", show: (c) => c.admin && c.email && c.has(REPORTS_PERMISSION) },

  { id: "productos", href: "/catalog/products", icon: "box", group: "catalogo", show: (c) => c.admin && c.has(CATALOG_PERMISSION) },
  { id: "categorias", href: "/catalog/categories", icon: "tag", group: "catalogo", show: (c) => c.admin && c.has(CATALOG_PERMISSION) },
  { id: "opciones", href: "/catalog/options", icon: "list", group: "catalogo", show: (c) => c.admin && c.has(CATALOG_PERMISSION) },
  { id: "impuestos", href: "/catalog/taxes", icon: "percent", group: "catalogo", show: (c) => c.admin && c.has(CATALOG_PERMISSION) },
  { id: "promociones", href: "/catalog/promotions", icon: "tag", group: "catalogo", show: (c) => c.admin && c.has(CATALOG_PERMISSION) },
  { id: "mesas", href: "/catalog/tables", icon: "table", group: "catalogo", show: (c) => c.admin && c.has(CATALOG_PERMISSION) },

  // Costos y recetas son solo para dueño y gerente con correo: `inventory.view` solo se puede dar a cuentas con correo (la base lo exige).
  { id: "inventario_insumos", href: "/inventario/insumos", icon: "box", group: "inventario", show: (c) => c.admin && c.email && c.has(INVENTORY_PERMISSION) },
  { id: "inventario_recetas", href: "/inventario/recetas", icon: "list", group: "inventario", show: (c) => c.admin && c.email && c.has(INVENTORY_PERMISSION) },
  { id: "inventario_costos", href: "/inventario/costos", icon: "coins", group: "inventario", show: (c) => c.admin && c.email && c.has(INVENTORY_PERMISSION) },
  { id: "inventario_existencias", href: "/inventario/existencias", icon: "basket", group: "inventario", show: (c) => c.admin && c.email && c.has(INVENTORY_PERMISSION) },
  { id: "inventario_compras", href: "/inventario/compras", icon: "receipt", group: "inventario", show: (c) => c.admin && c.email && c.has(INVENTORY_PERMISSION) },
  { id: "inventario_conteos", href: "/inventario/conteos", icon: "summary", group: "inventario", show: (c) => c.admin && c.email && c.has(INVENTORY_PERMISSION) },

  { id: "presentes", href: "/equipo/presentes", icon: "users", group: "equipo", show: (c) => c.admin && c.has(CLOCK_VIEW_PERMISSION) },
  { id: "checadas", href: "/equipo/checadas", icon: "clock", group: "equipo", show: (c) => c.admin && c.has(CLOCK_VIEW_PERMISSION) },
  { id: "horarios", href: "/equipo/horarios", icon: "calendar", group: "equipo", show: (c) => c.admin && c.has(CLOCK_VIEW_PERMISSION) },
  { id: "resumen", href: "/equipo/resumen", icon: "summary", group: "equipo", show: (c) => c.admin && c.has(CLOCK_VIEW_PERMISSION) },
  { id: "empleados", href: "/equipo/empleados", icon: "users", group: "equipo", show: (c) => c.admin && c.has(STAFF_PERMISSION) },

  // La pantalla de cocina solo tiene sentido en modo "screen"; el cocinero siempre conserva su única pantalla.
  { id: "cocina", href: "/cocina", icon: "kitchen", group: "cocina", show: (c) => c.has(KITCHEN_PERMISSION) && (c.role === "cook" || c.kitchenMode === "screen") },

  { id: "negocio", href: "/settings/negocio", icon: "store", group: "ajustes", show: (c) => c.admin && c.email },
  { id: "impresion", href: "/settings/impresion", icon: "printer", group: "ajustes", show: (c) => c.admin && c.email },
  { id: "ajustes-cocina", href: "/settings/cocina", icon: "kitchen", group: "ajustes", show: (c) => c.admin && c.email },
  { id: "dispositivos", href: "/dispositivos", icon: "device", group: "ajustes", show: (c) => c.admin && c.email },
  { id: "propinas", href: "/settings/tips", icon: "coins", group: "ajustes", show: (c) => c.admin && c.has(SETTINGS_PERMISSION) },
  { id: "permisos", href: "/settings/permissions", icon: "shield", group: "ajustes", show: (c) => c.admin && c.has(SETTINGS_PERMISSION) },
  { id: "pin-autorizacion", href: "/settings/authorization-pin", icon: "key", group: "ajustes", show: (c) => c.admin && c.email },
];

/** Menú cuando no se pudieron leer los permisos: sin grupos (solo quedan Inicio y Cerrar sesión). */
export const MINIMAL_NAV: NavGroup[] = [];

/**
 * Menú de quien mira. Solo incluye lo permitido y omite los grupos vacíos. Cajero, mesero y cocina
 * nunca reciben grupos de administración, aunque se les haya dado el permiso (sus pantallas son
 * Caja y Cocina; las páginas siguen decidiendo).
 */
export function buildNav(input: NavInput): NavGroup[] {
  const perms = Array.isArray(input.permissions) ? input.permissions : [];
  const ctx: Ctx = {
    role: input.role,
    has: (key) => perms.includes(key),
    admin: input.role === "owner" || input.role === "manager",
    email: input.hasEmailSession === true,
    kitchenMode: input.kitchenMode,
  };
  const org = typeof input.orgId === "string" && UUID.test(input.orgId) ? input.orgId.toLowerCase() : null;
  const out: NavGroup[] = [];
  for (const g of GROUPS) {
    const items: NavItem[] = NAV_DEFS.filter((d) => d.group === g.id && d.show(ctx)).map((d) => ({
      id: d.id,
      href: org && ORG_SCOPED.has(d.id) ? `${d.href}?org=${org}` : d.href,
      labelKey: `nav.items.${d.id}`,
      icon: d.icon,
    }));
    if (items.length > 0) out.push({ id: g.id, labelKey: `nav.groups.${g.id}`, icon: g.icon, items });
  }
  return out;
}
