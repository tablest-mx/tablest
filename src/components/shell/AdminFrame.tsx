import type { ReactNode } from "react";
import PlatformFooter from "@/components/PlatformFooter";
import { loadShell } from "@/lib/nav/load-shell";
import AdminShell from "./AdminShell";

/**
 * Marco compartido de las secciones de administración (lo usan los layouts de dashboard, catalog,
 * equipo, reportes, settings, dispositivos y staff). Lee sesión y permisos una vez (`loadShell`) y
 * pasa el menú ya filtrado. No pone el elemento main (cada pantalla trae el suyo) y es el único que pinta
 * el pie de la plataforma.
 */
export default async function AdminFrame({ children }: { children: ReactNode }) {
  const { nav, business, user } = await loadShell();
  return (
    <AdminShell nav={nav} business={business} user={user}>
      {children}
      <PlatformFooter />
    </AdminShell>
  );
}
