// Fuente única de clases compartidas de las pantallas (caja, catálogo, equipo): táctiles (44 px mínimo), estilo D
// (docs/design/GUIA_DISENO.md) con tema claro/oscuro por tokens.

export const btn =
  "inline-flex min-h-11 items-center justify-center rounded-lg border border-line bg-surface-2 px-4 py-2 text-sm font-semibold text-ink disabled:opacity-50";
/**
 * Botón cuadrado de 44 px (−/+): como `btn` pero sin `px-*`. En Tailwind 4 no basta con añadir
 * `px-0` detrás de `btn`: gana la utilidad que va después en el CSS generado, no en `className`.
 */
export const btnSquare =
  "inline-flex min-h-11 w-11 items-center justify-center rounded-lg border border-line bg-surface-2 py-2 text-sm font-semibold text-ink disabled:opacity-50";
export const btnPrimary =
  "inline-flex min-h-11 items-center justify-center rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent disabled:opacity-50";
/**
 * Variantes grandes del pie de la cuenta y del cobro. Son clases completas (no `btn` + utilidades):
 * en Tailwind 4 gana la utilidad que va después en el CSS generado, no la del final de `className`,
 * así que `min-h-11` + `min-h-14` en el mismo elemento daría un resultado impredecible.
 */
export const btnLg =
  "inline-flex min-h-14 items-center justify-center rounded-lg border border-line bg-surface-2 px-4 py-2 text-base font-semibold text-ink disabled:opacity-50";
export const btnPrimaryLg =
  "inline-flex min-h-14 items-center justify-center rounded-lg bg-accent px-4 py-2 text-base font-semibold text-on-accent disabled:opacity-50";
export const btnPrimaryXl =
  "inline-flex min-h-16 w-full items-center justify-center rounded-lg bg-accent px-4 py-2 text-lg font-semibold text-on-accent disabled:opacity-50";
export const field =
  "min-h-11 w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-base text-ink placeholder:text-ink-3";
export const fieldBad =
  "min-h-11 w-full min-w-0 rounded-lg border border-danger bg-surface px-3 py-2 text-base text-ink placeholder:text-ink-3";
/** Importes: cifras tabulares para que las columnas se alineen. */
/** Campo sin `w-full`, para anchos fijos (`${fieldFixed} w-32`): evita utilidades de ancho en conflicto. */
export const fieldFixed =
  "min-h-11 min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-base text-ink placeholder:text-ink-3";
export const badge = "rounded-full border border-line px-2 py-0.5 text-xs";
export const warnText = "text-sm font-medium text-warn-ink";
/** Importes: cifras tabulares para que las columnas se alineen. */
export const moneyText = "tnum";
export const errorText = "text-sm font-medium text-danger";
export const card = "rounded-xl bg-surface-2 p-4";
/** Chip/botón seleccionado (categoría, pestaña): borde y texto de acento sobre fondo claro. */
export const btnOn =
  "inline-flex min-h-11 items-center justify-center rounded-lg border border-accent bg-surface px-4 py-2 text-sm font-semibold text-accent shadow-[inset_0_0_0_1px_var(--accent)]";
