import { redirect } from "next/navigation";
import { boardErrorKey } from "@/lib/orders/errors";
import { loadTicket, type TicketRequest } from "@/lib/print/load";
import TicketClient from "./TicketClient";
import TicketError from "./TicketError";

/**
 * Cuerpo común de las rutas `/imprimir/*`: lee con la sesión de caja y pinta el ticket o el motivo.
 * Con `vista` (`?vista=1`) el ticket solo se muestra: `printUrl` es la ruta normal (sin vista) que
 * encola el botón "Imprimir". El acceso es el mismo con o sin vista.
 */
export default async function TicketPage({
  request,
  vista = false,
  printUrl,
}: {
  request: TicketRequest;
  vista?: boolean;
  printUrl: string;
}) {
  const res = await loadTicket(request);
  if (!res.ok) {
    if (res.error === "unauthenticated") redirect("/login");
    return <TicketError errorKey={boardErrorKey(res.error)} />;
  }
  return <TicketClient payload={res.data} vista={vista} printUrl={printUrl} />;
}
