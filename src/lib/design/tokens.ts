// Fuente única de los valores del estilo D (docs/design/GUIA_DISENO.md).
// globals.css debe repetirlos tal cual; tests/lib/design/contrast.test.ts lo comprueba.
export type TokenName =
  | "ink"
  | "ink-2"
  | "ink-3"
  | "surface"
  | "surface-2"
  | "line-strong"
  | "accent"
  | "on-accent"
  | "accent-bright"
  | "warn"
  | "warn-ink"
  | "danger"
  | "occupied-bg"
  | "due-bg"
  | "success-bg"
  | "danger-bg"
  | "logo-bg";

export const TOKENS: {
  light: Record<TokenName, string>;
  dark: Record<TokenName, string>;
} = {
  light: {
    ink: "#15181E",
    "ink-2": "#475366",
    "ink-3": "#58677E",
    surface: "#FFFFFF",
    "surface-2": "#F3F4F7",
    "line-strong": "#8B95A5",
    accent: "#186D5A",
    "on-accent": "#FFFFFF",
    "accent-bright": "#2DD2AD",
    warn: "#F49C0B",
    "warn-ink": "#8A5300",
    danger: "#B42318",
    "occupied-bg": "#E3F1ED",
    "due-bg": "#FDEFD6",
    "success-bg": "#E3F1ED",
    "danger-bg": "#FDECEA",
    "logo-bg": "#FFFFFF",
  },
  dark: {
    ink: "#E8EBF0",
    "ink-2": "#B4BDCA",
    "ink-3": "#97A3B4",
    surface: "#0F1216",
    "surface-2": "#1A1F26",
    "line-strong": "#6B7686",
    accent: "#2DD2AD",
    "on-accent": "#0F1216",
    "accent-bright": "#2DD2AD",
    warn: "#F49C0B",
    "warn-ink": "#F6B94A",
    danger: "#F97066",
    "occupied-bg": "#16302B",
    "due-bg": "#3A2B0F",
    "success-bg": "#16302B",
    "danger-bg": "#3A1714",
    "logo-bg": "#FFFFFF",
  },
};

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Razón de contraste WCAG entre dos colores #RRGGBB. */
export function contrastRatio(fg: string, bg: string): number {
  const a = luminance(fg);
  const b = luminance(bg);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}
