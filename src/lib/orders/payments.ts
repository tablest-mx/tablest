// Cálculos puros del cobro (Bloque 3B). Sin imports de servidor: los usan las pantallas y las
// pruebas. SOLO sirven para mostrar y para validar el borrador antes de enviarlo: la base
// recalcula y decide todo el dinero (`pay_order`, `apply_discount`, `refund_order`).
//
// `request_id` del cobro (lo usa la pantalla de la Task 11):
//   * Un identificador NUEVO (`newRequestId`) por cada intento distinto del cajero: al abrir el
//     cobro, y cada vez que cambie algo del cuerpo (pagos, importes, propinas, referencias o la
//     versión de la cuenta). `draftFingerprint(version, pagos)` resume ese cuerpo: si cambió
//     respecto al del último envío, se regenera el identificador.
//   * El MISMO identificador solo cuando el cuerpo es idéntico: doble clic o reintento tras un
//     fallo de red. La base responde con el mismo folio, sin pagos duplicados.
//   * La base responde `conflict` si el mismo identificador llega con otro cuerpo (o si otro
//     cobro ya lo usó): nunca devuelve éxito por un cobro distinto del que el cajero ve.
//   * Lo mismo vale para el reembolso (`refund_order`): identificador nuevo por intento distinto
//     (`refundFingerprint` resume su cuerpo).
//
// Resumen del turno (`get_shift_summary`): `sales_cents` por forma de pago NO incluye la propina
// (va en `tips_cents`) y `refunds_cents` SÍ incluye la propina devuelta; el esperado es
// `sales + tips - refunds`.

export type PaymentMethod = "cash" | "card" | "transfer";

export type PaymentInput = {
  method: PaymentMethod;
  amountCents: number;
  tipCents: number;
  /** Solo efectivo: lo que entregó el cliente. Tarjeta y transferencia, null. */
  receivedCents: number | null;
  /** Folio de terminal o de la transferencia (hasta 60 caracteres). Nunca en efectivo. */
  reference: string | null;
};

export const MAX_PAYMENTS = 20;
export const MAX_REFERENCE = 60;
/** Tope por importe (centavos); el mismo que el de la base para un `integer`. */
const INT32_MAX = 2_147_483_647;

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const isMoney = (v: unknown): v is number => isInt(v) && v >= 0 && v <= INT32_MAX;
// Mismo criterio que la base: sin tabuladores, saltos de línea ni otros caracteres de control.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Identificador nuevo (UUID v4) para un intento de cobro o reembolso. `crypto.randomUUID` solo
 * existe en contextos seguros (HTTPS o localhost); un POS abierto por `http://192.168.x.x` no lo
 * tiene, pero `crypto.getRandomValues` sí: se arma el UUID a mano con él.
 */
export function newRequestId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40; // versión 4
  b[8] = (b[8] & 0x3f) | 0x80; // variante RFC 4122
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Resumen estable del cuerpo de un cobro: cambia si cambia la versión o cualquier campo de un pago. */
export function draftFingerprint(version: number, payments: PaymentInput[]): string {
  return JSON.stringify([
    version,
    payments.map((p) => [p.method, p.amountCents, p.tipCents, p.receivedCents, p.reference ?? null]),
  ]);
}

/**
 * Resumen estable del cuerpo de un reembolso. La base responde `conflict` si el mismo
 * identificador llega con otro importe, propina, forma de devolución o motivo (el comprobante no
 * entra): si cambia esta huella respecto al último envío, se regenera el identificador. El motivo
 * va recortado, como lo manda la acción.
 */
export function refundFingerprint(amountCents: number, tipCents: number, method: PaymentMethod, reason: string): string {
  return JSON.stringify([amountCents, tipCents, method, reason.trim()]);
}

/**
 * Parte `totalCents` en `parts` partes iguales; los centavos sobrantes van de uno en uno a las
 * primeras (10000 entre 3 = 3334, 3333, 3333). Entradas inválidas devuelven `[]`.
 */
