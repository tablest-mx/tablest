import TicketPage from "../../_components/ticket-page";

/** Recibo de una venta cobrada: solo lectura, mismo acceso que el recibo en pantalla (`payment.take`). */
export default async function ReciboPage({ params }: PageProps<"/imprimir/recibo/[orderId]">) {
  const { orderId } = await params;
  return <TicketPage request={{ kind: "recibo", orderId }} />;
}
