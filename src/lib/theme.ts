export const THEME_STORAGE_KEY = "theme";

export type Theme = "dark" | "light";

/** Valor que se guarda en localStorage para el estado del interruptor. */
export function themeValue(dark: boolean): Theme {
  return dark ? "dark" : "light";
}

/** Si el tema oscuro está activo según las clases de <html> (las pone el script del <head>). */
export function isDarkActive(root: { classList: { contains(c: string): boolean } }): boolean {
  return root.classList.contains("dark");
}
