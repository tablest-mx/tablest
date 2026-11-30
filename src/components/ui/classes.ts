// Fuente única de clases compartidas de las pantallas (caja, catálogo, equipo): táctiles (44 px mínimo), estilo D
// (docs/design/GUIA_DISENO.md) con tema claro/oscuro por tokens.

export const btn =
  "inline-flex min-h-11 items-center justify-center rounded-lg border border-line bg-surface-2 px-4 py-2 text-sm font-semibold text-ink disabled:opacity-50";
/**
 * `<input type="file">` a la vista: su botón nativo ("Elegir archivo", ~20 px) se pinta como `btn`
 * con `file:` (44 px de alto, borde y esquinas de la escala). El input sigue siendo el control real:
 * teclado, lector de pantalla y subida no cambian.
 */
export const fileInput =
  "min-h-11 max-w-full text-sm text-ink-2 file:mr-3 file:min-h-11 file:cursor-pointer file:rounded-lg file:border file:border-solid file:border-line file:bg-surface-2 file:px-4 file:py-2 file:text-sm file:font-semibold file:text-ink disabled:opacity-50 disabled:file:cursor-not-allowed";
/**
 * Botón cuadrado de 44 px (−/+): como `btn` pero sin `px-*`. En Tailwind 4 no basta con añadir
 * `px-0` detrás de `btn`: gana la utilidad que va después en el CSS generado, no en `className`.
 */
export const btnSquare =
  "inline-flex min-h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-2 py-2 text-sm font-semibold text-ink disabled:opacity-50";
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
/**
 * Campo de importe ligado a un teclado en pantalla (cobro): cifras tabulares, alineado a la derecha y
 * grande. Clases completas (no `field` + utilidades: `text-base` y `text-xl` juntos pelearían). `On`
 * marca el campo al que escribe el teclado (borde de acento) y `Bad` el texto que no es un importe.
 */
export const moneyField =
  "tnum min-h-11 w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-right text-xl font-semibold text-ink placeholder:text-ink-3";
export const moneyFieldOn =
  "tnum min-h-11 w-full min-w-0 rounded-lg border border-accent bg-surface px-3 py-2 text-right text-xl font-semibold text-ink placeholder:text-ink-3 shadow-[inset_0_0_0_1px_var(--accent)]";
export const moneyFieldBad =
  "tnum min-h-11 w-full min-w-0 rounded-lg border border-danger bg-surface px-3 py-2 text-right text-xl font-semibold text-ink placeholder:text-ink-3";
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
/** Tarjeta de acceso (login, registro, PIN, checador): centrada, 380 px como máximo. */
export const authCard = "flex w-full max-w-[380px] flex-col gap-4 rounded-xl bg-surface-2 p-5";
/** Tecla del teclado de PIN: 56 px, cifras tabulares. */
export const authKey =
  "tnum min-h-14 touch-manipulation select-none rounded-lg border border-line-strong bg-surface text-[22px] font-medium text-ink active:bg-line active:scale-95 disabled:opacity-50";
/** Tecla de función (Borrar/Limpiar): como `authKey` pero con texto pequeño. */
export const authKeyFn =
  "min-h-14 touch-manipulation select-none rounded-lg border border-line-strong bg-surface text-base font-medium text-ink-2 active:bg-line active:scale-95 disabled:opacity-50";
/** Botón Entrar/Registrar: primario, ancho completo, 56 px. */
export const authSubmit =
  "inline-flex min-h-14 w-full items-center justify-center rounded-lg bg-accent px-4 py-2 text-base font-semibold text-on-accent disabled:opacity-50";
/** Mensaje de error con fondo suave (siempre con role="alert"). */
export const errorBox = "rounded-lg bg-danger-bg px-3 py-2 text-sm font-medium text-danger";
/** Enlace de la tarjeta de acceso, de 44 px. */
export const authLink = "inline-flex min-h-11 items-center justify-center text-sm font-medium text-accent underline";
