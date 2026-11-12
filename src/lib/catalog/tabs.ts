import { READY_ROUTES } from "./setup-steps";

export const CATALOG_TABS = [
  { key: "products", href: "/catalog/products" },
  { key: "categories", href: "/catalog/categories" },
  { key: "options", href: "/catalog/options" },
  { key: "taxes", href: "/catalog/taxes" },
  { key: "promotions", href: "/catalog/promotions" },
  { key: "tables", href: "/catalog/tables" },
] as const;

/** Pestañas con su estado: las que aún no tienen pantalla se muestran como "próximamente". */
export const catalogTabs = (readyRoutes: readonly string[] = READY_ROUTES) =>
  CATALOG_TABS.map((t) => ({ ...t, ready: readyRoutes.includes(t.href) }));
