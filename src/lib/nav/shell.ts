// Piezas puras de la integración del shell: permisos que se leen para el menú, menú seguro
// (nunca rompe la página), accesos rápidos del tablero y rango de "hoy". Sin React ni servidor.

import { REPORTS_PERMISSION, SETTINGS_PERMISSION, SHIFT_PERMISSION, STAFF_PERMISSION, CLOCK_VIEW_PERMISSION } from "@/lib/auth/nav-links";
import { CATALOG_PERMISSION } from "@/lib/catalog/access";
import { isTimeZone, localDate, localMidnight } from "@/lib/reports/periods";
import { buildNav, MINIMAL_NAV, type NavGroup, type NavInput, type NavItem } from "./menu";

/** Permisos que se consultan UNA vez por petición para armar el menú (las páginas vuelven a exigir el suyo). */
export const NAV_PERMISSION_KEYS = [
  "order.manage",
  "payment.take",
  SHIFT_PERMISSION,
  REPORTS_PERMISSION,
  CATALOG_PERMISSION,
  CLOCK_VIEW_PERMISSION,
  STAFF_PERMISSION,
  SETTINGS_PERMISSION,
  "kitchen.manage",
] as const;

/** Menú de quien mira; con datos ausentes o cualquier fallo, el menú mínimo (solo Inicio y Cerrar sesión). */
export function buildNavSafe(input: NavInput | null, orgId?: string | null): NavGroup[] {
  if (!input) return MINIMAL_NAV;
  try {
    return buildNav({ ...input, orgId: orgId ?? input.orgId });
  } catch {
    return MINIMAL_NAV;
  }
}

/** Pantallas que el tablero ofrece como acceso rápido, en este orden, si el menú del rol las incluye. */
const QUICK_IDS = ["caja", "ventas", "turno", "reportes", "productos", "presentes", "cocina", "negocio"] as const;

export function quickLinksFor(nav: NavGroup[]): NavItem[] {
  const all = new Map(nav.flatMap((g) => g.items).map((i) => [i.id, i]));
  return QUICK_IDS.flatMap((id) => {
    const item = all.get(id);
    return item ? [item] : [];
  });
}

/** Rango de "hoy" en la zona de la sucursal: de su medianoche local a ahora. `null` si la zona no sirve. */
export function todayRange(now: Date, timeZone: string): { from: Date; to: Date } | null {
  if (!isTimeZone(timeZone)) return null;
  return { from: localMidnight(localDate(now, timeZone), timeZone), to: now };
}
