"use client";

import { useCallback, useEffect, useRef } from "react";
import { createPoller, type Poller } from "./poll";

/**
 * Mantiene fresca una pantalla: llama a `fn` cada `ms` mientras el componente esté montado y la
 * pestaña visible, y de inmediato al volver a enfocar la ventana. Es el único punto que habría
 * que cambiar para pasar a Realtime. Devuelve `refreshNow` para refrescar tras una acción.
 *
 * La primera corrida es tras `ms`, no al montar: la pantalla debe traer sus datos iniciales al
 * renderizar en el servidor. `fn` debe LANZAR si la acción devuelve `!ok`, para que el sondeo
 * cuente el fallo y aplique el retroceso (si no lanza, un error se vería como un éxito).
 */
export function usePolling(fn: () => Promise<void>, ms: number): { refreshNow: () => void } {
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });
  const pollerRef = useRef<Poller | null>(null);

  useEffect(() => {
    const poller = createPoller(() => fnRef.current(), ms);
    pollerRef.current = poller;
    const onFocus = () => poller.refreshNow();
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        poller.start();
        poller.refreshNow();
      } else {
        poller.stop();
      }
    };
    if (document.visibilityState !== "hidden") poller.start();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      poller.stop();
      pollerRef.current = null;
    };
  }, [ms]);

  const refreshNow = useCallback(() => pollerRef.current?.refreshNow(), []);
  return { refreshNow };
}
