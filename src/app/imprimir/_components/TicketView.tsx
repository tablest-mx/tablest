"use client";

import { useEffect, useRef, useState } from "react";
import { logoWidthMm } from "@/lib/print/branding";
import type { PrintWidth } from "@/lib/print/config";
import { PRINT_MESSAGE, type PrintStatus } from "@/lib/print/frame";
import { colsFor } from "@/lib/print/ticket";
import type { TicketLine } from "@/lib/print/types";

/** Cuánto se espera al logo antes de imprimir sin él (la imagen puede tardar o no llegar). */
const LOGO_WAIT_MS = 5000;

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
 *
 * `logoUrl` (cuenta y recibo): logo monocromo centrado arriba. Se imprime a su tamaño real en puntos
 * (8 por mm, sin pasar de la zona imprimible del papel) y sin suavizar (`image-rendering: pixelated`).
 * La impresión espera a que la imagen cargue (hasta `LOGO_WAIT_MS`); si falla o tarda, el ticket sale
 * solo con texto: nunca se queda sin imprimir por el logo.
 */
export default function TicketView({
  lines,
  widthMm,
  autoPrint = true,
  paper = false,
  logoUrl = null,
}: {
  lines: TicketLine[];
  widthMm: PrintWidth;
  autoPrint?: boolean;
  /** Vista en pantalla: dibuja el borde del papel (el fondo lo pone la página de vista). */
  paper?: boolean;
  /** Logo monocromo (URL firmada); null o ausente: solo texto. */
  logoUrl?: string | null;
}) {
  const cols = colsFor(widthMm);
  const printed = useRef(false);
  const [logo, setLogo] = useState<{ state: "loading" | "ready" | "failed"; mm: number | null }>({
    state: logoUrl ? "loading" : "failed",
    mm: null,
  });
  const waitingForLogo = logo.state === "loading";

  // Si el logo no responde a tiempo, se sigue sin él.
  useEffect(() => {
    if (!waitingForLogo) return;
    const id = setTimeout(() => setLogo({ state: "failed", mm: null }), LOGO_WAIT_MS);
    return () => clearTimeout(id);
  }, [waitingForLogo]);

  useEffect(() => {
    if (!autoPrint || waitingForLogo) return;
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
  }, [autoPrint, waitingForLogo]);

  const css = `
@page { size: ${widthMm}mm auto; margin: 0; }
html, body { margin: 0; padding: 0; }
${paper ? `.ticket-paper { width: ${widthMm}mm; box-sizing: border-box; margin: 0 auto; background: #fff; border: 1px solid #000; }` : "html, body { background: #fff !important; color: #000 !important; }"}
.ticket { width: ${cols}ch; margin: 0 auto; padding: 3mm 0; box-sizing: content-box;
  font-family: "Courier New", Courier, monospace; font-size: 2.5mm; line-height: 1.25; color: #000; background: #fff; }
.ticket-logo { display: block; margin: 0 auto 1.5mm; max-width: 100%; height: auto; image-rendering: pixelated; }
.ticket-line { white-space: pre; min-height: 1.25em; }
.ticket-bold { font-weight: 700; }
.ticket-big { font-size: 2em; font-weight: 700; line-height: 1.1; }
.ticket-center { text-align: center; }
.ticket-right { text-align: right; }
`;

  return (
    <main data-ticket="">
      <style>{css}</style>
      <div className={paper ? "ticket-paper" : undefined}>
        <div className="ticket">
          {logoUrl && logo.state !== "failed" ? (
            // eslint-disable-next-line @next/next/no-img-element -- URL firmada externa; imagen 1 bit al tamaño exacto
            <img
              src={logoUrl}
              alt=""
              data-ticket-logo=""
              className="ticket-logo"
              style={logo.mm ? { width: `${logo.mm}mm` } : undefined}
              onLoad={(e) =>
                setLogo({ state: "ready", mm: logoWidthMm(e.currentTarget.naturalWidth, widthMm) })
              }
              onError={() => setLogo({ state: "failed", mm: null })}
            />
          ) : null}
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
      </div>
    </main>
  );
}
