// Precio de línea en centavos. Funciones puras, sin imports de servidor.

export type ProductPricing = { baseCents: number; sectionPrices: Record<string, number> };
export type OptionRef = { sectionId: string | null; priceCents: number };

export class MissingSectionPriceError extends Error {
  constructor(public readonly sectionId: string) {
    super(`Falta el precio de la sección ${sectionId}`);
    this.name = "MissingSectionPriceError";
  }
}

/** Opción con sección: precio de la sección (su `priceCents` se ignora). Sin sección: su `priceCents`. */
export function optionPrice(option: OptionRef, pricing: ProductPricing): number {
  if (option.sectionId === null) return option.priceCents;
  const price = Object.hasOwn(pricing.sectionPrices, option.sectionId)
    ? pricing.sectionPrices[option.sectionId]
    : undefined;
  if (price === undefined) throw new MissingSectionPriceError(option.sectionId);
  return price;
}

export function priceLine(pricing: ProductPricing, options: OptionRef[]): number {
  return options.reduce((sum, o) => sum + optionPrice(o, pricing), pricing.baseCents);
}
