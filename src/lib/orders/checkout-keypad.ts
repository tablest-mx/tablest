import { quickAmounts } from "@/lib/design/keypad";

/**
 * Teclado numérico del cobro: UN solo teclado en pantalla, ligado a la fila activa y, dentro de
 * ella, al campo activo (Importe, Propina o Recibido). Aquí solo se decide QUÉ campo y QUÉ fila;
 * el valor sigue saliendo de `nextText` + `parseAmountText` y entra al borrador por
 * `updatePayment`, igual que con el teclado físico.
 */
export type KeypadField = "amount" | "tip" | "received";

/** Lo que define qué campos tiene una fila: Importe solo "Por montos"; Recibido solo en efectivo. */
export type RowFieldsContext = { amountEditable: boolean; isCash: boolean };

/** Campos de importe que la fila muestra, en el orden en que aparecen. */
export function availableFields(ctx: RowFieldsContext): KeypadField[] {
  const out: KeypadField[] = [];
  if (ctx.amountEditable) out.push("amount");
  out.push("tip");
  if (ctx.isCash) out.push("received");
  return out;
}

/**
 * Campo activo cuando el cajero aún no eligió ninguno: "Por montos" lo primero es repartir
 * (Importe); si no, en efectivo lo recibido; si no, la propina (el único que queda).
 */
export function defaultField(ctx: RowFieldsContext): KeypadField {
  if (ctx.amountEditable) return "amount";
  if (ctx.isCash) return "received";
  return "tip";
}

/** Campo que de verdad usa el teclado: el elegido si la fila lo muestra; si no, el de por defecto. */
export function resolveField(requested: KeypadField | null, ctx: RowFieldsContext): KeypadField {
  return requested !== null && availableFields(ctx).includes(requested) ? requested : defaultField(ctx);
}

/**
 * Elección guardada tras un cambio en la fila. Un cambio de modo (aparece o desaparece Importe)
 * la olvida para que mande el de por defecto; un cambio de forma de pago que oculta el campo
 * elegido (Recibido al pasar a Terminal) también. En otro caso se conserva.
 */
export function fieldAfterChange(
  requested: KeypadField | null,
  prev: RowFieldsContext,
  next: RowFieldsContext,
): KeypadField | null {
  if (requested === null) return null;
  if (prev.amountEditable !== next.amountEditable) return null;
  return availableFields(next).includes(requested) ? requested : null;
}

/** Fila activa válida para `count` pagos (sin pagos no hay fila activa: -1). */
export function clampRow(active: number, count: number): number {
  if (count <= 0) return -1;
  return Math.min(Math.max(active, 0), count - 1);
}

/**
 * Fila activa tras quitar el pago `removed` de `count` (antes de quitarlo). Si se quita una fila
 * anterior, la activa sube una posición y sigue siendo el mismo pago; si se quita la activa, pasa
 * a la que ocupa su lugar (o a la última).
 */
export function rowAfterRemove(active: number, removed: number, count: number): number {
  if (removed < 0 || removed >= count || count <= 1) return clampRow(active, count);
  const next = removed < active ? active - 1 : active;
  return clampRow(next, count - 1);
}

/** Montos rápidos (billetes) del teclado: solo para Recibido; el exacto ya tiene su botón. */
export function keypadQuick(field: KeypadField, exactCents: number): number[] {
  if (field !== "received") return [];
  return quickAmounts(exactCents / 100).slice(1);
}
