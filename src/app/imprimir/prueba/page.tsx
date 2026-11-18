import TicketPage from "../_components/ticket-page";

/**
 * Ticket de prueba: solo lectura. Lo abre solo un dueño o gerente con correo del negocio de la
 * dirección (`?org=`); `loadTicket` lo comprueba otra vez en el servidor.
 */
export default async function PruebaPage({ searchParams }: PageProps<"/imprimir/prueba">) {
  const wanted = (await searchParams).org;
  const org = Array.isArray(wanted) ? wanted[0] : wanted;
  return <TicketPage request={{ kind: "prueba", org: org ?? "" }} />;
}
