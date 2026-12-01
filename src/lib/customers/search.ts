// Búsqueda de clientes (pura): decide si lo escrito es un teléfono o un nombre.
import { normalizePhone } from "./phone";

const PHONE_CHARS = /^\+?[0-9 ().-]+$/;

/**
 * Lo que se manda a `customer_list`. La base solo busca por teléfono si el texto son únicamente
 * cifras (4 o más); con espacios, guiones, paréntesis o "+" lo trataría como nombre. Si lo escrito
 * parece teléfono (solo caracteres de teléfono y 7+ cifras) se normaliza a E.164 y se manda sin el
 * "+"; si no se puede normalizar, se mandan las cifras tal cual. Cualquier otra cosa es un nombre.
 */
export function customerSearchQuery(raw: string): string {
  const q = raw.trim();
  if (q === "" || !PHONE_CHARS.test(q)) return q;
  const digits = q.replace(/\D/g, "");
  if (digits.length < 7) return q;
  const n = normalizePhone(q);
  return n.ok ? n.e164.slice(1) : digits;
}
