import "server-only";
import { fail, ok, type CatalogCtx, type CatalogResult } from "@/lib/catalog/service-core";
import { listProducts } from "@/lib/catalog/service-products";

export type SectionChoice = { id: string; name: string; groupName: string };
export type ProductChoice = { id: string; name: string; active: boolean; sections: SectionChoice[] };

/**
 * Productos del negocio con las secciones de los grupos que cada uno ofrece (la regla de
 * servicio: una sección-objetivo debe pertenecer a un grupo adjunto al producto).
 */
export async function loadProductChoices(ctx: CatalogCtx): Promise<CatalogResult<ProductChoice[]>> {
  const [products, links, sections, groups] = await Promise.all([
    listProducts(ctx),
    ctx.db.from("product_modifier_groups").select("product_id, group_id").eq("org_id", ctx.orgId).limit(10000),
    ctx.db.from("modifier_sections").select("id, group_id, name, sort_order").eq("org_id", ctx.orgId).limit(10000),
    ctx.db.from("modifier_groups").select("id, name").eq("org_id", ctx.orgId).limit(10000),
  ]);
  if (!products.ok) return products;
  if (links.error || sections.error || groups.error) return fail("failed");

  const groupName = new Map(((groups.data ?? []) as { id: string; name: string }[]).map((g) => [g.id, g.name]));
  const byGroup = new Map<string, { id: string; name: string; sort_order: number }[]>();
  for (const s of (sections.data ?? []) as { id: string; group_id: string; name: string; sort_order: number }[]) {
    byGroup.set(s.group_id, [...(byGroup.get(s.group_id) ?? []), s]);
  }
  const groupsOf = new Map<string, string[]>();
  for (const l of (links.data ?? []) as { product_id: string; group_id: string }[]) {
    groupsOf.set(l.product_id, [...(groupsOf.get(l.product_id) ?? []), l.group_id]);
  }

  return ok(
    products.data.map((p) => ({
      id: p.id,
      name: p.name,
      active: p.active,
      sections: (groupsOf.get(p.id) ?? []).flatMap((gid) =>
        [...(byGroup.get(gid) ?? [])]
          .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
          .map((s) => ({ id: s.id, name: s.name, groupName: groupName.get(gid) ?? "" })),
      ),
    })),
  );
}
