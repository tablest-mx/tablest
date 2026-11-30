import { redirect } from "next/navigation";
import { scopeFrom, type SearchParams } from "@/lib/inventory/access-state";
import { inventoryScopeQuery } from "@/lib/inventory/tabs";

/** /inventario lleva a la primera pestaña (Insumos y precios) conservando el negocio y la sucursal elegidos. */
export default async function InventarioIndexPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  redirect(`/inventario/insumos${inventoryScopeQuery(scopeFrom(await searchParams))}`);
}
