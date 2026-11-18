import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import BusinessMark from "@/components/BusinessMark";
import LocaleToggle from "@/components/LocaleToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { getDeviceBrand } from "@/lib/branding/service";
import { listPinStaff } from "@/lib/auth/pin-access";
import { readDevice } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/server";
import { authCard, authLink, errorBox } from "@/components/ui/classes";
import PinPad from "./PinPad";

/**
 * Pantalla de PIN de la computadora de caja. Aquí no hay sesión de nadie, así que
 * los nombres se leen con la clave de servicio, y por eso se limita a lo mínimo:
 * solo empleados activos con PIN del negocio de la cookie de vinculación (firmada y
 * verificada), y solo su id y su nombre; de la marca, solo el nombre y el logo de color.
 */
export default async function UnlockPage() {
  const t = await getTranslations("caja.unlock");
  const device = await readDevice();
  if (!device) redirect("/login");

  const admin = createAdminClient();
  // La vinculación debe seguir apuntando a una sucursal real de ese negocio.
  const { data: branch } = await admin
    .from("branches")
    .select("name")
    .eq("id", device.branchId)
    .eq("org_id", device.orgId)
    .maybeSingle<{ name: string }>();
  const staff = branch ? await listPinStaff(admin, device.orgId) : [];
  // Nombre comercial y logo de color del negocio de la caja (cookie firmada y verificada), con URL
  // de 2 min; sin ellos, solo texto. Nunca la versión de ticket.
  const brand = branch ? await getDeviceBrand(admin, device.orgId) : null;

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 p-4 sm:p-8">
      <div className={`${authCard} text-center`}>
      {brand && (
        <div className="flex justify-center">
          <BusinessMark name={brand.displayName} logoUrl={brand.logoUrl} />
        </div>
      )}
      <h1 className="text-2xl font-semibold break-words">{t("title")}</h1>
      {!branch ? (
        <p role="alert" className={`${errorBox} w-full`}>
          {t("invalidLink")}
        </p>
      ) : staff.length === 0 ? (
        <p className="text-sm text-ink-2">{t("empty")}</p>
      ) : (
        <PinPad staff={staff} />
      )}
      <Link href="/login" className={authLink}>
        {t("emailLogin")}
      </Link>
      </div>
      <div className="flex items-center gap-3">
        <ThemeToggle />
        <LocaleToggle />
      </div>
    </main>
  );
}
