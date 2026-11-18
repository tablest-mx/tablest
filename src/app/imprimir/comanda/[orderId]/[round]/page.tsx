import TicketPage from "../../../_components/ticket-page";

/**
 * Comanda de cocina de una ronda: solo lectura, mismo acceso que la cuenta. `?reimpresa=1` la pide
 * un botón de reimprimir (el ticket dice REIMPRESA); el envío y el cobro no lo llevan.
 */
export default async function ComandaPage({
  params,
  searchParams,
}: PageProps<"/imprimir/comanda/[orderId]/[round]">) {
  const { orderId, round } = await params;
  const reprint = (await searchParams).reimpresa === "1";
  return <TicketPage request={{ kind: "comanda", orderId, round, reprint }} />;
}
