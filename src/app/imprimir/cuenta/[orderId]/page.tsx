import TicketPage from "../../_components/ticket-page";

/** Cuenta (precuenta) del cliente: solo lectura, mismo acceso que la cuenta. */
export default async function CuentaPage({ params }: PageProps<"/imprimir/cuenta/[orderId]">) {
  const { orderId } = await params;
  return <TicketPage request={{ kind: "cuenta", orderId }} />;
}