export function splitEqual(totalCents: number, parts: number): number[] {
  if (!isInt(totalCents) || totalCents < 0 || !isInt(parts) || parts < 1) return [];
  const base = Math.floor(totalCents / parts);
  const extra = totalCents - base * parts;
  return Array.from({ length: parts }, (_, i) => base + (i < extra ? 1 : 0));
}

/** Lo que falta por cubrir; negativo si los pagos se pasan del total. */
export function remaining(totalCents: number, payments: { amountCents: number }[]): number {
  return totalCents - payments.reduce((sum, p) => sum + p.amountCents, 0);
}

/** Cambio de un pago en efectivo, o null si lo recibido no alcanza para importe y propina. */
export function cashChange(amountCents: number, tipCents: number, receivedCents: number): number | null {
  const change = receivedCents - amountCents - tipCents;
  return change >= 0 ? change : null;
}

/** Propina como porcentaje del importe, mitades hacia arriba (`percent` en puntos porcentuales). */
export function tipFromPercent(amountCents: number, percent: number): number {
  if (!Number.isFinite(amountCents) || !Number.isFinite(percent) || amountCents < 0 || percent < 0) return 0;
  return Math.floor((amountCents * percent + 50) / 100);
}

/**
 * Importe de un descuento manual sobre `baseCents` (bruto menos promociones), para mostrarlo al
 * gerente. Misma fórmula que la base: porcentaje en puntos base (1 a 10000, mitades hacia
 * arriba) o monto fijo de 1 a la base. Null si es inválido (también un porcentaje que redondea
 * a 0): la base lo rechaza igual.
 */
export function discountAmount(baseCents: number, kind: "percent" | "amount", value: number): number | null {
  if (!isInt(baseCents) || baseCents < 1 || !isInt(value)) return null;
  if (kind === "percent") {
    if (value < 1 || value > 10000) return null;
    const amount = Math.floor((baseCents * value + 5000) / 10000);
    return amount >= 1 ? amount : null;
  }
  if (kind === "amount") return value >= 1 && value <= baseCents ? value : null;
  return null;
}

export type DraftErrorCode = "count" | "sum" | "amount" | "tip" | "received" | "reference";
export type DraftValidation =
  | { ok: true }
  | { ok: false; errors: { index: number | null; code: DraftErrorCode }[] };

/**
 * Revisa un borrador de cobro antes de enviarlo (la base lo vuelve a revisar). `index` es la
 * posición del pago con el problema; null para los de todo el borrador (`count`, `sum`).
 */
export function validateDraft(totalCents: number, payments: PaymentInput[]): DraftValidation {
  const errors: { index: number | null; code: DraftErrorCode }[] = [];
  if (payments.length > MAX_PAYMENTS || (payments.length === 0 && totalCents !== 0)) {
    errors.push({ index: null, code: "count" });
  }
  let sum = 0;
  payments.forEach((p, index) => {
    const amountOk = isMoney(p.amountCents);
    const tipOk = isMoney(p.tipCents);
    if (amountOk) sum += p.amountCents;
    if (!amountOk || (tipOk && p.amountCents + p.tipCents === 0)) errors.push({ index, code: "amount" });
    if (!tipOk) errors.push({ index, code: "tip" });
    if (p.method === "cash") {
      if (!isMoney(p.receivedCents) || (amountOk && tipOk && p.receivedCents < p.amountCents + p.tipCents)) {
        errors.push({ index, code: "received" });
      }
    } else if (p.receivedCents !== null) {
      errors.push({ index, code: "received" });
    }
    const ref = p.reference === null ? "" : p.reference.trim();
    if (ref.length > MAX_REFERENCE || CONTROL.test(ref) || (p.method === "cash" && ref !== "")) {
      errors.push({ index, code: "reference" });
    }
  });
  if (sum !== totalCents) errors.push({ index: null, code: "sum" });
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
