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

/** Motivo: 1..200 tras recortar y sin caracteres de control, o null. */
export function reasonOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= 1 && t.length <= 200 && !hasControlChars(t) ? t : null;
}
