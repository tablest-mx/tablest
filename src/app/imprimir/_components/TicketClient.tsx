"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { useMounted } from "@/lib/orders/use-mounted";
import { buildTicket, type TicketPayload } from "@/lib/print/ticket";
import TicketView, { notifyParent } from "./TicketView";

/**
 * Arma el ticket en el navegador (las horas salen en la zona del equipo que imprime) y lo muestra.
 * Antes de montar no pinta nada: así el servidor no deja una hora en otra zona. Una ronda sin
 * líneas activas no imprime: avisa al marco y muestra el aviso.
 */
export default function TicketClient({
  payload,
  autoPrint = true,
}: {
  payload: TicketPayload;
  autoPrint?: boolean;
}) {
  const t = useTranslations("print");
  const locale = useLocale() === "en" ? "en" : "es";
  const mounted = useMounted();
  const [now] = useState(() => new Date());
  const lines = mounted ? buildTicket(payload, { locale, now }) : null;
  const empty = mounted && lines === null;

  useEffect(() => {
    if (empty && autoPrint) notifyParent("error");
  }, [empty, autoPrint]);

  if (!mounted) return null;
  if (!lines) {
    return (
      <p role="alert" data-ticket-error="" className="p-4 text-sm font-medium text-danger">
        {t("noLines")}
      </p>
    );
  }
  return <TicketView lines={lines} widthMm={payload.widthMm} autoPrint={autoPrint} />;
}
