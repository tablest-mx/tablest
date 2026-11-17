import { getTranslations } from "next-intl/server";
import { catalogImageUrl } from "@/lib/catalog/image-url";
import { listCategories } from "@/lib/catalog/service-core";
import CategoriesManager from "../_components/CategoriesManager";
import OrgHeader from "../_components/OrgHeader";
import { loadCatalogPage } from "../_lib/page-context";

/** Categorías: crear, renombrar, ordenar, ocultar y poner imagen. Incluye las ocultas (atenuadas). */
export default async function CategoriesPage({ searchParams }: PageProps<"/catalog/categories">) {
  const t = await getTranslations("catalog");
  const { orgs, org, ctx } = await loadCatalogPage(searchParams);
  if (!org) return <p>{t("noBusiness")}</p>;
  const header = <OrgHeader orgs={orgs} org={org} path="/catalog/categories" />;
  if (!ctx) {
    return (
      <>
        {header}
        <p role="alert">{t("noAccess")}</p>
      </>
    );
  }
  const res = await listCategories(ctx);
  return (
    <>
      {header}
      <h2 className="text-xl font-semibold">{t("categories.title")}</h2>
      <p className="text-sm text-ink-2">{t("categories.hint")}</p>
      {res.ok ? (
        // `key`: al cambiar de negocio se reinicia el estado del formulario.
        <CategoriesManager
          key={org.id}
          orgId={org.id}
          categories={res.data.map((c) => ({
            id: c.id,
            name: c.name,
            active: c.active,
            imageUrl: catalogImageUrl(c.image_path),
          }))}
        />
      ) : (
        <p role="alert">{t(`errors.${res.error}`)}</p>
      )}
    </>
  );
}
