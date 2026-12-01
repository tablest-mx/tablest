import AdminFrame from "@/components/shell/AdminFrame";

/** Marco de Clientes: el shell de administración; cada pantalla sigue exigiendo sesión con correo y permiso. */
export default function ClientesLayout({ children }: { children: React.ReactNode }) {
  return <AdminFrame>{children}</AdminFrame>;
}
