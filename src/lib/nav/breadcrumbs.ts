// Miga de pan "Sección › Pantalla › Detalle" de una ruta (puro). Las claves son de i18n (`nav.*`).

import { activeGroupId, cleanPath, itemDefFor } from "./active";

export type Crumb = { labelKey: string; href?: string };

/**
 * Pantallas de una sección que no están en el menú: su nombre propio en la miga. `/staff`
 * (cuentas con correo y PIN) es de Equipo, pero el menú ya tiene "Empleados" (personas que checan).
 */
const OFF_MENU: readonly [string, string][] = [["/staff", "nav.crumbs.staff"]];

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

export function breadcrumbsFor(pathname: string): Crumb[] {
  const path = cleanPath(pathname);
  if (path === "/dashboard") return [{ labelKey: "nav.home" }];
  const def = itemDefFor(path);
  if (!def) {
    // Raíz de sección (/catalog, /equipo) o pantalla fuera del menú: al menos la sección.
    const group = activeGroupId(path);
    if (!group) return [];
    const crumbs: Crumb[] = [{ labelKey: `nav.groups.${group}` }];
    const extra = OFF_MENU.find(([prefix]) => under(path, prefix));
    if (extra) crumbs.push({ labelKey: extra[1] });
    return crumbs;
  }
  const crumbs: Crumb[] = [{ labelKey: `nav.groups.${def.group}` }];
  if (path === def.href) {
    crumbs.push({ labelKey: `nav.items.${def.id}` });
    return crumbs;
  }
  crumbs.push({ labelKey: `nav.items.${def.id}`, href: def.href });
  const rest = path.slice(def.href.length).split("/").filter(Boolean);
  if (rest.length > 0) crumbs.push({ labelKey: rest[0] === "new" ? "nav.crumbs.new" : "nav.crumbs.detail" });
  return crumbs;
}
