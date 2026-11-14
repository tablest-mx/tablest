// Lógica pura de la pantalla de cobro (Bloque 3B, Task 11): borrador de pagos, modos (un pago,
// por montos, partes iguales), identificador del intento (`request_id`), persistencia del
// borrador y veredicto de la respuesta. Sin React ni servidor: se prueba aparte. SOLO sirve para
// armar y mostrar el borrador; la base recalcula y decide todo el dinero (`pay_order`).
import type { OrderErrorKey, OrderResult } from "./errors";
import {
  MAX_PAYMENTS,
  draftFingerprint,
  remaining,
  splitEqual,
  type PaymentInput,
  type PaymentMethod,
} from "./payments";
import type { OrderPaid } from "./service";

export type CheckoutMode = "single" | "amounts" | "equal";

export type CheckoutDraft = {
  orderId: string;
  /** Versión de la cuenta que vio el cajero: es la que se cobra (`expectedVersion`). */
  version: number;
  /** Identificador del intento actual; cambia solo cuando cambia el cuerpo (ver `prepareSend`). */
  requestId: string;
  /** Huella del cuerpo para el que se creó `requestId`. */
  bodyKey: string;
  mode: CheckoutMode;
  /** Partes del modo `equal` (2 a 20). */
  parts: number;
  payments: PaymentInput[];
};

