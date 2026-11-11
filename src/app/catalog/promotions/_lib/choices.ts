import "server-only";
import { ok, readAll, type CatalogCtx, type CatalogResult } from "@/lib/catalog/service-core";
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
    readAll<{ product_id: string; group_id: string }>("choices.links", (from, to) =>
      ctx.db
        .from("product_modifier_groups")
        .select("product_id, group_id")
        .eq("org_id", ctx.orgId)
        .order("product_id")
        .order("group_id")
        .range(from, to),
    ),
    readAll<{ id: string; group_id: string; name: string; sort_order: number }>("choices.sections", (from, to) =>
      ctx.db
        .from("modifier_sections")
        .select("id, group_id, name, sort_order")
        .eq("org_id", ctx.orgId)
        .order("id")
        .range(from, to),
    ),
    readAll<{ id: string; name: string }>("choices.groups", (from, to) =>
      ctx.db.from("modifier_groups").select("id, name").eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
  ]);
  if (!products.ok) return products;
  if (!links.ok) return links;
  if (!sections.ok) return sections;
  if (!groups.ok) return groups;

  const groupName = new Map((groups.data).map((g) => [g.id, g.name]));
  const byGroup = new Map<string, { id: string; name: string; sort_order: number }[]>();
  for (const s of sections.data) {
    byGroup.set(s.group_id, [...(byGroup.get(s.group_id) ?? []), s]);
  }
  const groupsOf = new Map<string, string[]>();
  for (const l of links.data) {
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
