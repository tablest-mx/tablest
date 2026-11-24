// Ayudantes puros de la pantalla Menú (carta de solo lectura). Sin React ni servidor.
import type { Menu, MenuCategory, MenuModifier, MenuProduct } from "./service";

export type MenuSection = { category: MenuCategory; products: MenuProduct[] };

/** Categorías con al menos un producto, en el orden del menú, cada una con sus productos. */
export function menuSections(menu: Menu): MenuSection[] {
  const byCategory = new Map<string, MenuProduct[]>();
  for (const p of menu.products) {
    const list = byCategory.get(p.category_id) ?? [];
    list.push(p);
    byCategory.set(p.category_id, list);
  }
  return menu.categories.flatMap((category) => {
    const products = byCategory.get(category.id) ?? [];
    return products.length > 0 ? [{ category, products }] : [];
  });
}

/** Precio de una opción para este producto: el suyo, el de su sección o null si falta el de la sección. */
export function optionPriceCents(
  product: Pick<MenuProduct, "section_prices">,
  option: Pick<MenuModifier, "section_id" | "price_cents">,
): number | null {
  if (option.section_id === null) return option.price_cents;
  return Object.hasOwn(product.section_prices, option.section_id) ? product.section_prices[option.section_id] : null;
}
