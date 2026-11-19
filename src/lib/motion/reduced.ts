// Preferencia "reducir movimiento" del sistema (puro e inyectable para las pruebas).

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

type Match = (query: string) => { matches: boolean };

/**
 * ¿La persona pidió menos movimiento? `match` se inyecta en las pruebas; por defecto es
 * `window.matchMedia`. Si no hay forma de saberlo (servidor, navegador sin `matchMedia`, error) se
 * asume que SÍ: sin animación es el lado seguro.
 */
export function prefersReducedMotion(
  match: Match | null | undefined = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? (q) => window.matchMedia(q)
    : null,
): boolean {
  if (!match) return true;
  try {
    return match(REDUCED_MOTION_QUERY).matches;
  } catch {
    return true;
  }
}
