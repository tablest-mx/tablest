import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { catalogImageUrl } from "@/lib/catalog/image-url";
import { listCategories, listTaxes } from "@/lib/catalog/service-core";
import { listGroups } from "@/lib/catalog/service-options";
import { copySourceProducts, fetchAllPages } from "@/lib/catalog/product-ui";
import { getProduct, listProducts } from "@/lib/catalog/service-products";
import OrgHeader from "../../_components/OrgHeader";
import { loadCatalogPage } from "../../_lib/page-context";
import CopyPrices from "../_components/CopyPrices";
import PriceGrid from "../_components/PriceGrid";
import ProductForm from "../_components/ProductForm";
import ProductGroups from "../_components/ProductGroups";
import ProductPhoto from "../_components/ProductPhoto";
import ProductStatus from "../_components/ProductStatus";

/** Editor de un producto: datos, foto, grupos de opciones, precios por sección y copiar precios. */
export default async function ProductPage({ params, searchParams }: PageProps<"/catalog/products/[id]">) {
  const t = await getTranslations("catalog");
  const { id } = await params;
  const { orgs, org, ctx } = await loadCatalogPage(searchParams);
  if (!org) return <p>{t("noBusiness")}</p>;
  const header = <OrgHeader orgs={orgs} org={org} path={`/catalog/products/${id}`} />;
  if (!ctx) {
    return (
      <>
        {header}
        <p role="alert">{t("noAccess")}</p>
      </>
    );
  }
  const [product, cats, taxes, groups, products, links, sectionRows] = await Promise.all([
    getProduct(ctx, id),
    listCategories(ctx),
    listTaxes(ctx),
    listGroups(ctx),
    listProducts(ctx),
    fetchAllPages<{ product_id: string; group_id: string }>((from, to) =>
      ctx.db.from("product_modifier_groups").select("product_id, group_id").eq("org_id", ctx.orgId).order("product_id").order("group_id").range(from, to),
    ),
    fetchAllPages<{ group_id: string }>((from, to) =>
      ctx.db.from("modifier_sections").select("group_id").eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
  ]);
  if (!product.ok && (product.error === "not_found" || product.error === "invalid")) notFound();
  if (!product.ok || !cats.ok || !taxes.ok || !groups.ok || !products.ok || !links.ok || !sectionRows.ok) {
    const error = !product.ok ? product.error : !cats.ok ? cats.error : !taxes.ok ? taxes.error : !groups.ok ? groups.error : !products.ok ? products.error : "failed";
    return (
      <>
        {header}
        <p role="alert">{t(`errors.${catalogErrorKey(error)}`)}</p>
      </>
    );
  }

  const p = product.data;
  const sectioned = new Set(sectionRows.data.map((s) => s.group_id));
  const hasSections = new Set(links.data.filter((l) => sectioned.has(l.group_id)).map((l) => l.product_id));
  const sectionNames: Record<string, string> = {};
  for (const g of p.groups) for (const s of g.sections) sectionNames[s.id] = s.name;
  const attachedIds = p.groups.map((g) => g.id);

  return (
    <>
      {header}
      <Link href={`/catalog/products?org=${org.id}`} className="inline-flex min-h-11 items-center text-sm underline">
        {t("products.back")}
      </Link>
      <h2 className="break-words text-xl font-semibold">{p.name}</h2>
      <ProductStatus orgId={org.id} productId={p.id} name={p.name} active={p.active} sectionNames={sectionNames} />

      <section aria-labelledby="sec-details" className="flex flex-col gap-3">
        <h3 id="sec-details" className="font-semibold">{t("products.form.details")}</h3>
        <ProductForm
          key={`${org.id}-${p.id}`}
          orgId={org.id}
          productId={p.id}
          initial={{
            name: p.name,
            description: p.description ?? "",
            categoryId: p.category_id,
            taxId: p.tax_id,
            priceCents: p.base_price_cents,
            satProductKey: p.sat_product_key ?? "",
            satUnitKey: p.sat_unit_key ?? "",
          }}
          categories={cats.data.filter((c) => c.active || c.id === p.category_id).map((c) => ({ id: c.id, name: c.name }))}
          taxes={taxes.data.map((x) => ({ id: x.id, name: x.name }))}
        />
      </section>

      <section aria-labelledby="sec-photo" className="flex flex-col gap-3">
        <h3 id="sec-photo" className="font-semibold">{t("products.photo.title")}</h3>
        <ProductPhoto orgId={org.id} productId={p.id} name={p.name} imageUrl={catalogImageUrl(p.image_path)} />
      </section>

      <section aria-labelledby="sec-groups" className="flex flex-col gap-3">
        <h3 id="sec-groups" className="font-semibold">{t("products.groups.title")}</h3>
        <p className="text-sm text-ink-2">{t("products.groups.hint")}</p>
        <ProductGroups
          key={`${org.id}-${p.id}`}
          orgId={org.id}
          productId={p.id}
          groups={groups.data
            .filter((g) => g.active || attachedIds.includes(g.id))
            .map((g) => ({ id: g.id, name: g.name, active: g.active }))}
          attachedIds={attachedIds}
          active={p.active}
        />
      </section>

      {p.groups.some((g) => g.sections.length > 0) && (
        <section aria-labelledby="sec-prices" className="flex flex-col gap-3">
          <h3 id="sec-prices" className="font-semibold">{t("products.grid.heading")}</h3>
          {p.groups
            .filter((g) => g.sections.length > 0)
            .map((g) => (
              <PriceGrid
                key={g.id}
                orgId={org.id}
                productId={p.id}
                groupId={g.id}
                groupName={g.name}
                sections={g.sections}
                prices={p.section_prices.filter((x) => x.group_id === g.id)}
              />
            ))}
        </section>
      )}

      <section aria-labelledby="sec-copy" className="flex flex-col gap-3">
        <h3 id="sec-copy" className="font-semibold">{t("products.copy.title")}</h3>
        <CopyPrices
          orgId={org.id}
          productId={p.id}
          others={copySourceProducts(
            products.data.map((x) => ({ id: x.id, name: x.name, hasSections: hasSections.has(x.id) })),
            p.id,
          ).map((x) => ({ id: x.id, name: x.name }))}
        />
      </section>
    </>
  );
}
