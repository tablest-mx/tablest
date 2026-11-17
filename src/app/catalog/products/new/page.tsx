import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { listCategories, listTaxes } from "@/lib/catalog/service-core";
import OrgHeader from "../../_components/OrgHeader";
import { loadCatalogPage } from "../../_lib/page-context";
import ProductForm from "../_components/ProductForm";

/** Producto nuevo (`/catalog/products/new`); al crearlo se abre su editor en `/catalog/products/<id>`. */
export default async function NewProductPage({ searchParams }: PageProps<"/catalog/products/new">) {
  const t = await getTranslations("catalog");
  const { orgs, org, ctx } = await loadCatalogPage(searchParams);
  if (!org) return <p>{t("noBusiness")}</p>;
  const header = <OrgHeader orgs={orgs} org={org} path="/catalog/products/new" />;
  if (!ctx) {
    return (
      <>
        {header}
        <p role="alert">{t("noAccess")}</p>
      </>
    );
  }
  const [cats, taxes] = await Promise.all([listCategories(ctx), listTaxes(ctx)]);
  if (!cats.ok || !taxes.ok) {
    const error = !cats.ok ? cats.error : !taxes.ok ? taxes.error : "failed";
    return (
      <>
        {header}
        <p role="alert">{t(`errors.${catalogErrorKey(error)}`)}</p>
      </>
    );
  }
  return (
    <>
      {header}
      <Link href={`/catalog/products?org=${org.id}`} className="inline-flex min-h-11 items-center text-sm underline">
        {t("products.back")}
      </Link>
      <h2 className="text-xl font-semibold">{t("products.form.newTitle")}</h2>
      <ProductForm
        key={org.id}
        orgId={org.id}
        initial={{ name: "", description: "", categoryId: "", taxId: "", priceCents: 0, satProductKey: "", satUnitKey: "" }}
        categories={cats.data.filter((c) => c.active).map((c) => ({ id: c.id, name: c.name }))}
        taxes={taxes.data.map((x) => ({ id: x.id, name: x.name }))}
      />
    </>
  );
}
