import AdminFrame from "@/components/shell/AdminFrame";

/** Marco de Dispositivos: el shell de administración; la página sigue exigiendo sesión con correo. */
export default function DevicesLayout({ children }: { children: React.ReactNode }) {
  return <AdminFrame>{children}</AdminFrame>;
}
