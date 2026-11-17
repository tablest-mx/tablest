import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { teamErrorKey } from "@/lib/clock/team-view";
import { btnPrimary, errorText } from "@/app/caja/_components/ui";

/** Error de carga de una pantalla de /equipo. `no_device` ofrece vincular la computadora. */
export default async function TeamError({ error }: { error: string }) {
  const t = await getTranslations("equipo");
  const key = teamErrorKey(error);
  return (
    <div className="flex flex-col items-start gap-3">
      <p role="alert" className={errorText}>
        {t(`errors.${key}`)}
      </p>
      {key === "no_device" && (
        <Link href="/caja/link" className={btnPrimary}>
          {t("linkComputer")}
        </Link>
      )}
    </div>
  );
}
