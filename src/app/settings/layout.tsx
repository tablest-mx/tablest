import PlatformFooter from "@/components/PlatformFooter";

/** Marco común de los ajustes: cada pantalla sigue pidiendo su sesión y permisos; aquí solo el pie de marca. */
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <PlatformFooter />
    </>
  );
}
