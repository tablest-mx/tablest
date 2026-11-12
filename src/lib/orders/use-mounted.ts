"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * `false` en el servidor y en la hidratación, `true` en el navegador ya montado. Sirve para
 * pintar solo en el cliente lo que depende de su zona horaria o configuración regional,
 * sin que el HTML del servidor (en otra zona) se quede como texto final.
 */
export function useMounted(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
