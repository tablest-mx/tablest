// Lógica pura del foco atrapado en diálogos modales (el DOM vive en `useDialogFocus`).

export interface TabbableInfo {
  /** `:disabled` (incluye controles dentro de un `fieldset` desactivado). */
  disabled: boolean;
  /** Dentro de algo con `hidden` o `inert`. */
  hidden: boolean;
  tabIndex: number;
  /** Tiene caja y no está `visibility: hidden`. */
  visible: boolean;
}

export function isTabbable(el: TabbableInfo): boolean {
  return !el.disabled && !el.hidden && el.tabIndex >= 0 && el.visible;
}

/**
 * A qué control mover el foco al pulsar Tab (o Mayús+Tab con `backward`) dentro de un diálogo con
 * `count` controles tabulables, estando el foco en el índice `current` (-1 si está fuera de la
 * lista, p. ej. en el propio contenedor). Devuelve:
 * - el índice al que saltar (envolviendo en los bordes),
 * - `-1` si no hay controles (el foco se queda en el contenedor),
 * - `null` si el navegador puede avanzar solo (no hay que intervenir).
 */
export function nextFocusIndex(count: number, current: number, backward: boolean): number | null {
  if (count === 0) return -1;
  if (current < 0 || current >= count) return backward ? count - 1 : 0;
  if (!backward && current === count - 1) return 0;
  if (backward && current === 0) return count - 1;
  return null;
}
