import { parseVista, pruebaUrl } from "@/lib/print/frame";
import TicketPage from "../_components/ticket-page";

/**
 * Ticket de prueba: solo lectura. Lo abre solo un dueño o gerente con correo del negocio de la
 * dirección (`?org=`); `loadTicket` lo comprueba otra vez en el servidor. `?vista=1`: sin imprimir.
 */
export default async function PruebaPage({ searchParams }: PageProps<"/imprimir/prueba">) {
  const sp = await searchParams;
  const org = Array.isArray(sp.org) ? sp.org[0] : sp.org;
  const vista = parseVista(sp.vista);
  return <TicketPage request={{ kind: "prueba", org: org ?? "" }} vista={vista} printUrl={pruebaUrl(org ?? "")} />;
}