const MODES: readonly CheckoutMode[] = ["single", "amounts", "equal"];
const METHODS: readonly PaymentMethod[] = ["cash", "card", "transfer"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INT32_MAX = 2_147_483_647;

const cashPayment = (amountCents: number): PaymentInput => ({
  method: "cash",
  amountCents,
  tipCents: 0,
  receivedCents: amountCents,
  reference: null,
});

/** Un pago en efectivo, exacto, por todo el total (ninguno si la cuenta está en 0). */
export function newDraft(orderId: string, version: number, totalCents: number, requestId: string): CheckoutDraft {
  const payments = totalCents > 0 ? [cashPayment(totalCents)] : [];
  return {
    orderId,
    version,
    requestId,
    bodyKey: draftFingerprint(version, payments),
    mode: "single",
    parts: 2,
    payments,
  };
}

/** Partes iguales posibles: de 2 a 20 y nunca más que centavos (una parte en 0 no se puede cobrar). */
function clampParts(parts: number, totalCents: number): number {
  const wanted = Number.isFinite(parts) ? Math.trunc(parts) : 2;
  const max = Math.min(MAX_PAYMENTS, totalCents);
  return Math.max(Math.min(2, totalCents), Math.min(max, wanted));
}

/** Pone `received` exacto si el pago es en efectivo; en otro caso lo limpia. */
function settleCash(p: PaymentInput): PaymentInput {
  return p.method === "cash"
    ? { ...p, receivedCents: p.amountCents + p.tipCents, reference: null }
    : { ...p, receivedCents: null };
}

/**
 * Cambia de modo conservando forma de pago, referencia y propina de cada fila cuando puede. A un
 * solo pago, las propinas de todas las filas se juntan en la única (no se pierden). En los demás
 * cambios la propina de cada fila se conserva como importe: la pantalla avisa que la revisen
 * (`tipsNeedReview`).
 */
export function setMode(draft: CheckoutDraft, mode: CheckoutMode, totalCents: number, parts?: number): CheckoutDraft {
  if (totalCents <= 0) return { ...draft, mode, payments: [] };
  const first = draft.payments[0];
  if (mode === "single") {
    const base = first ?? cashPayment(totalCents);
    const tips = draft.payments.reduce((sum, x) => sum + x.tipCents, 0);
    const p = { ...base, amountCents: totalCents, tipCents: tips };
    return {
      ...draft,
      mode,
      payments: [keepReceived(base, p)],
    };
  }
  if (mode === "amounts") {
    return { ...draft, mode, payments: draft.payments.length > 0 ? draft.payments : [cashPayment(totalCents)] };
  }
  const n = clampParts(parts ?? draft.parts, totalCents);
  const amounts = splitEqual(totalCents, n);
  const payments = amounts.map((amountCents, i) => {
    const prev = draft.payments[i];
    if (!prev) return cashPayment(amountCents);
    return keepReceived(prev, { ...prev, amountCents });
  });
  return { ...draft, mode, parts: n, payments };
}

/**
 * Tras un cambio de modo o de partes: había propinas y cambió el reparto de importes o el total de
 * propinas. Las propinas son importes fijos por fila: si su base cambió, el cajero debe revisarlas.
 */
export function tipsNeedReview(before: PaymentInput[], after: PaymentInput[]): boolean {
  const tips = (ps: PaymentInput[]) => ps.reduce((sum, x) => sum + x.tipCents, 0);
  if (tips(before) === 0 && tips(after) === 0) return false;
  return (
    before.length !== after.length ||
    before.some((x, i) => after[i]?.amountCents !== x.amountCents) ||
    tips(before) !== tips(after)
  );
}

/** Tras cambiar importe o propina: lo recibido de más se conserva si todavía alcanza. */
function keepReceived(before: PaymentInput, after: PaymentInput): PaymentInput {
  if (after.method !== "cash") return { ...after, receivedCents: null };
  const need = after.amountCents + after.tipCents;
  const wasExact = before.receivedCents === before.amountCents + before.tipCents;
  const received = after.receivedCents;
  const keep = received !== null && received >= need && !wasExact;
  return { ...after, receivedCents: keep ? received : need, reference: null };
}

/** Agrega un pago en efectivo por lo que falta (hasta 20). */
export function addPayment(draft: CheckoutDraft, totalCents: number): CheckoutDraft {
  if (draft.payments.length >= MAX_PAYMENTS) return draft;
  const rest = Math.max(0, remaining(totalCents, draft.payments));
  return { ...draft, payments: [...draft.payments, cashPayment(rest)] };
}

/**
 * Cambia campos de un pago. Al cambiar de forma de pago, el efectivo vuelve exacto y sin
 * referencia y tarjeta o transferencia sin `receivedCents`. Al cambiar importe o propina de un
 * pago en efectivo, lo recibido sigue al total si estaba exacto o si ya no alcanza. Si el patch
 * trae `receivedCents` se respeta tal cual (la validación avisa si no alcanza).
 */
export function updatePayment(draft: CheckoutDraft, index: number, patch: Partial<PaymentInput>): CheckoutDraft {
  const prev = draft.payments[index];
  if (!prev) return draft;
  let next: PaymentInput = { ...prev, ...patch };
  if (patch.method !== undefined && patch.method !== prev.method) {
    next = settleCash(next);
    if (next.method === "cash") next = { ...next, reference: null };
  } else if (next.method === "cash" && patch.receivedCents === undefined) {
    if (patch.amountCents !== undefined || patch.tipCents !== undefined) next = keepReceived(prev, next);
  }
  const payments = draft.payments.map((p, i) => (i === index ? next : p));
  return { ...draft, payments };
}

/** Quita un pago; la cuenta nunca se queda sin ninguno. */
export function removePayment(draft: CheckoutDraft, index: number): CheckoutDraft {
  if (draft.payments.length <= 1 || index < 0 || index >= draft.payments.length) return draft;
  return { ...draft, payments: draft.payments.filter((_, i) => i !== index) };
}

// ------------------------------------------------------------------ identificador del intento

/** Cuerpo tal como viaja: referencia recortada (vacía = null) y sin referencia en efectivo. */
export function normalizePayments(payments: PaymentInput[]): PaymentInput[] {
  return payments.map((p) => {
    const ref = p.reference === null ? "" : p.reference.trim();
    return {
      method: p.method,
      amountCents: p.amountCents,
      tipCents: p.tipCents,
      receivedCents: p.method === "cash" ? p.receivedCents : null,
      reference: p.method === "cash" || ref === "" ? null : ref,
    };
  });
}

/**
 * Prepara el envío: cuerpo normalizado y `requestId`. El MISMO identificador solo si el cuerpo
 * es idéntico al del identificador vigente (doble clic o reintento tras un fallo); si cambió
 * algo (pagos, importes, propinas, referencias o versión) se genera uno NUEVO con `make`. La
 * base responde `conflict` si un identificador llega con otro cuerpo.
 */
export function prepareSend(draft: CheckoutDraft, make: () => string): CheckoutDraft {
  const payments = normalizePayments(draft.payments);
  const bodyKey = draftFingerprint(draft.version, payments);
  if (bodyKey === draft.bodyKey) return { ...draft, payments };
  return { ...draft, payments, bodyKey, requestId: make() };
}

/**
 * Fuerza un identificador nuevo para el MISMO cuerpo (tras `conflict`: ese id no produjo este
 * cobro, así que repetirlo daría `conflict` otra vez). La huella queda la del cuerpo actual, así
 * que `prepareSend` conserva el id nuevo.
 */
export function renewRequest(draft: CheckoutDraft, make: () => string): CheckoutDraft {
  return {
    ...draft,
    requestId: make(),
    bodyKey: draftFingerprint(draft.version, normalizePayments(draft.payments)),
  };
}

// ------------------------------------------------------------------ resumen y propinas

export type CheckoutSummary = {
  paidCents: number;
  remainingCents: number;
  tipsCents: number;
  /** Cambio total a devolver (solo efectivo con lo recibido suficiente). */
  changeCents: number;
  /** Lo que paga el cliente en total: cuenta más propinas. */
  grandCents: number;
};

export function checkoutSummary(totalCents: number, payments: PaymentInput[]): CheckoutSummary {
  const paidCents = payments.reduce((s, p) => s + p.amountCents, 0);
  const tipsCents = payments.reduce((s, p) => s + p.tipCents, 0);
  const changeCents = payments.reduce((s, p) => {
    if (p.method !== "cash" || p.receivedCents === null) return s;
    const c = p.receivedCents - p.amountCents - p.tipCents;
    return c > 0 ? s + c : s;
  }, 0);
  return {
    paidCents,
    remainingCents: remaining(totalCents, payments),
    tipsCents,
    changeCents,
    grandCents: totalCents + tipsCents,
  };
}

/**
 * Pagos cuya propina supera su propio importe (más del 100 %): casi siempre un cero de más al
 * teclear. La pantalla pide confirmación; la base no cambia (review T5 M8).
 */
export function tipWarnings(payments: PaymentInput[]): number[] {
  const out: number[] = [];
  payments.forEach((p, i) => {
    if (p.tipCents > 0 && p.tipCents > p.amountCents) out.push(i);
  });
  return out;
}

/** La casilla "la propina es correcta" vale solo para la huella exacta que se confirmó. */
export function tipConfirmed(warned: number[], okFor: string | null, fingerprint: string): boolean {
  return warned.length === 0 || okFor === fingerprint;
}

// ------------------------------------------------------------------ campos y Confirmar

/**
 * Campos de importe con texto que no es un importe ("$100", "10.505"): su valor NO entra al
 * borrador, así que mientras haya alguno se cobraría otra cosa de la que se ve. Claves
 * `fila:campo`. Devuelve el mismo conjunto si nada cambia.
 */
export function setFieldInvalid(set: ReadonlySet<string>, key: string, bad: boolean): ReadonlySet<string> {
  if (set.has(key) === bad) return set;
  const next = new Set(set);
  if (bad) next.add(key);
  else next.delete(key);
  return next;
}

/** Errores del sondeo que dejan la pantalla sin poder cobrar (no un fallo pasajero de red). */
export function pollBlocks(error: OrderErrorKey | null): boolean {
  return error === "forbidden" || error === "no_device" || error === "not_found";
}

export type ConfirmBlock = "submitting" | "poll" | "no_shift" | "empty" | "field" | "invalid" | "tip";

/** Por qué Confirmar está deshabilitado (el primero que aplica); null si se puede cobrar. */
export function confirmBlock(s: {
  submitting: boolean;
  pollBlocked: boolean;
  activeLines: number;
  invalidFields: number;
  draftValid: boolean;
  tipsConfirmed: boolean;
  /** El turno de la cuenta no está abierto (`false`): no se puede cobrar. Ausente = se supone abierto. */
  shiftOpen?: boolean;
}): ConfirmBlock | null {
  if (s.submitting) return "submitting";
  if (s.pollBlocked) return "poll";
  if (s.shiftOpen === false) return "no_shift";
  if (s.activeLines === 0) return "empty";
  if (s.invalidFields > 0) return "field";
  if (!s.draftValid) return "invalid";
  if (!s.tipsConfirmed) return "tip";
  return null;
}

// ------------------------------------------------------------------ persistencia (sessionStorage)

export const draftKey = (orderId: string): string => `tablest:checkout:${orderId}`;

export const serializeDraft = (draft: CheckoutDraft): string => JSON.stringify(draft);

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const isMoney = (v: unknown): v is number => isInt(v) && v >= 0 && v <= INT32_MAX;

function paymentOf(v: unknown): PaymentInput | null {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const p = v as Record<string, unknown>;
  if (typeof p.method !== "string" || !METHODS.includes(p.method as PaymentMethod)) return null;
  if (!isMoney(p.amountCents) || !isMoney(p.tipCents)) return null;
  if (p.receivedCents !== null && !isMoney(p.receivedCents)) return null;
  if (p.reference !== null && typeof p.reference !== "string") return null;
  return {
    method: p.method as PaymentMethod,
    amountCents: p.amountCents,
    tipCents: p.tipCents,
    receivedCents: p.receivedCents,
    reference: p.reference,
  };
}

/** Lee un borrador guardado; null si es de otra cuenta o versión o está mal formado. */
export function parseDraft(raw: string | null, orderId: string, version: number): CheckoutDraft | null {
  if (raw === null) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const d = v as Record<string, unknown>;
  if (d.orderId !== orderId || d.version !== version) return null;
  if (typeof d.requestId !== "string" || !UUID.test(d.requestId)) return null;
  if (typeof d.bodyKey !== "string") return null;
  if (typeof d.mode !== "string" || !MODES.includes(d.mode as CheckoutMode)) return null;
  if (!isInt(d.parts) || d.parts < 1 || d.parts > MAX_PAYMENTS) return null;
  if (!Array.isArray(d.payments) || d.payments.length > MAX_PAYMENTS) return null;
  const payments: PaymentInput[] = [];
  for (const raw of d.payments) {
    const p = paymentOf(raw);
    if (!p) return null;
    payments.push(p);
  }
  return {
    orderId,
    version,
    requestId: d.requestId,
    bodyKey: d.bodyKey,
    mode: d.mode as CheckoutMode,
    parts: d.parts,
    payments,
  };
}

// ------------------------------------------------------------------ respuesta

/**
 * `done`: cobrada. `stale`: la cuenta cambió; se descarta el borrador y se recarga. `retry`:
 * falla de red o servidor (`failed`): se puede repetir con el MISMO `requestId`. `blocked`: la
 * base lo rechazó con una razón (`conflict`, `forbidden`, `invalid`, `no_open_shift`…): se
 * muestra el motivo y, si fue `conflict`, se recarga la cuenta.
 */
export function payOutcome(res: OrderResult<OrderPaid>): "done" | "stale" | "retry" | "blocked" {
  if (res.ok) return "done";
  const e: OrderErrorKey = res.error;
  if (e === "stale") return "stale";
  if (e === "failed") return "retry";
  return "blocked";
}

/**
 * Qué hacer tras un cobro fallido. `stale`: la cuenta cambió; se borra el borrador guardado y se
 * recarga (el borrador nuevo trae su propio id). `failed`: ambiguo; se repite con el MISMO id
 * (la base devuelve el mismo folio si ya se cobró). `conflict`: ese id no produjo este cobro; se
 * recarga y se fuerza un id nuevo (si no, repetir daría `conflict` sin fin). El resto se muestra.
 */
export function payFailurePlan(error: OrderErrorKey): { reload: boolean; discardStored: boolean; renewRequest: boolean } {
  if (error === "stale") return { reload: true, discardStored: true, renewRequest: false };
  if (error === "conflict") return { reload: true, discardStored: false, renewRequest: true };
  return { reload: false, discardStored: false, renewRequest: false };
}

/**
 * El aviso que queda tras recargar (`reload`: resultado de la recarga, null si no se recargó).
 * Si la cuenta resultó cobrada se redirige a su venta y no se marca error; un `stale` que no
 * se pudo recargar se muestra como `failed`.
 */
export function payErrorAfterReload(
  error: OrderErrorKey,
  reload: "ok" | "failed" | "redirected" | null,
): OrderErrorKey | null {
  if (reload === "redirected") return null;
  if (error === "stale" && reload === "failed") return "failed";
  return error;
}
