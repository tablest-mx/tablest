// Qué grupo y qué enlace del menú corresponden a una ruta (puro).

import { NAV_DEFS, type GroupId, type NavItem } from "./menu";

/** Ruta sin query, hash ni barra final. */
export function cleanPath(pathname: string): string {
  const base = pathname.split(/[?#]/)[0] || "/";
  return base.length > 1 ? base.replace(/\/+$/, "") || "/" : base;
}

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/** Prefijos de cada grupo (los más largos primero no hacen falta: no se cruzan). */
const GROUP_PREFIXES: readonly [string, GroupId][] = [
  ["/caja", "ventas"],
  ["/menu", "ventas"],
  ["/estacion", "ventas"],
  ["/clientes", "clientes"],
  ["/reportes", "reportes"],
  ["/catalog", "catalogo"],
  ["/inventario", "inventario"],
  ["/equipo", "equipo"],
  ["/staff", "equipo"],
  ["/cocina", "cocina"],
  ["/settings", "ajustes"],
  ["/dispositivos", "ajustes"],
];

/** Grupo al que pertenece la ruta, o null (inicio y rutas desconocidas). */
export function activeGroupId(pathname: string): GroupId | null {
  const path = cleanPath(pathname);
  for (const [prefix, group] of GROUP_PREFIXES) if (under(path, prefix)) return group;
  return null;
}

/** Rutas propias de cada ítem cuando su `href` solo no basta (Caja es prefijo de Ventas y Turno). */
const EXTRA_PREFIXES: Record<string, readonly string[]> = {
  caja: ["/caja/cuenta"],
  ventas: ["/caja/venta"],
};

/** ¿Es este el enlace de la pantalla actual? Solo uno por ruta. */
export function isItemActive(pathname: string, item: Pick<NavItem, "id" | "href">): boolean {
  const path = cleanPath(pathname);
  // /clientes/programa es su propia pantalla: no enciende "Clientes" (la lista y las fichas sí).
  if (item.id === "clientes" && under(path, "/clientes/programa")) return false;
  if (item.id === "caja") return path === "/caja" || EXTRA_PREFIXES.caja.some((p) => under(path, p));
  return under(path, cleanPath(item.href)) || (EXTRA_PREFIXES[item.id] ?? []).some((p) => under(path, p));
}

/** Definición del ítem de menú al que pertenece la ruta, si existe. */
export function itemDefFor(pathname: string) {
  const path = cleanPath(pathname);
  return NAV_DEFS.find((d) => isItemActive(path, d)) ?? null;
}
