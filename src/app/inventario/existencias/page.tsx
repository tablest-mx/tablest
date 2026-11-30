import { getTranslations } from "next-intl/server";
import type { SearchParams } from "@/lib/inventory/access-state";
import AccessNotice from "../_components/AccessNotice";
import { loadInventoryAccess } from "../_lib/access";

/** Pantalla base de la pestaña "Existencias" (aún sin contenido): otra tarea la reemplaza. */
export default async function ExistenciasPage({ searchParams }: { searchParams?: Promise<SearchParams> }) {
  const access = await loadInventoryAccess(await searchParams);
  if (access.state !== "ok") return <AccessNotice state={access} />;
  const t = await getTranslations("inventario");
  return (
    <section aria-labelledby="existencias-title" className="flex flex-col gap-2">
      <h2 id="existencias-title" className="text-xl font-semibold">
        {t("tabs.existencias")}
      </h2>
      <p role="status" className="text-sm text-ink-2">
        {t("comingSoon")}
      </p>
    </section>
  );
}
