// Ajuste de texto a columnas fijas para tickets monoespaciados (Impresión, Tarea 2). Puro: sin React
// ni servidor. Cuenta puntos de código ([...s]), así que acentos y eñes valen una columna.

const len = (s: string) => [...s].length;

/**
 * Parte `text` en líneas de a lo sumo `cols` caracteres, por palabras (colapsa espacios y saltos).
 * Una palabra que cabe sola en una línea nunca se corta: pasa a la siguiente. Solo una palabra más
 * larga que `cols` se corta, en trozos de `cols`. Texto vacío o en blanco da `[]`.
 */
export function wrapText(text: string, cols: number): string[] {
  const width = Math.max(1, Math.floor(cols));
  const out: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (cur && len(cur) + 1 + len(word) <= width) {
      cur += ` ${word}`;
      continue;
    }
    if (cur) out.push(cur);
    cur = "";
    const chars = [...word];
    if (chars.length <= width) {
      cur = word;
      continue;
    }
    let i = 0;
    for (; chars.length - i > width; i += width) out.push(chars.slice(i, i + width).join(""));
    cur = chars.slice(i).join("");
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Texto con sangría francesa: `first` antepone la primera línea y `rest` (por defecto, espacios del
 * mismo ancho) las siguientes. Toda línea mide a lo sumo `cols`; el prefijo se recorta si no deja
 * al menos 8 columnas de texto.
 */
export function hang(first: string, text: string, cols: number, rest?: string): string[] {
  const head = len(first) > cols - 8 ? [...first].slice(0, Math.max(0, cols - 8)).join("") : first;
  const cont = rest !== undefined && len(rest) <= len(head) ? rest : " ".repeat(len(head));
  const lines = wrapText(text, Math.max(1, cols - len(head)));
  return lines.map((l, i) => (i === 0 ? head : cont) + l);
}

const padLeft = (s: string, width: number) => " ".repeat(Math.max(0, width - len(s))) + s;

/**
 * Izquierda ajustada y derecha pegada al margen derecho. La derecha va en la primera línea; si la
 * izquierda no cabe, continúa debajo. Si la derecha deja menos de 8 columnas a la izquierda (o no
 * cabe), la izquierda va arriba y la derecha sola, alineada a la derecha, en su propia línea.
 */
export function twoCol(left: string, right: string, cols: number): string[] {
  const width = Math.max(1, Math.floor(cols));
  const r = right.trim();
  const rLen = len(r);
  const leftWidth = width - rLen - 1;
  if (rLen <= width && (leftWidth >= 8 || len(left.trim()) === 0)) {
    const lines = wrapText(left, Math.max(1, leftWidth));
    const first = lines[0] ?? "";
    const gap = " ".repeat(Math.max(0, width - len(first) - rLen));
    return [first + gap + r, ...lines.slice(1)];
  }
  return [...wrapText(left, width), ...wrapText(r, width).map((l) => padLeft(l, width))];
}

/** Línea de guiones del ancho del ticket. */
export const rule = (cols: number) => "-".repeat(Math.max(1, Math.floor(cols)));
