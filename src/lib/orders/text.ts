// Texto libre de la caja: el mismo criterio de caracteres de control que la base
// (`[[:cntrl:]]`: tabuladores, saltos de línea y otros códigos no imprimibles).

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** El texto trae algún carácter de control (tabulador, salto de línea...). */
export function hasControlChars(text: string): boolean {
  return CONTROL.test(text);
}
