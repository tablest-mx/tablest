// Piezas puras de la integración del shell: permisos que se leen para el menú, menú seguro
// (nunca rompe la página), accesos rápidos del tablero y rango de "hoy". Sin React ni servidor.

import {
  REPORTS_PERMISSION,
  SETTINGS_PERMISSION,
  SHIFT_PERMISSION,
  STAFF_PERMISSION,
  CLOCK_VIEW_PERMISSION,
  CUSTOMERS_PERMISSION,
  INVENTORY_PERMISSION,
} from "@/lib/auth/nav-links";
import { CATALOG_PERMISSION } from "@/lib/catalog/access";
import { isTimeZone, localDate, localMidnight } from "@/lib/reports/periods";
import type { MemberRole } from "@/lib/auth/roles";
import { buildNav, MINIMAL_NAV, ORG_SCOPED, type NavGroup, type NavInput, type NavItem } from "./menu";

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
  INVENTORY_PERMISSION,
  CUSTOMERS_PERMISSION,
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

// ---------------------------------------------------------------------------
// Negocio activo del shell
// ---------------------------------------------------------------------------

type KitchenModeLite = NavInput["kitchenMode"];
type Person = { name: string; roleLabel: string };
type Business = { name: string; logoUrl: string | null };

/** Lo que el shell sabe de UN negocio de quien mira (su puesto y permisos en ESE negocio). */
export type ShellOrg = {
  orgId: string;
  role: MemberRole;
  permissions: string[];
  kitchenMode: KitchenModeLite;
  nav: NavGroup[];
  business: Business;
  user: Person;
};

/**
 * Datos del shell para la petición: un renglón por negocio en el que quien mira puede operar
 * (con correo: todas sus membresías activas; con PIN: solo el negocio de su caja vinculada) y el
 * negocio por omisión (el de la caja vinculada si es suyo; si no, el primero).
 */
export type ShellData = {
  orgs: ShellOrg[];
  defaultOrgId: string | null;
  hasEmailSession: boolean;
  /** Usuario a mostrar si no hay negocio (correo de la cuenta). */
  fallbackUser: Person;
};

/** El shell visto desde un negocio: lo que reciben el marco, el tablero y las pantallas. */
export type ActiveShell = {
  nav: NavGroup[];
  business: Business;
  user: Person;
  role: MemberRole | null;
  orgId: string | null;
  permissions: string[];
  hasEmailSession: boolean;
  kitchenMode: KitchenModeLite;
};

/** Arma el renglón de un negocio (con su menú ya filtrado). */
export function shellOrgFrom(input: {
  orgId: string;
  role: MemberRole;
  permissions: string[];
  hasEmailSession: boolean;
  kitchenMode: KitchenModeLite;
  business: Business;
  user: Person;
}): ShellOrg {
  const orgId = input.orgId.toLowerCase();
  return {
    orgId,
    role: input.role,
    permissions: [...input.permissions],
    kitchenMode: input.kitchenMode,
    nav: buildNavSafe(
      { role: input.role, permissions: input.permissions, hasEmailSession: input.hasEmailSession, kitchenMode: input.kitchenMode },
      orgId,
    ),
    business: input.business,
    user: input.user,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Negocio activo: el de `?org=` si es un UUID y quien mira opera en él; si no (falta, inválido o
 * ajeno), el negocio por omisión. Un `org` ajeno nunca aporta menú ni permisos: solo se eligen
 * renglones que ya son de quien mira.
 */
export function activeShell(data: ShellData, org?: string | null): ActiveShell {
  const wanted = typeof org === "string" && UUID.test(org) ? org.toLowerCase() : null;
  const pick =
    (wanted ? data.orgs.find((o) => o.orgId === wanted) : undefined) ??
    data.orgs.find((o) => o.orgId === data.defaultOrgId?.toLowerCase());
  if (!pick) {
    return {
      nav: MINIMAL_NAV,
      business: { name: "", logoUrl: null },
      user: data.fallbackUser,
      role: null,
      orgId: null,
      permissions: [],
      hasEmailSession: data.hasEmailSession,
      kitchenMode: "printer",
    };
  }
  return {
    nav: pick.nav,
    business: pick.business,
    user: pick.user,
    role: pick.role,
    orgId: pick.orgId,
    permissions: pick.permissions,
    hasEmailSession: data.hasEmailSession,
    kitchenMode: pick.kitchenMode,
  };
}

export type DashboardQuick = NavItem & { business: string | null };
export type DashboardLinks = {
  /** Accesos rápidos; `business` lleva el nombre del negocio cuando el acceso es de OTRO negocio. */
  quick: DashboardQuick[];
  staff: { href: string; business: string | null } | null;
  /** Cifras del día: solo del negocio activo, con correo y `reports.view` en él. */
  showFigures: boolean;
};

const isAdmin = (role: MemberRole | null) => role === "owner" || role === "manager";

/**
 * Accesos del tablero por negocio (como antes del menú lateral): primero lo que permite el
 * negocio activo; lo que no, del primer otro negocio de quien mira que lo permita. De otro negocio
 * solo llegan pantallas que eligen negocio con `?org=` (su enlace lo lleva), nunca caja ni equipo,
 * que dependen de la caja vinculada o de la sesión. Una sesión con PIN solo ve su negocio.
 */
export function dashboardLinks(data: ShellData, active: ActiveShell): DashboardLinks {
  if (!active.orgId) return { quick: [], staff: null, showFigures: false };
  const others = data.hasEmailSession ? data.orgs.filter((o) => o.orgId !== active.orgId) : [];
  const own = new Map(active.nav.flatMap((g) => g.items).map((i) => [i.id, i]));
  const quick: DashboardQuick[] = [];
  for (const id of QUICK_IDS) {
    const mine = own.get(id);
    if (mine) {
      quick.push({ ...mine, business: null });
      continue;
    }
    if (!ORG_SCOPED.has(id)) continue;
    for (const o of others) {
      const item = o.nav.flatMap((g) => g.items).find((i) => i.id === id);
      if (item) {
        quick.push({ ...item, business: o.business.name });
        break;
      }
    }
  }

  let staff: DashboardLinks["staff"] = null;
  if (isAdmin(active.role) && active.permissions.includes(STAFF_PERMISSION)) {
    staff = { href: `/staff?org=${active.orgId}`, business: null };
  } else {
    const o = others.find((x) => isAdmin(x.role) && x.permissions.includes(STAFF_PERMISSION));
    if (o) staff = { href: `/staff?org=${o.orgId}`, business: o.business.name };
  }

  return {
    quick,
    staff,
    showFigures: active.hasEmailSession && active.permissions.includes(REPORTS_PERMISSION),
  };
}

/** Rango de "hoy" en la zona de la sucursal: de su medianoche local a ahora. `null` si la zona no sirve. */
export function todayRange(now: Date, timeZone: string): { from: Date; to: Date } | null {
  if (!isTimeZone(timeZone)) return null;
  return { from: localMidnight(localDate(now, timeZone), timeZone), to: now };
}
