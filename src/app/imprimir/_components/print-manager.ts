"use client";

import { parsePrintMessage } from "@/lib/print/frame";
import { createPrintQueue, type FrameSignal, type PrintQueue, type PrintQueueState } from "@/lib/print/queue";

// Gestor de impresión del navegador: UNA cola por pestaña, a nivel de módulo. Vive fuera de las
// pantallas, así que una comanda enviada sigue imprimiéndose aunque el mesero pase a "Cobrar" o
// vuelva al tablero (navegación del cliente: el módulo y sus marcos siguen en el documento). Los
// marcos se agregan a `document.body`, fuera del árbol de React: desmontar una pantalla no los toca.

let queue: PrintQueue | null = null;

/** Abre el ticket en un marco oculto y traduce sus avisos (mismo origen y mismo marco) a señales. */
function openFrame(url: string, signal: (s: FrameSignal) => void): () => void {
  const f = document.createElement("iframe");
  f.setAttribute("aria-hidden", "true");
  f.tabIndex = -1;
  f.title = "";
  // Fuera de la vista pero con tamaño: un iframe con display none puede imprimir en blanco.
  f.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;pointer-events:none";

  const onMessage = (e: MessageEvent) => {
    if (e.origin !== window.location.origin || e.source !== f.contentWindow) return;
    const status = parsePrintMessage(e.data);
    if (status !== null) signal(status);
  };
  window.addEventListener("message", onMessage);
  f.addEventListener("load", () => {
    // Una redirección (sin sesión) o una página de error no es un ticket.
    try {
      if (!f.contentWindow?.location.pathname.startsWith("/imprimir/")) signal("not_ticket");
    } catch {
      signal("not_ticket");
    }
  });
  f.src = url;
  document.body.appendChild(f);
  return () => {
    window.removeEventListener("message", onMessage);
    f.remove();
  };
}

/** La cola de esta pestaña (se crea al primer uso); null fuera del navegador. */
export function getPrintQueue(): PrintQueue | null {
  if (typeof document === "undefined") return null;
  queue ??= createPrintQueue({
    open: openFrame,
    setTimer: (fn, ms) => {
      const id = setTimeout(fn, ms);
      return () => clearTimeout(id);
    },
  });
  return queue;
}

const EMPTY: PrintQueueState = { active: null, pending: [], failed: [] };

export const subscribePrintQueue = (listener: () => void) => getPrintQueue()?.subscribe(listener) ?? (() => {});
export const printQueueState = () => getPrintQueue()?.getState() ?? EMPTY;
export const printQueueServerState = () => EMPTY;
