// Ajuste de texto a columnas fijas para tickets monoespaciados (Impresión). Puro: sin React, sin
// servidor y sin dependencias. Mide en CELDAS (como una terminal): letras latinas, acentos y eñes
// valen 1; emoji, CJK, hangul y ancho completo valen 2; marcas combinantes, uniones (ZWJ) y
// selectores de variación valen 0. Todo texto se normaliza a NFC antes de medir o cortar.

/** De ancho cero: marcas combinantes, controles, invisibles, selectores de variación, etiquetas. */
const ZERO = /^[\p{Mn}\p{Me}\p{Cc}\u{AD}\u{200B}-\u{200F}\u{2028}-\u{202E}\u{2060}-\u{206F}\u{FE00}-\u{FE0F}\u{FEFF}\u{E0000}-\u{E0FFF}]$/u;
/** Modificadores de tono de piel: se pegan al emoji anterior. */
const SKIN = /^[\u{1F3FB}-\u{1F3FF}]$/u;
const REGIONAL = /^[\u{1F1E6}-\u{1F1FF}]$/u;
const EMOJI_PRESENTATION = /^\p{Emoji_Presentation}$/u;
const PICTOGRAPHIC = /^\p{Extended_Pictographic}$/u;
const ZWJ = "\u{200D}";
const VS16 = "\u{FE0F}";

/** Rangos de ancho doble (Este de Asia "W"/"F"), redondeados a bloques completos. */
const WIDE: readonly [number, number][] = [
  [0x1100, 0x115f], // jamo inicial de hangul
  [0x2e80, 0x303e], // radicales CJK, puntuación CJK
  [0x3041, 0x33ff], // hiragana, katakana, bopomofo, compatibilidad CJK
  [0x3400, 0x4dbf], // ideogramas CJK ext. A
  [0x4e00, 0x9fff], // ideogramas CJK
  [0xa000, 0xa4cf], // yi
  [0xa960, 0xa97f], // jamo extendido A
  [0xac00, 0xd7a3], // sílabas hangul
  [0xf900, 0xfaff], // ideogramas de compatibilidad
  [0xfe10, 0xfe19], // formas verticales
  [0xfe30, 0xfe6f], // formas de compatibilidad CJK y pequeñas
  [0xff00, 0xff60], // ancho completo
  [0xffe0, 0xffe6], // signos de ancho completo
  [0x1b000, 0x1b2ff], // kana suplementario
  [0x1f200, 0x1f2ff], // ideogramas encerrados
  [0x20000, 0x2fffd], // CJK ext. B en adelante
  [0x30000, 0x3fffd], // CJK ext. G en adelante
];

function codePointWidth(ch: string): 0 | 1 | 2 {
  if (ZERO.test(ch)) return 0;
  if (EMOJI_PRESENTATION.test(ch)) return 2;
  const cp = ch.codePointAt(0)!;
  for (const [a, b] of WIDE) if (cp >= a && cp <= b) return 2;
  return 1;
}

type Cluster = { text: string; width: number };

/**
 * Parte en grafemas aproximados (sin Intl): un carácter base más lo que se le pega (marcas de
 * ancho cero, tono de piel, lo que sigue a un ZWJ, la segunda letra regional de una bandera). El
 * ancho de un grupo es el de su base; un VS16 tras un pictograma lo vuelve emoji de 2 celdas.
 * Un texto que empieza con algo de ancho cero forma su propio grupo de ancho 0.
 */
function clusters(text: string): Cluster[] {
  const out: Cluster[] = [];
  const cps = [...text.normalize("NFC")];
  for (let i = 0; i < cps.length; i++) {
    const base = cps[i];
    let width: number = codePointWidth(base);
    let s = base;
    const pictographic = PICTOGRAPHIC.test(base);
    if (REGIONAL.test(base) && i + 1 < cps.length && REGIONAL.test(cps[i + 1])) {
      s += cps[++i];
    }
    while (i + 1 < cps.length) {
      const next = cps[i + 1];
      if (next === ZWJ && i + 2 < cps.length) {
        s += next + cps[i + 2];
        i += 2;
      } else if (ZERO.test(next) || (pictographic && SKIN.test(next))) {
        if (next === VS16 && pictographic) width = 2;
        s += next;
        i += 1;
      } else {
        break;
      }
    }
    out.push({ text: s, width });
  }
  return out;
}

