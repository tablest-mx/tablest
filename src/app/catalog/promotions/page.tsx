import { getTranslations } from "next-intl/server";
import { listPromotions } from "@/lib/catalog/service-promotions";
import OrgHeader from "../_components/OrgHeader";
import { loadCatalogPage } from "../_lib/page-context";
import { loadProductChoices } from "./_lib/choices";
import PromotionsList from "./_components/PromotionsList";

/** Reglas de promoción del negocio (también las inactivas, atenuadas). */
export default async function PromotionsPage({ searchParams }: PageProps<"/catalog/promotions">) {
  const t = await getTranslations("catalog");
  const { orgs, org, ctx } = await loadCatalogPage(searchParams);
  if (!org) return <p>{t("noBusiness")}</p>;
  const header = <OrgHeader orgs={orgs} org={org} path="/catalog/promotions" />;
  if (!ctx) {
    return (
      <>
        {header}
        <p role="alert">{t("noAccess")}</p>
      </>
    );
  }
  const [promos, choices] = await Promise.all([listPromotions(ctx), loadProductChoices(ctx)]);
  if (!promos.ok || !choices.ok) {
    const error = !promos.ok ? promos.error : !choices.ok ? choices.error : "failed";
    return (
      <>
        {header}
        <p role="alert">{t(`errors.${error}`)}</p>
      </>
    );
  }
  const productNames: Record<string, string> = {};
  const sectionNames: Record<string, string> = {};
  for (const p of choices.data) {
    productNames[p.id] = p.name;
    for (const s of p.sections) sectionNames[s.id] = s.name;
  }
  return (
    <>
      {header}
      <h2 className="text-xl font-semibold">{t("promotions.title")}</h2>
      <p className="text-sm opacity-80">{t("promotions.hint")}</p>
      <p className="rounded-md border border-foreground/30 p-3 text-sm">{t("promotions.registerNote")}</p>
      <PromotionsList
        key={org.id}
        orgId={org.id}
        productNames={productNames}
        sectionNames={sectionNames}
        promotions={promos.data}
      />
    </>
  );
}
