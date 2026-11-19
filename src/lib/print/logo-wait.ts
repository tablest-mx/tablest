// Espera del logo antes de imprimir (Personalización). Puro: lo usa TicketView y lo prueban las
// pruebas sin navegador. Un fallo o una demora con el logo NUNCA deja el ticket sin imprimir.
import { logoWidthMm } from "./branding";

/** Cuánto se espera al logo antes de imprimir sin él (la imagen puede tardar o no llegar). */
export const LOGO_WAIT_MS = 5000;

export type LogoState = { state: "loading" | "ready" | "failed"; mm: number | null };
export type LogoEvent = { type: "load"; naturalWidth: number } | { type: "error" } | { type: "timeout" };

/** Con dirección de logo se espera; sin ella el ticket sale solo con texto. */
export function initialLogoState(logoUrl: string | null | undefined): LogoState {
  return { state: logoUrl ? "loading" : "failed", mm: null };
}

/**
 * Siguiente estado. Solo cambia mientras se espera: una carga después del tiempo agotado (ya se
 * imprimió sin logo) o un tiempo agotado después de la carga no cambian nada.
 */
export function logoEvent(s: LogoState, e: LogoEvent): LogoState {
  if (s.state !== "loading") return s;
  if (e.type === "load") return { state: "ready", mm: logoWidthMm(e.naturalWidth) };
  return { state: "failed", mm: null };
}

/** ¿Ya se puede imprimir? (el logo cargó o se desistió de él). */
export function readyToPrint(s: LogoState): boolean {
  return s.state !== "loading";
}

/** Milisegundos a esperar antes de desistir del logo, o null si no hay nada que esperar. */
export function logoWaitMs(s: LogoState): number | null {
  return s.state === "loading" ? LOGO_WAIT_MS : null;
}
