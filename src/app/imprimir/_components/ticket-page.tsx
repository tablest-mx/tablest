import { redirect } from "next/navigation";
import { boardErrorKey } from "@/lib/orders/errors";
import { loadTicket, type TicketRequest } from "@/lib/print/load";
import TicketClient from "./TicketClient";
import TicketError from "./TicketError";

/** Cuerpo común de las rutas `/imprimir/*`: lee con la sesión de caja y pinta el ticket o el motivo. */
export default async function TicketPage({ request }: { request: TicketRequest }) {
  const res = await loadTicket(request);
  if (!res.ok) {
    if (res.error === "unauthenticated") redirect("/login");
    return <TicketError errorKey={boardErrorKey(res.error)} />;
  }
  return <TicketClient payload={res.data} />;
}
