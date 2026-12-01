// Validación de forma de las entradas de clientes (la base valida de nuevo). Puro.
import { hasControlChars } from "@/lib/orders/text";

/** Nombre de pila opcional: "" o nulo -> null; inválido (no texto, >60, control) -> undefined. */
export function displayNameOf(v: unknown): string | null | undefined {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  if (t === "") return null;
  if (t.length > 60 || hasControlChars(t)) return undefined;
  return t;
}

/** Ajuste de sellos: entero -100..100 distinto de 0, o null. */
export function stampDeltaOf(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v !== 0 && v >= -100 && v <= 100 ? v : null;
}

/**
 * Desplazamiento de los ajustes negativos en el importe del comprobante de gerente. Debe
 * coincidir con `loyalty_adjust` (0058).
 */
export const STAMP_ADJUST_NEGATIVE_OFFSET = 100_000;

/**
 * Importe que se ata al comprobante de gerente de un ajuste de sellos (`loyalty.adjust`) y que
 * `loyalty_adjust` exige al canjearlo: +n → n; −n → 100000 + n. Así el signo queda atado (un
 * comprobante para −10 no sirve para +10) con un entero de 0 en adelante, como pide
 * `pin_authorize`. No es dinero: el diálogo no lo muestra.
 */
export function stampAdjustAuthAmount(delta: number): number {
  return delta < 0 ? STAMP_ADJUST_NEGATIVE_OFFSET - delta : delta;
}

/** Motivo: 1..200 tras recortar y sin caracteres de control, o null. */
export function reasonOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= 1 && t.length <= 200 && !hasControlChars(t) ? t : null;
}
