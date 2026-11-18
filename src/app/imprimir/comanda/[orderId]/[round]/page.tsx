import TicketPage from "../../../_components/ticket-page";

/** Comanda de cocina de una ronda: solo lectura, mismo acceso que la cuenta. */
export default async function ComandaPage({ params }: PageProps<"/imprimir/comanda/[orderId]/[round]">) {
  const { orderId, round } = await params;
  return <TicketPage request={{ kind: "comanda", orderId, round }} />;
}
