// Miga de pan "Sección › Pantalla › Detalle" de una ruta (puro). Las claves son de i18n (`nav.*`).

import { cleanPath, itemDefFor } from "./active";

export type Crumb = { labelKey: string; href?: string };

export function breadcrumbsFor(pathname: string): Crumb[] {
  const path = cleanPath(pathname);
  if (path === "/dashboard") return [{ labelKey: "nav.home" }];
  const def = itemDefFor(path);
  if (!def) return [];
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
