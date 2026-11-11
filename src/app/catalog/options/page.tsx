import { getTranslations } from "next-intl/server";
import { listGroups } from "@/lib/catalog/service-options";
import OrgHeader from "../_components/OrgHeader";
import { loadCatalogPage } from "../_lib/page-context";
import OptionsManager from "./_components/OptionsManager";

/** Grupos de opciones del negocio con sus secciones y opciones (también las ocultas). */
export default async function OptionsPage({ searchParams }: PageProps<"/catalog/options">) {
  const t = await getTranslations("catalog");
  const { orgs, org, ctx } = await loadCatalogPage(searchParams);
  if (!org) return <p>{t("noBusiness")}</p>;
  const header = <OrgHeader orgs={orgs} org={org} path="/catalog/options" />;
  if (!ctx) {
    return (
      <>
        {header}
        <p role="alert">{t("noAccess")}</p>
      </>
    );
  }
  const res = await listGroups(ctx);
  return (
    <>
      {header}
      <h2 className="text-xl font-semibold">{t("options.title")}</h2>
      <p className="text-sm opacity-80">{t("options.hint")}</p>
      {res.ok ? (
        <OptionsManager
          key={org.id}
          orgId={org.id}
          groups={res.data.map((g) => ({
            id: g.id,
            name: g.name,
            minSelect: g.min_select,
            maxSelect: g.max_select,
            active: g.active,
            sections: g.sections.map((s) => ({ id: s.id, name: s.name })),
            modifiers: g.modifiers.map((m) => ({
              id: m.id,
              name: m.name,
              priceCents: m.price_cents,
              sectionId: m.section_id,
              active: m.active,
            })),
          }))}
        />
      ) : (
        <p role="alert">{t(`errors.${res.error}`)}</p>
      )}
    </>
  );
}
