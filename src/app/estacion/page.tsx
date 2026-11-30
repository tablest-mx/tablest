import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { errorText } from "@/components/ui/classes";
import { isStaffAccount } from "@/lib/auth/accounts";
import { requirePrintCtx } from "@/lib/print/stations-context";
import { listStations } from "@/lib/print/stations-service";
import { createServerClient } from "@/lib/supabase/server";
import StationRunner from "./_components/StationRunner";

/**
 * Estación de impresión: la pantalla que reclama las comandas de la sucursal y las imprime. Exige
 * un equipo vinculado y una sesión con `payment.take` u `order.manage` (`requirePrintCtx`: el
 * negocio y la sucursal salen de la vinculación, nunca de la dirección). Imprime la estación por
 * omisión de la sucursal ("Cocina"). Como la tablet de cocina, queda encendida durante el servicio
 * (`keepAwake`: bloqueo por inactividad largo), porque un bloqueo corto la dejaría sin imprimir.
 */
export default async function StationPage() {
  const t = await getTranslations("print.station");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const shell = (body: React.ReactNode) => (
    <main className="mx-auto flex w-full min-w-0 max-w-3xl flex-1 flex-col gap-5 px-4 py-6">
      <DeviceIdleLock keepAwake />
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      {body}
    </main>
  );
  const problem = (message: string) =>
    shell(
      <p role="alert" className={errorText}>
        {message}
      </p>,
    );

  const ctx = await requirePrintCtx();
  if (!ctx.ok) return problem(t(`errors.${ctx.error}`));
  const stations = await listStations(ctx.data);
  if (!stations.ok) return problem(t(`errors.${stations.error}`));

  const printers = stations.data.filter((s) => s.kind === "printer" && s.active);
  const station = printers.find((s) => s.isDefault) ?? printers[0];
  if (!station) return problem(t("noStation"));

  return shell(
    <StationRunner
      // Otra estación o sucursal: el ciclo empieza de cero.
      key={station.id}
      stationId={station.id}
      stationName={station.name}
      orgId={ctx.data.orgId}
      // El ticket de prueba solo lo abre dueño o gerente con correo.
      canTest={!isStaffAccount(auth.user)}
    />,
  );
}
