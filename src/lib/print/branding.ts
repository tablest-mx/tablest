// Marca del restaurante en el ticket (Personalización, Tarea 4). Puro: sin servidor ni navegador.
import type { PrintWidth } from "./config";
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
/** Zona imprimible en puntos: 48 mm a 58 mm de papel (384) y 72 mm a 80 mm (576). */
const MAX_DOTS: Record<PrintWidth, number> = { 58: 384, 80: 576 };

/**
 * Ancho en milímetros con el que se imprime un logo de `naturalWidth` puntos: su tamaño real
 * (un punto de la imagen = un punto de la impresora) sin pasar de la zona imprimible del papel
 * actual. null si el ancho no es un número usable (se deja al CSS con `max-width: 100%`).
 */
export function logoWidthMm(naturalWidth: number, widthMm: PrintWidth): number | null {
  if (!Number.isFinite(naturalWidth) || naturalWidth <= 0) return null;
  return Math.min(naturalWidth, MAX_DOTS[widthMm]) / DOTS_PER_MM;
}
