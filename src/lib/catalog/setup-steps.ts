export type SetupCounts = { categories: number; groups: number; products: number; promotions: number };
export type SetupStepKey = "categories" | "options" | "products" | "promotions";
export type SetupStep = {
  key: SetupStepKey;
  href: string;
  done: boolean;
  optional: boolean;
  /** La pantalla existe ya (las de las tareas 10-12 se activan al construirlas). */
  ready: boolean;
};

/** Rutas de la sección que ya tienen pantalla. */
export const READY_ROUTES: readonly string[] = ["/catalog/categories", "/catalog/options", "/catalog/taxes", "/catalog/products", "/catalog/promotions", "/catalog/tables"];

/** Pasos guiados de un catálogo nuevo; hecho = hay al menos un elemento. Opciones y promociones son opcionales. */
export function catalogSetupSteps(counts: SetupCounts, readyRoutes: readonly string[] = READY_ROUTES): SetupStep[] {
  const step = (key: SetupStepKey, href: string, n: number, optional: boolean): SetupStep => ({
    key,
    href,
    done: n > 0,
    optional,
    ready: readyRoutes.includes(href),
  });
  return [
    step("categories", "/catalog/categories", counts.categories, false),
    step("options", "/catalog/options", counts.groups, true),
    step("products", "/catalog/products", counts.products, false),
    step("promotions", "/catalog/promotions", counts.promotions, true),
  ];
}

/** El catálogo está listo para vender cuando están hechos los pasos obligatorios. */
export const setupComplete = (steps: SetupStep[]): boolean => steps.every((s) => s.optional || s.done);
