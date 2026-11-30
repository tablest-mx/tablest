import { getTranslations } from "next-intl/server";

/**
 * Pantalla base de "insumos": solo el título y "próximamente". La pantalla real reemplaza este archivo
 * completo (debe llamar a `loadInventoryAccess` de `../_lib/access` y pintar `AccessNotice` si no hay acceso).
 */
export default async function InsumosPage() {
  const t = await getTranslations("inventario");
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xl font-semibold">{t("tabs.insumos")}</h2>
      <p className="text-sm text-ink-2">{t("comingSoon")}</p>
    </section>
  );
}
