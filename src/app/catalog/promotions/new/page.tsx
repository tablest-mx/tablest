import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { emptyPromotionForm } from "@/lib/catalog/promo-form";
import OrgHeader from "../../_components/OrgHeader";
import { loadCatalogPage } from "../../_lib/page-context";
import PromotionForm from "../_components/PromotionForm";
import { loadProductChoices } from "../_lib/choices";

/** Promoción nueva (`/catalog/promotions/new`); al crearla se abre su editor en `/catalog/promotions/<id>`. */
export default async function NewPromotionPage({ searchParams }: PageProps<"/catalog/promotions/new">) {
  const t = await getTranslations("catalog");
  const { orgs, org, ctx } = await loadCatalogPage(searchParams);
  if (!org) return <p>{t("noBusiness")}</p>;
  const header = <OrgHeader orgs={orgs} org={org} path="/catalog/promotions/new" />;
  if (!ctx) {
    return (
      <>
        {header}
        <p role="alert">{t("noAccess")}</p>
      </>
    );
  }
  const choices = await loadProductChoices(ctx);
  if (!choices.ok) {
    return (
      <>
        {header}
        <p role="alert">{t(`errors.${choices.error}`)}</p>
      </>
    );
  }
  return (
    <>
      {header}
      <Link href={`/catalog/promotions?org=${org.id}`} className="inline-flex min-h-11 items-center text-sm underline">
        {t("promotions.back")}
      </Link>
      <h2 className="text-xl font-semibold">{t("promotions.form.newTitle")}</h2>
      <p className="rounded-xl border border-line p-3 text-sm">{t("promotions.registerNote")}</p>
      <PromotionForm
        key={org.id}
        orgId={org.id}
        initial={emptyPromotionForm()}
        initialTargets={[]}
        products={choices.data}
      />
    </>
  );
}