/** Celdas que ocupa `text` en el ticket (NFC; ver arriba). */
export function displayWidth(text: string): number {
  let w = 0;
  for (const c of clusters(text)) w += c.width;
  return w;
}

/** Primer tramo de `text` que cabe en `width` celdas (al menos un grupo) y el resto. */
function takeWidth(parts: Cluster[], width: number): [string, Cluster[]] {
  let w = 0;
  let n = 0;
  while (n < parts.length && (n === 0 || w + parts[n].width <= width)) {
    w += parts[n].width;
    n++;
  }
  return [parts.slice(0, n).map((c) => c.text).join(""), parts.slice(n)];
}

/**
 * Parte `text` en líneas de a lo sumo `cols` celdas, por palabras (colapsa espacios y saltos).
 * Una palabra que cabe sola en una línea nunca se corta: pasa a la siguiente. Solo una palabra más
 * ancha que `cols` se corta, por grafemas. Texto vacío o en blanco da `[]`.
 */
export function wrapText(text: string, cols: number): string[] {
  const width = Math.max(1, Math.floor(cols));
  const out: string[] = [];
  let cur = "";
  let curW = 0;
  for (const word of text.normalize("NFC").split(/\s+/).filter(Boolean)) {
    const wordW = displayWidth(word);
    if (cur && curW + 1 + wordW <= width) {
      cur += ` ${word}`;
      curW += 1 + wordW;
      continue;
    }
    if (cur) out.push(cur);
    if (wordW <= width) {
      cur = word;
      curW = wordW;
      continue;
    }
    let rest = clusters(word);
    let piece: string;
    for (;;) {
      [piece, rest] = takeWidth(rest, width);
      if (rest.length === 0) break;
      out.push(piece);
    }
    cur = piece;
    curW = displayWidth(piece);
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Texto con sangría francesa: `first` antepone la primera línea y `rest` (por defecto, espacios del
 * mismo ancho) las siguientes. Toda línea mide a lo sumo `cols` celdas; el prefijo se recorta si
 * no deja al menos 8 celdas de texto.
 */
export function hang(first: string, text: string, cols: number, rest?: string): string[] {
  const max = Math.max(0, cols - 8);
  const head = displayWidth(first) > max ? takeWidth(clusters(first), max)[0] : first.normalize("NFC");
  // `takeWidth` siempre toma un grupo: con max 0 o un grupo más ancho que max, sin prefijo.
  const safeHead = displayWidth(head) > max ? "" : head;
  const headW = displayWidth(safeHead);
  const cont = rest !== undefined && displayWidth(rest) <= headW ? rest : " ".repeat(headW);
  const lines = wrapText(text, Math.max(1, cols - headW));
  return lines.map((l, i) => (i === 0 ? safeHead : cont) + l);
}

const padLeft = (s: string, width: number) => " ".repeat(Math.max(0, width - displayWidth(s))) + s;

/**
 * Izquierda ajustada y derecha pegada al margen derecho. La derecha va en la primera línea; si la
 * izquierda no cabe, continúa debajo. Si la derecha deja menos de 8 celdas a la izquierda (o no
 * cabe), la izquierda va arriba y la derecha sola, alineada a la derecha, en su propia línea.
 */
export function twoCol(left: string, right: string, cols: number): string[] {
  const width = Math.max(1, Math.floor(cols));
  const r = right.trim().normalize("NFC");
  const rLen = displayWidth(r);
  const leftWidth = width - rLen - 1;
  if (rLen <= width && (leftWidth >= 8 || displayWidth(left.trim()) === 0)) {
    const lines = wrapText(left, Math.max(1, leftWidth));
    const first = lines[0] ?? "";
    const gap = " ".repeat(Math.max(0, width - displayWidth(first) - rLen));
    return [first + gap + r, ...lines.slice(1)];
  }
  return [...wrapText(left, width), ...wrapText(r, width).map((l) => padLeft(l, width))];
}

/** Línea de guiones del ancho del ticket (un guion = una celda). */
export const rule = (cols: number) => "-".repeat(Math.max(1, Math.floor(cols)));
