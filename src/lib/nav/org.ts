// Negocio actual en los enlaces del menú (puro). El menú se arma en el servidor con UN negocio (el
// de la caja vinculada o el primero), pero un dueño de varios negocios puede estar viendo otro con
// `?org=` en la dirección. Para que el menú no lo pierda al navegar, el cliente reescribe ese
// parámetro en los enlaces de las pantallas que lo leen.

import { NAV_DEFS, ORG_SCOPED } from "./menu";
import { cleanPath } from "./active";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Negocio de la dirección actual (`?org=`), en minúsculas, o null si falta o no es un UUID. */
export function currentOrgFrom(params: { get(name: string): string | null } | null | undefined): string | null {
  const raw = params?.get("org");
  return typeof raw === "string" && UUID.test(raw) ? raw.toLowerCase() : null;
}

/** Pantalla del menú a la que pertenece una ruta (la de prefijo más largo). */
function defForPath(path: string) {
  let best: (typeof NAV_DEFS)[number] | null = null;
  for (const d of NAV_DEFS) {
    if (path === d.href || path.startsWith(`${d.href}/`)) {
      if (!best || d.href.length > best.href.length) best = d;
    }
  }
  return best;
}

/**
 * Enlace con el negocio actual: si la pantalla de destino elige negocio con `?org=`, se le pone (o
 * se reemplaza) el de la dirección actual. Lo demás (caja, equipo, inicio) y los negocios que no
 * sean un UUID válido quedan tal cual. Solo toca enlaces internos de una sola ruta.
 */
export function hrefWithOrg(href: string, org: string | null): string {
  if (!org || !UUID.test(org)) return href;
  const [rest, hash = ""] = href.split("#");
  const [pathPart, query = ""] = rest.split("?");
  const def = defForPath(cleanPath(pathPart));
  if (!def || !ORG_SCOPED.has(def.id)) return href;
  const q = new URLSearchParams(query);
  q.set("org", org.toLowerCase());
  return `${pathPart}?${q.toString()}${hash ? `#${hash}` : ""}`;
}
