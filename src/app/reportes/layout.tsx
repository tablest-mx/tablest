import AdminFrame from "@/components/shell/AdminFrame";

/** Marco común de los reportes: cada pantalla sigue pidiendo su sesión y permisos; aquí solo el shell de administración. */
export default function ReportsLayout({ children }: { children: React.ReactNode }) {
  return <AdminFrame>{children}</AdminFrame>;
}
