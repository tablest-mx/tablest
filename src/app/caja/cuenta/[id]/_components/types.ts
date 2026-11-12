import type { OrderErrorKey } from "@/lib/orders/errors";
import type { OrderLine } from "@/lib/orders/service";

/** Una acción de la pantalla: devuelve true si se hizo (el que la pidió puede cerrar su formulario). */
export type ActionHandler<A extends unknown[]> = (...args: A) => Promise<boolean>;

/** Datos de una línea nueva; el navegador manda solo ids, cantidad y nota (nunca precios). */
export type NewLine = { productId: string; qty: number; note: string; modifierIds: string[] };

export type Notice =
  | { kind: "error"; key: OrderErrorKey }
  | { kind: "stale" }
  | { kind: "sent"; round: number };

export type { OrderLine };
