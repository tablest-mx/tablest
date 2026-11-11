import "server-only";
import { redirect } from "next/navigation";
import { requireCatalogCtx } from "@/lib/catalog/context";
import { canSeeCatalog, CATALOG_PERMISSION } from "@/lib/catalog/access";
import type { CatalogCtx } from "@/lib/catalog/service-core";
import { createServerClient } from "@/lib/supabase/server";

export type OrgRef = { id: string; name: string };

/**
 * Contexto común de las pantallas del catálogo. El negocio se elige igual que en
 * `/settings/permissions` (`?org=`) y solo entre los propios (RLS). `ctx` solo existe si hay
 * `catalog.manage` en ese negocio; es comodidad de la pantalla, las acciones lo vuelven a exigir.
 */
export async function loadCatalogPage(searchParams: Promise<{ org?: string | string[] }>) {
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const { data } = await supabase.from("orgs").select("id, name").order("created_at");
  const orgs = (data ?? []) as OrgRef[];
  const wanted = (await searchParams).org;
  const org = orgs.find((o) => o.id === wanted) ?? orgs[0] ?? null;

  let ctx: CatalogCtx | null = null;
  if (org) {
    const r = await requireCatalogCtx(org.id);
    if (r.ok && canSeeCatalog([CATALOG_PERMISSION])) ctx = r.data;
  }
  return { orgs, org, ctx };
}
