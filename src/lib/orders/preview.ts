import { priceLine, type OptionRef, type ProductPricing } from "@/lib/catalog/pricing";

/**
 * Precio de una línea en pantalla: `priceLine` por la cantidad. Solo para mostrar; el
 * servidor (`add_item`) es la autoridad y recalcula todo con el catálogo vigente.
 * Lanza `MissingSectionPriceError` si una opción con sección no tiene precio.
 */
export function previewLine(pricing: ProductPricing, options: OptionRef[], qty: number): number {
  return priceLine(pricing, options) * qty;
}
