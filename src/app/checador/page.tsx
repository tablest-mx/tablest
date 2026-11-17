import { getTranslations } from "next-intl/server";
import Link from "next/link";
import LocaleToggle from "@/components/LocaleToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { readDevice } from "@/lib/auth/session";
import { clockScreen } from "@/lib/clock/screen";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";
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
    <main className="flex flex-1 flex-col items-center justify-center gap-6 p-4 sm:p-8">
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      {screen === "signed_in" ? (
        <div className="flex max-w-sm flex-col items-center gap-3 text-center">
          <p role="alert" className="font-medium">
            {t("signedIn.title")}
          </p>
          <p className="text-sm opacity-80">{t("signedIn.body")}</p>
          <form action={closeSessionForClockAction} className="w-full">
            <button
              type="submit"
              className="min-h-12 w-full rounded-lg bg-foreground px-4 py-3 font-medium text-background"
            >
              {t("signedIn.submit")}
            </button>
          </form>
        </div>
      ) : screen === "no_device" ? (
        <div className="flex max-w-sm flex-col items-center gap-3 text-center">
          <p className="font-medium">{t("noDevice.title")}</p>
          <p className="text-sm opacity-80">{t("noDevice.body")}</p>
          <Link
            href="/caja/link"
            className="inline-flex min-h-11 items-center rounded-lg border border-foreground/30 px-4 py-2 underline"
          >
            {t("noDevice.link")}
          </Link>
        </div>
      ) : screen === "invalid_link" || !timezone ? (
        <div className="flex max-w-sm flex-col items-center gap-3 text-center">
          <p role="alert">{t("invalidLink")}</p>
          <Link
            href="/caja/link"
            className="inline-flex min-h-11 items-center rounded-lg border border-foreground/30 px-4 py-2 underline"
          >
            {t("noDevice.link")}
          </Link>
        </div>
      ) : (
        <ClockPad timezone={timezone} />
      )}
      <div className="flex items-center gap-3">
        <ThemeToggle />
        <LocaleToggle />
      </div>
    </main>
  );
}
