import { parseVista, reciboUrl } from "@/lib/print/frame";
import TicketPage from "../../_components/ticket-page";

/**
 * Recibo de una venta cobrada: solo lectura, mismo acceso que el recibo en pantalla (`payment.take`).
 * `?vista=1`: se muestra sin imprimir.
 */
export default async function ReciboPage({ params, searchParams }: PageProps<"/imprimir/recibo/[orderId]">) {
  const { orderId } = await params;
  const vista = parseVista((await searchParams).vista);
  return <TicketPage request={{ kind: "recibo", orderId }} vista={vista} printUrl={reciboUrl(orderId)} />;
}
