import AdminFrame from "@/components/shell/AdminFrame";

/** Marco del inicio: el mismo shell de administración (menú por rol y barra superior). */
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return <AdminFrame>{children}</AdminFrame>;
}
