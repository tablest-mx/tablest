import { comandaUrl, parseVista } from "@/lib/print/frame";
import TicketPage from "../../../_components/ticket-page";

/**
 * Comanda de cocina de una ronda: solo lectura, mismo acceso que la cuenta. `?reimpresa=1` la pide
 * un botón de reimprimir (el ticket dice REIMPRESA); el envío y el cobro no lo llevan. `?vista=1`
 * la muestra en pantalla sin imprimir.
 */
export default async function ComandaPage({ params, searchParams }: PageProps<"/imprimir/comanda/[orderId]/[round]">) {
  const { orderId, round } = await params;
  const sp = await searchParams;
  const reprint = sp.reimpresa === "1";
  const vista = parseVista(sp.vista);
  return (
    <TicketPage
      request={{ kind: "comanda", orderId, round, reprint }}
      vista={vista}
      printUrl={comandaUrl(orderId, Number(round), { reprint })}
    />
  );
}
