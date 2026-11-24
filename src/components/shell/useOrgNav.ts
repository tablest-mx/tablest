"use client";

import { useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { currentOrgFrom } from "@/lib/nav/org";
import { activeShell, type ActiveShell, type ShellData } from "@/lib/nav/shell";

/** Negocio de la dirección actual (`?org=`, solo si es un UUID) o null. */
export function useCurrentOrg(): string | null {
  return currentOrgFrom(useSearchParams());
}

/**
 * El shell del negocio que se ve: el de `?org=` si quien mira opera en él; si no, el negocio por
 * omisión. Se recalcula al navegar (los layouts del servidor no se vuelven a pintar).
 */
export function useActiveShell(data: ShellData): ActiveShell {
  const org = useCurrentOrg();
  return useMemo(() => activeShell(data, org), [data, org]);
}
