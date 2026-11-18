import { cuentaUrl, parseVista } from "@/lib/print/frame";
import TicketPage from "../../_components/ticket-page";

/** Cuenta (precuenta) del cliente: solo lectura, mismo acceso que la cuenta. `?vista=1`: sin imprimir. */
export default async function CuentaPage({ params, searchParams }: PageProps<"/imprimir/cuenta/[orderId]">) {
  const { orderId } = await params;
  const vista = parseVista((await searchParams).vista);
  return <TicketPage request={{ kind: "cuenta", orderId }} vista={vista} printUrl={cuentaUrl(orderId)} />;
}
