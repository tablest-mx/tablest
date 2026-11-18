"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { parsePrintMessage } from "@/lib/print/frame";

/** Máximo que se espera a que el ticket cargue y avise que va a imprimir. */
const READY_MS = 20000;

/**
 * Imprime un ticket sin interrumpir la pantalla: abre su ruta `/imprimir/...` en un iframe oculto
 * y la propia página lanza `window.print()`. `failed` se enciende si la ruta no carga, no es un
 * ticket (sin sesión, sin permiso, ronda sin líneas) o no avisa a tiempo; `retry` lo vuelve a
 * intentar con la misma ruta. Imprimir solo LEE: nunca cambia datos ni espera a quien lo llama.
 */
export function usePrint(): { print: (url: string) => void; failed: boolean; retry: () => void } {
  const [failed, setFailed] = useState(false);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastUrl = useRef<string | null>(null);
  const stop = useRef<(() => void) | null>(null);

  const cleanup = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    stop.current?.();
    stop.current = null;
    frame.current?.remove();
    frame.current = null;
  }, []);

  const print = useCallback(
    (url: string) => {
      if (typeof document === "undefined") return;
      cleanup();
      lastUrl.current = url;
      setFailed(false);

      const f = document.createElement("iframe");
      f.setAttribute("aria-hidden", "true");
      f.tabIndex = -1;
      f.title = "";
      // Fuera de la vista pero con tamaño: un iframe con display none puede imprimir en blanco.
      f.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;pointer-events:none";

      const fail = () => {
        cleanup();
        setFailed(true);
      };
      const onMessage = (e: MessageEvent) => {
        if (e.origin !== window.location.origin || e.source !== f.contentWindow) return;
        const status = parsePrintMessage(e.data);
        if (status === null) return;
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
        if (status === "error") fail();
        // Con el ticket ya impreso el marco sobra (se deja un momento para que el sistema lo tome).
        if (status === "done") timer.current = setTimeout(cleanup, 1500);
      };
      window.addEventListener("message", onMessage);
      stop.current = () => window.removeEventListener("message", onMessage);

      f.addEventListener("load", () => {
        // Una redirección (sin sesión) o una página de error no es un ticket.
        try {
          if (!f.contentWindow?.location.pathname.startsWith("/imprimir/")) fail();
        } catch {
          fail();
        }
      });
      timer.current = setTimeout(fail, READY_MS);
      frame.current = f;
      f.src = url;
      document.body.appendChild(f);
    },
    [cleanup],
  );

  const retry = useCallback(() => {
    if (lastUrl.current) print(lastUrl.current);
  }, [print]);

  useEffect(() => cleanup, [cleanup]);

  return { print, failed, retry };
}
