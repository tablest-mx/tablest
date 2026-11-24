import AdminFrame from "@/components/shell/AdminFrame";
import { loadActiveShell } from "@/lib/nav/load-shell";

/**
 * Marco de la pantalla Menú. Dueño y gerente la ven dentro del shell de administración (barra
 * lateral y superior); cajero y mesero con el mismo diseño de la caja (sin barra lateral, con el
 * botón de menú que añade la propia página). La sesión y los permisos se exigen en la página.
 */
export default async function MenuLayout({ children }: { children: React.ReactNode }) {
  const { role } = await loadActiveShell();
  if (role === "owner" || role === "manager") return <AdminFrame>{children}</AdminFrame>;
  return <>{children}</>;
}
