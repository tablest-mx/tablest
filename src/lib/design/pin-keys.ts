/** Dónde está el foco cuando se pulsa una tecla: un campo editable maneja sus propias teclas. */
export type KeyTarget = "body" | "button" | "input" | "textarea" | "select" | "editable";

export type PinKeyAction =
  | { type: "digit"; digit: string }
  | { type: "back" }
  | { type: "clear" }
  | { type: "submit" };

type KeyInfo = { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; repeat: boolean };

/**
 * Qué hace una tecla física en una pantalla de PIN con teclado en pantalla.
 * Dígitos (fila superior o teclado numérico) escriben, Backspace borra uno, Delete limpia, Enter envía.
 * Nada con Ctrl/Meta/Alt, nada si el foco está en un campo de texto, y un dígito mantenido no se repite.
 * Escape y Tab se dejan al navegador (cerrar diálogos, mover el foco).
 */
export function pinKeyAction(e: KeyInfo, target: KeyTarget): PinKeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (target === "input" || target === "textarea" || target === "select" || target === "editable") return null;
  if (e.key === "Backspace") return { type: "back" };
  if (e.repeat) return null;
  if (/^[0-9]$/.test(e.key)) return { type: "digit", digit: e.key };
  if (e.key === "Delete") return { type: "clear" };
  if (e.key === "Enter") return { type: "submit" };
  return null;
}

/** Clasifica el elemento con foco para `pinKeyAction`. */
export function keyTargetOf(el: EventTarget | null): KeyTarget {
  if (!(el instanceof HTMLElement)) return "body";
  const tag = el.tagName;
  if (tag === "INPUT") return "input";
  if (tag === "TEXTAREA") return "textarea";
  if (tag === "SELECT") return "select";
  if (el.isContentEditable) return "editable";
  if (tag === "BUTTON") return "button";
  return "body";
}
