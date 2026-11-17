import { getTranslations } from "next-intl/server";
import Link from "next/link";
import LocaleToggle from "@/components/LocaleToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { readDevice } from "@/lib/auth/session";
import { clockScreen } from "@/lib/clock/screen";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";
import { authCard, btn, btnPrimaryLg, errorBox } from "@/components/ui/classes";
import ClockPad from "./_components/ClockPad";
import { closeSessionForClockAction } from "./session-actions";

/**
 * Pantalla del reloj checador. No hay sesión de empleado: el negocio y la sucursal salen de la
 * cookie de vinculación firmada. Aquí solo se lee la zona horaria de esa sucursal (nada de
 * personas); quién checa se decide en el servidor con el PIN. Si hay una sesión abierta en este
 * navegador no se muestra el teclado: se pide cerrarla (`clockScreen`, revisión final I1).
 */
export default async function ClockPage() {
  const t = await getTranslations("checador");
  const device = await readDevice();

  // ¿Hay una sesión abierta en este navegador? El checador no convive con ella (I1).
  let signedIn = false;
  try {
    const { data } = await (await createServerClient()).auth.getUser();
    signedIn = data.user !== null;
  } catch {
    signedIn = false;
  }

  let timezone: string | null = null;
  if (device) {
    const { data: branch } = await createAdminClient()
      .from("branches")
      .select("timezone")
      .eq("org_id", device.orgId)
      .eq("id", device.branchId)
      .maybeSingle<{ timezone: string }>();
    timezone = branch?.timezone ?? null;
  }
  const screen = clockScreen({ hasDevice: device !== null, timezone, signedIn });

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 p-4 sm:p-8">
      <div className={`${authCard} text-center`}>
      <h1 className="text-2xl font-semibold break-words">{t("title")}</h1>
      {screen === "signed_in" ? (
        <div className="flex flex-col items-center gap-3 text-center">
          <p role="alert" className={`${errorBox} w-full`}>
            {t("signedIn.title")}
          </p>
          <p className="text-sm text-ink-2">{t("signedIn.body")}</p>
          <form action={closeSessionForClockAction} className="w-full">
            <button
              type="submit"
              className={`${btnPrimaryLg} w-full`}
            >
              {t("signedIn.submit")}
            </button>
          </form>
        </div>
      ) : screen === "no_device" ? (
        <div className="flex flex-col items-center gap-3 text-center">
          <p className="font-medium">{t("noDevice.title")}</p>
          <p className="text-sm text-ink-2">{t("noDevice.body")}</p>
          <Link
            href="/caja/link"
            className={btn}
          >
            {t("noDevice.link")}
          </Link>
        </div>
      ) : screen === "invalid_link" || !timezone ? (
        <div className="flex flex-col items-center gap-3 text-center">
          <p role="alert" className={`${errorBox} w-full`}>{t("invalidLink")}</p>
          <Link
            href="/caja/link"
            className={btn}
          >
            {t("noDevice.link")}
          </Link>
        </div>
      ) : (
        <ClockPad timezone={timezone} />
      )}
      </div>
      <div className="flex items-center gap-3">
        <ThemeToggle />
        <LocaleToggle />
      </div>
    </main>
  );
}
