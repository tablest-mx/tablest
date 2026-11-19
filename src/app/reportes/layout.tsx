import PlatformFooter from "@/components/PlatformFooter";

/** Marco común de los reportes: cada pantalla sigue pidiendo su sesión y permisos; aquí solo el pie de marca. */
export default function ReportsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <PlatformFooter />
    </>
  );
}
