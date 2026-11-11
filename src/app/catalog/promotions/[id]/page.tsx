import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isUuid } from "@/lib/catalog/service-core";
import { promotionToForm } from "@/lib/catalog/promo-form";
import { listPromotions } from "@/lib/catalog/service-promotions";
import OrgHeader from "../../_components/OrgHeader";
import { loadCatalogPage } from "../../_lib/page-context";
import PromotionForm from "../_components/PromotionForm";
import { loadProductChoices } from "../_lib/choices";

/** Editor de una promoción: regla, días, horario, fechas y productos objetivo. */
export default async function PromotionPage({ params, searchParams }: PageProps<"/catalog/promotions/[id]">) {
  const t = await getTranslations("catalog");
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { orgs, org, ctx } = await loadCatalogPage(searchParams);
  if (!org) return <p>{t("noBusiness")}</p>;
  const header = <OrgHeader orgs={orgs} org={org} path={`/catalog/promotions/${id}`} />;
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
  const promo = promos.data.find((p) => p.id === id);
  if (!promo) notFound();

  return (
    <>
      {header}
      <Link href={`/catalog/promotions?org=${org.id}`} className="text-sm underline">
        {t("promotions.back")}
      </Link>
      <h2 className="break-words text-xl font-semibold">{promo.name}</h2>
      <p className="rounded-md border border-foreground/30 p-3 text-sm">{t("promotions.registerNote")}</p>
      <PromotionForm
        key={`${org.id}-${promo.id}-${JSON.stringify(promo)}`}
        orgId={org.id}
        promotionId={promo.id}
        initial={promotionToForm(promo)}
        initialTargets={promo.targets.map((x) => ({ productId: x.product_id, sectionId: x.section_id }))}
        products={choices.data}
      />
    </>
  );
}
