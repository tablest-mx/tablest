import AdminFrame from "@/components/shell/AdminFrame";

/** Marco de Empleados (/staff): el shell de administración; la página sigue exigiendo `staff.manage`. */
export default function StaffLayout({ children }: { children: React.ReactNode }) {
  return <AdminFrame>{children}</AdminFrame>;
}
