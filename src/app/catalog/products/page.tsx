import { getTranslations } from "next-intl/server";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { catalogImageUrl } from "@/lib/catalog/image-url";
import { listCategories } from "@/lib/catalog/service-core";
import { fetchAllPages, requiredGroupPrices } from "@/lib/catalog/product-ui";
import { listProducts } from "@/lib/catalog/service-products";
import OrgHeader from "../_components/OrgHeader";
import { loadCatalogPage } from "../_lib/page-context";
import ProductsList from "./_components/ProductsList";

/** Productos del negocio agrupados por categoría (también los inactivos, atenuados). */
export default async function ProductsPage({ searchParams }: PageProps<"/catalog/products">) {
  const t = await getTranslations("catalog");
  const { orgs, org, ctx } = await loadCatalogPage(searchParams);
  if (!org) return <p>{t("noBusiness")}</p>;
  const header = <OrgHeader orgs={orgs} org={org} path="/catalog/products" />;
  if (!ctx) {
    return (
      <>
        {header}
        <p role="alert">{t("noAccess")}</p>
      </>
    );
  }
  const [products, categories] = await Promise.all([listProducts(ctx), listCategories(ctx)]);
  if (!products.ok || !categories.ok) {
    const error = !products.ok ? products.error : !categories.ok ? categories.error : "failed";
    return (
      <>
        {header}
        <p role="alert">{t(`errors.${catalogErrorKey(error)}`)}</p>
      </>
    );
  }
  // Precios y nombres de sección de todo el negocio (RLS): para el rango de precio y los faltantes.
  const [prices, sections, links, groupRows] = await Promise.all([
    fetchAllPages<{ product_id: string; group_id: string; price_cents: number }>((from, to) =>
      ctx.db.from("section_prices").select("product_id, group_id, price_cents").eq("org_id", ctx.orgId).order("product_id").order("section_id").range(from, to),
    ),
    fetchAllPages<{ id: string; group_id: string; name: string }>((from, to) =>
      ctx.db.from("modifier_sections").select("id, group_id, name").eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
    fetchAllPages<{ product_id: string; group_id: string }>((from, to) =>
      ctx.db.from("product_modifier_groups").select("product_id, group_id").eq("org_id", ctx.orgId).order("product_id").order("group_id").range(from, to),
    ),
    fetchAllPages<{ id: string; min_select: number }>((from, to) =>
      ctx.db.from("modifier_groups").select("id, min_select").eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
  ]);
  if (!prices.ok || !sections.ok || !links.ok || !groupRows.ok) {
    return (
      <>
        {header}
        <p role="alert">{t("errors.failed")}</p>
      </>
    );
  }
  const pricesBy: Record<string, { group_id: string; price_cents: number }[]> = {};
  for (const p of prices.data) (pricesBy[p.product_id] ??= []).push(p);
  const attachedBy: Record<string, string[]> = {};
  for (const l of links.data) (attachedBy[l.product_id] ??= []).push(l.group_id);
  const minSelect: Record<string, number> = {};
  for (const g of groupRows.data) minSelect[g.id] = g.min_select;
  const sectioned = new Set(sections.data.map((s) => s.group_id));
  const sectionNames: Record<string, string> = {};
  for (const s of sections.data) sectionNames[s.id] = s.name;

  return (
    <>
      {header}
      <h2 className="text-xl font-semibold">{t("products.title")}</h2>
      <p className="text-sm text-ink-2">{t("products.hint")}</p>
      <ProductsList
        key={org.id}
        orgId={org.id}
        sectionNames={sectionNames}
        categories={categories.data.map((c) => ({ id: c.id, name: c.name }))}
        products={products.data.map((p) => ({
          id: p.id,
          name: p.name,
          categoryId: p.category_id,
          active: p.active,
          baseCents: p.base_price_cents,
          requiredGroups: requiredGroupPrices(attachedBy[p.id] ?? [], minSelect, sectioned, pricesBy[p.id] ?? []),
          imageUrl: catalogImageUrl(p.image_path),
        }))}
      />
    </>
  );
}
