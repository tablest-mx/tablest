// Permisos que abren cada ticket de /imprimir/* (puro; lo usa load.ts y lo prueban las pruebas).
// El primero que la persona tenga basta. Cuenta y recibo salen en el aparato del cajero: solo
// payment.take. La comanda sigue con order.manage (o payment.take, como el cobro).

export type TicketKind = "comanda" | "cuenta" | "recibo" | "prueba";
export type TicketPermission = "order.manage" | "payment.take";

export function ticketPermissions(kind: TicketKind): TicketPermission[] {
  switch (kind) {
    case "cuenta":
    case "recibo":
      return ["payment.take"];
    case "comanda":
      return ["order.manage", "payment.take"];
    default:
      return [];
  }
}
