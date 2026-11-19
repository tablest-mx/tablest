import AdminFrame from "@/components/shell/AdminFrame";

/** Marco común de los ajustes: cada pantalla sigue pidiendo su sesión y permisos; aquí solo el shell de administración. */
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return <AdminFrame>{children}</AdminFrame>;
}
