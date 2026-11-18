"use client";

import { useEffect, useRef } from "react";
import type { PrintWidth } from "@/lib/print/config";
import { PRINT_MESSAGE, type PrintStatus } from "@/lib/print/frame";
import { colsFor } from "@/lib/print/ticket";
import type { TicketLine } from "@/lib/print/types";

/** Avisa al marco oculto que abrió el ticket (si lo hay). Mismo origen: nunca "*". */
export function notifyParent(status: PrintStatus) {
  if (window.parent === window) return;
  window.parent.postMessage({ type: PRINT_MESSAGE, status }, window.location.origin);
}

/**
 * Ticket monocromo: líneas de texto monoespaciado con `@page` del ancho de papel y sin colores del
 * tema. Cada carácter mide unos 1,5 mm (32 columnas = 48 mm y 48 = 72 mm de zona imprimible). Con
 * `autoPrint` llama `window.print()` una sola vez al montar (solo en el navegador); las pruebas y
 * el servidor lo apagan con `autoPrint={false}`. El ticket nunca cambia datos.
 */
export default function TicketView({
  lines,
  widthMm,
  autoPrint = true,
}: {
  lines: TicketLine[];
  widthMm: PrintWidth;
  autoPrint?: boolean;
}) {
  const cols = colsFor(widthMm);
  const printed = useRef(false);

  useEffect(() => {
    if (!autoPrint) return;
    // Un tic para que el navegador termine de pintar antes de abrir la impresión.
    const id = setTimeout(() => {
      if (printed.current) return;
      printed.current = true;
      notifyParent("ready");
      try {
        window.print();
        notifyParent("done");
      } catch {
        notifyParent("error");
      }
    }, 50);
    return () => clearTimeout(id);
  }, [autoPrint]);

  const css = `
@page { size: ${widthMm}mm auto; margin: 0; }
html, body { background: #fff !important; color: #000 !important; margin: 0; padding: 0; }
.ticket { width: ${cols}ch; margin: 0 auto; padding: 3mm 0; box-sizing: content-box;
  font-family: "Courier New", Courier, monospace; font-size: 2.5mm; line-height: 1.25; color: #000; background: #fff; }
.ticket-line { white-space: pre; min-height: 1.25em; }
.ticket-bold { font-weight: 700; }
.ticket-big { font-size: 2em; font-weight: 700; line-height: 1.1; }
.ticket-center { text-align: center; }
.ticket-right { text-align: right; }
`;

  return (
    <main data-ticket="">
      <style>{css}</style>
      <div className="ticket">
        {lines.map((l, i) => (
          <div
            key={i}
            className={[
              "ticket-line",
              l.style === "bold" ? "ticket-bold" : "",
              l.style === "big" ? "ticket-big" : "",
              l.align === "center" ? "ticket-center" : "",
              l.align === "right" ? "ticket-right" : "",
            ]
              .filter(Boolean)
              .join(" ")}
          >
            {l.text}
          </div>
        ))}
      </div>
    </main>
  );
}
