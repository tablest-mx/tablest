"use client";

import { useCallback } from "react";
import { getPrintQueue } from "./print-manager";

/**
 * Imprime un ticket sin interrumpir la pantalla: encola su ruta `/imprimir/...` en el gestor de
 * la pestaña (`print-manager.ts`), que la abre en un marco oculto donde la propia página lanza
 * `window.print()`. Los trabajos van en orden y uno nuevo nunca cancela otro; desmontar la pantalla
 * que lo pidió tampoco. Si uno falla, el aviso global (`PrintNotice`, en el layout raíz) ofrece
 * reintentar. Imprimir solo LEE: nunca cambia datos ni espera a quien lo llama.
 */
export function usePrint(): { print: (url: string) => void } {
  const print = useCallback((url: string) => {
    if (typeof document === "undefined") return;
    getPrintQueue()?.enqueue(url);
  }, []);
  return { print };
}
