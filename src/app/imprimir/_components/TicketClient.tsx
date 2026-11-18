"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { btn } from "@/components/ui/classes";
import { useMounted } from "@/lib/orders/use-mounted";
import { ticketLogoUrl } from "@/lib/print/branding";
import { buildTicket, type TicketPayload } from "@/lib/print/ticket";
import TicketView, { notifyParent } from "./TicketView";
import { usePrint } from "./usePrint";

/**
 * Arma el ticket en el navegador (las horas salen en la zona del equipo que imprime) y lo muestra.
 * Antes de montar no pinta nada: así el servidor no deja una hora en otra zona. Una ronda sin
 * líneas activas no imprime: avisa al marco y muestra el aviso.
 *
 * Con `vista` (`?vista=1`) solo se muestra: no llama `window.print()` ni avisa al marco, y el
 * ticket va sobre un fondo neutro al ancho del papel, con un botón que encola `printUrl` (la ruta
 * normal, sin vista) en el gestor de impresión.
 */
export default function TicketClient({
  payload,
  autoPrint = true,
  vista = false,
  printUrl,
}: {
  payload: TicketPayload;
  autoPrint?: boolean;
  vista?: boolean;
  printUrl?: string;
}) {
  const t = useTranslations("print");
  const locale = useLocale() === "en" ? "en" : "es";
  const mounted = useMounted();
  const { print: enqueue } = usePrint();
  const [now] = useState(() => new Date());
  const lines = mounted ? buildTicket(payload, { locale, now }) : null;
  const empty = mounted && lines === null;
  const print = autoPrint && !vista;
  const logoUrl = ticketLogoUrl(payload);

  useEffect(() => {
    if (empty && print) notifyParent("error");
  }, [empty, print]);

  if (!mounted) return null;
  if (!lines) {
    return (
      <p role="alert" data-ticket-error="" className="p-4 text-sm font-medium text-danger">
        {t("noLines")}
      </p>
    );
  }
  if (!vista) return <TicketView lines={lines} widthMm={payload.widthMm} autoPrint={print} logoUrl={logoUrl} />;
  return (
    <div data-ticket-vista="" className="min-h-screen bg-surface-2 print:bg-transparent px-4 py-4 text-ink">
      <div className="mx-auto mb-4 flex max-w-md flex-wrap items-center justify-between gap-3 print:hidden">
        <p className="text-sm font-semibold">{t("vistaPreview")}</p>
        {printUrl ? (
          <button type="button" className={btn} onClick={() => enqueue(printUrl)}>
            {t("printNow")}
          </button>
        ) : null}
      </div>
      <TicketView lines={lines} widthMm={payload.widthMm} autoPrint={false} paper logoUrl={logoUrl} />
    </div>
  );
}
