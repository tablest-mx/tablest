import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isUuid } from "@/lib/catalog/service-core";
import { promotionToForm } from "@/lib/catalog/promo-form";
import { getPromotion } from "@/lib/catalog/service-promotions";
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
  const [promoRes, choices] = await Promise.all([getPromotion(ctx, id), loadProductChoices(ctx)]);
  if (!promoRes.ok && promoRes.error === "not_found") notFound();
  if (!promoRes.ok || !choices.ok) {
    const error = !promoRes.ok ? promoRes.error : !choices.ok ? choices.error : "failed";
    return (
      <>
        {header}
        <p role="alert">{t(`errors.${error}`)}</p>
      </>
    );
  }
  const promo = promoRes.data;

  return (
    <>
      {header}
      <Link href={`/catalog/promotions?org=${org.id}`} className="inline-flex min-h-11 items-center text-sm underline">
        {t("promotions.back")}
      </Link>
      <h2 className="break-words text-xl font-semibold">{promo.name}</h2>
      <p className="rounded-md border border-line p-3 text-sm">{t("promotions.registerNote")}</p>
      <PromotionForm
        key={`${org.id}-${promo.id}`}
        orgId={org.id}
        promotionId={promo.id}
        initial={promotionToForm(promo)}
        initialTargets={promo.targets.map((x) => ({ productId: x.product_id, sectionId: x.section_id }))}
        products={choices.data}
      />
    </>
  );
}
