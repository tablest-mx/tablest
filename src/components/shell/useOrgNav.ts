"use client";

import { useSearchParams } from "next/navigation";
import { useMemo } from "react";
import type { NavGroup } from "@/lib/nav/menu";
import { currentOrgFrom, hrefWithOrg } from "@/lib/nav/org";

/**
 * Negocio de la dirección actual (`?org=`) o null. El menú del servidor trae enlaces con un solo
 * negocio; con esto el cliente conserva el que se está viendo (dueño de varios negocios).
 */
export function useCurrentOrg(): string | null {
  return currentOrgFrom(useSearchParams());
}

/** El menú con los enlaces de las pantallas por negocio apuntando al negocio actual. */
export function useOrgNav(nav: NavGroup[]): NavGroup[] {
  const org = useCurrentOrg();
  return useMemo(
    () => (org ? nav.map((g) => ({ ...g, items: g.items.map((i) => ({ ...i, href: hrefWithOrg(i.href, org) })) })) : nav),
    [nav, org],
  );
}
