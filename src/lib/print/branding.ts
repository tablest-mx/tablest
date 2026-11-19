// Marca del restaurante en el ticket (Personalización, Tarea 4). Puro: sin servidor ni navegador.
import type { TicketPayload } from "./ticket";

/**
 * Encabezado de la cuenta y el recibo: el nombre comercial (si el dueño lo definió) > el encabezado
 * definido en Impresión (si no está vacío) > el nombre del negocio (`fallbackName`, ya limpio).
 */
export function ticketHeader(commercialName: string | null, configHeader: string, fallbackName: string): string {
  const commercial = (commercialName ?? "").trim();
  if (commercial !== "") return commercial;
  const own = configHeader.trim();
  return own !== "" ? own : fallbackName.trim();
}

/**
 * Dirección del logo monocromo para imprimir, o null si no toca: la comanda NUNCA lleva logo; la
 * cuenta, el recibo y el ticket de prueba sí. Solo http(s): cualquier otra cosa se ignora y el
 * ticket sale solo con texto.
 */
export function ticketLogoUrl(p: TicketPayload): string | null {
  if (p.kind === "comanda") return null;
  const url = p.logoUrl;
  return typeof url === "string" && /^https?:\/\//i.test(url) ? url : null;
}

/** Puntos por milímetro de una impresora térmica de 203 ppp. */
const DOTS_PER_MM = 8;
/**
 * Ancho máximo del logo en puntos: 384 (48 mm), la zona imprimible de 58 mm. El servidor ya genera
 * la versión monocroma a lo sumo de ese ancho, así que cabe igual en 58 y en 80 mm (centrado).
 */
const MAX_LOGO_DOTS = 384;

/**
 * Ancho en milímetros con el que se imprime un logo de `naturalWidth` puntos: su tamaño real
 * (un punto de la imagen = un punto de la impresora), sin depender del papel. Un logo subido antes
 * de este tope (hasta 576 puntos, cuando se generaba al ancho de 80 mm) se limita a 48 mm: se ve
 * más chico y conviene volver a subirlo. null si el ancho no es un número usable (se deja al CSS
 * con `max-width: 100%`).
 */
export function logoWidthMm(naturalWidth: number): number | null {
  if (!Number.isFinite(naturalWidth) || naturalWidth <= 0) return null;
  return Math.min(naturalWidth, MAX_LOGO_DOTS) / DOTS_PER_MM;
}
