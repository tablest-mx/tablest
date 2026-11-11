import { getTranslations } from "next-intl/server";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { catalogImageUrl } from "@/lib/catalog/image-url";
import { listCategories } from "@/lib/catalog/service-core";
import { fetchAllPages } from "@/lib/catalog/product-ui";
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
  const [prices, sections] = await Promise.all([
    fetchAllPages<{ product_id: string; price_cents: number }>((from, to) =>
      ctx.db.from("section_prices").select("product_id, price_cents").eq("org_id", ctx.orgId).order("product_id").order("section_id").range(from, to),
    ),
    fetchAllPages<{ id: string; name: string }>((from, to) =>
      ctx.db.from("modifier_sections").select("id, name").eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
  ]);
  if (!prices.ok || !sections.ok) {
    return (
      <>
        {header}
        <p role="alert">{t("errors.failed")}</p>
      </>
    );
  }
  const byProduct: Record<string, number[]> = {};
  for (const p of prices.data) (byProduct[p.product_id] ??= []).push(p.price_cents);
  const sectionNames: Record<string, string> = {};
  for (const s of sections.data) sectionNames[s.id] = s.name;

  return (
    <>
      {header}
      <h2 className="text-xl font-semibold">{t("products.title")}</h2>
      <p className="text-sm opacity-80">{t("products.hint")}</p>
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
          sectionCents: byProduct[p.id] ?? [],
          imageUrl: catalogImageUrl(p.image_path),
        }))}
      />
    </>
  );
}
