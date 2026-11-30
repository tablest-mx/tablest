import { getTranslations } from "next-intl/server";

/**
 * Pantalla base de "recetas": solo el título y "próximamente". La pantalla real reemplaza este archivo
 * completo (debe llamar a `loadInventoryAccess` de `../_lib/access` y pintar `AccessNotice` si no hay acceso).
 */
export default async function RecetasPage() {
  const t = await getTranslations("inventario");
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xl font-semibold">{t("tabs.recetas")}</h2>
      <p className="text-sm text-ink-2">{t("comingSoon")}</p>
    </section>
  );
}
