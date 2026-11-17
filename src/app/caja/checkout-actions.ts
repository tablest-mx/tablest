"use server";

import { isUuid } from "@/lib/catalog/service-core";
import { requireOrderCtx, type OrderPermission } from "@/lib/orders/context";
import { hasControlChars } from "@/lib/orders/text";
import { fail, ok, type OrderResult } from "@/lib/orders/errors";
import {
  MAX_PAYMENTS,
  MAX_REFERENCE,
  type PaymentInput,
  type PaymentMethod,
} from "@/lib/orders/payments";
import {
  applyDiscount,
  findSaleByFolio,
  getClockedMembers,
  getSale,
  getShiftSummary,
  listShiftSales,
  payOrder,
  refundOrder,
  removeDiscount,
  removePromotion,
  setOrderCustomer,
  type ClockedMembers,
  type OrderCtx,
} from "@/lib/orders/service";
import { getTipConfig, listTipMembers, type TipConfig, type TipMember } from "@/lib/orders/tips";

/**
 * Acciones de servidor del cobro, los descuentos, los reembolsos y las ventas (Bloque 3B).
 * Puntos de entrada PÚBLICOS: toda entrada es no confiable y se valida aquí ANTES de pedir el
 * contexto (la base la valida de nuevo). Ninguna recibe `orgId`: el negocio sale de la sesión y
 * la sucursal de la caja vinculada. Ninguna calcula importes ni revalida rutas: la base es la
 * autoridad y la pantalla se refresca con su propia lectura.
 */

const INT32_MAX = 2_147_483_647;
const MAX_REASON = 200;
const MAX_NAME = 120;

async function run<T>(
  label: string,
  permission: OrderPermission,
  fn: (ctx: OrderCtx) => Promise<OrderResult<T>>,
): Promise<OrderResult<T>> {
  try {
    const ctx = await requireOrderCtx(permission, null);
    if (!ctx.ok) return ctx;
    return await fn(ctx.data);
  } catch (e) {
    console.error(`${label} falló`, e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}

const obj = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const isVersion = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= INT32_MAX;
/** Importe que cabe en el `integer` de la base. */
const isMoney = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= INT32_MAX;
const isMethod = (v: unknown): v is PaymentMethod => v === "cash" || v === "card" || v === "transfer";
// Sin tabuladores, saltos de línea ni otros caracteres de control (igual que la base).
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Texto obligatorio (1..max tras recortar) o null si no cumple. */
function reqText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= 1 && t.length <= max ? t : null;
}

/** Motivo obligatorio y sin caracteres de control (descuento y promoción quitada); null si no cumple. */
function reasonText(v: unknown, max: number): string | null {
  const t = reqText(v, max);
  return t !== null && !hasControlChars(t) ? t : null;
}

/** Texto opcional: vacío o solo espacios -> null; lo que no es texto o es muy largo -> undefined. */
function optText(v: unknown, max: number): string | null | undefined {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  if (t.length > max) return undefined;
  return t === "" ? null : t;
}

/** Comprobante de gerente: UUID, o ausente = null; cualquier otra cosa es inválida (undefined). */
function authOf(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  return isUuid(v) ? v : undefined;
}

/** Un pago del borrador con la misma forma que exige `pay_order`, o null. La referencia queda recortada. */
function paymentOf(v: unknown): PaymentInput | null {
  const p = obj(v);
  if (!isMethod(p.method) || !isMoney(p.amountCents) || !isMoney(p.tipCents)) return null;
  if (p.amountCents + p.tipCents === 0) return null;
  const received = p.receivedCents === undefined ? null : p.receivedCents;
  const ref = optText(p.reference, MAX_REFERENCE);
  if (ref === undefined || (ref !== null && CONTROL.test(ref))) return null;
  if (p.method === "cash") {
    if (!isMoney(received) || received < p.amountCents + p.tipCents || ref !== null) return null;
  } else if (received !== null) {
    return null;
  }
  return {
    method: p.method,
    amountCents: p.amountCents,
    tipCents: p.tipCents,
    receivedCents: received,
    reference: ref,
  };
}

// ---------------------------------------------------------------------------- cobro

/**
 * Cobra y cierra la cuenta. `input`: `{ orderId, expectedVersion, requestId, payments: [{ method,
 * amountCents, tipCents, receivedCents, reference }] }`, de 0 a 20 pagos (0 solo si el total
 * es 0; la base lo decide). `requestId`: UUID nuevo por cada intento distinto (ver `payments.ts`).
 */
export async function payOrderAction(input: unknown) {
  const i = obj(input);
  if (
    !isUuid(i.orderId) ||
    !isVersion(i.expectedVersion) ||
    !isUuid(i.requestId) ||
    !Array.isArray(i.payments) ||
    i.payments.length > MAX_PAYMENTS
  ) {
    return fail("invalid");
  }
  const payments: PaymentInput[] = [];
  for (const raw of i.payments) {
    const p = paymentOf(raw);
    if (!p) return fail("invalid");
    payments.push(p);
  }
  const { orderId, expectedVersion, requestId } = i;
  return run("payOrderAction", "payment.take", (c) => payOrder(c, orderId, expectedVersion, payments, requestId));
}

// ---------------------------------------------------------------------------- descuentos y cliente

/**
 * `input`: `{ orderId, expectedVersion, kind: "percent" | "amount", value, reason,
 * authorizationId }`. `value`: puntos base de 1 a 10000 (porcentaje) o centavos positivos
 * (monto). El comprobante, si lo hay, va atado a cuenta, versión, motivo e importe.
 */
export async function applyDiscountAction(input: unknown) {
  const i = obj(input);
  const reason = reasonText(i.reason, MAX_REASON);
  const authorizationId = authOf(i.authorizationId);
  const kind = i.kind;
  const valueOk =
    kind === "percent"
      ? typeof i.value === "number" && Number.isInteger(i.value) && i.value >= 1 && i.value <= 10000
      : kind === "amount" && isMoney(i.value) && i.value >= 1;
  if (
    !isUuid(i.orderId) ||
    !isVersion(i.expectedVersion) ||
    (kind !== "percent" && kind !== "amount") ||
    !valueOk ||
    typeof i.value !== "number" ||
    !reason ||
    authorizationId === undefined
  ) {
    return fail("invalid");
  }
  const { orderId, expectedVersion, value } = i;
  return run("applyDiscountAction", "order.manage", (c) =>
    applyDiscount(c, orderId, expectedVersion, kind, value, reason, authorizationId),
  );
}

export async function removeDiscountAction(input: unknown) {
  const i = obj(input);
  if (!isUuid(i.orderId) || !isVersion(i.expectedVersion)) return fail("invalid");
  const { orderId, expectedVersion } = i;
  return run("removeDiscountAction", "order.manage", (c) => removeDiscount(c, orderId, expectedVersion));
}

/** `input`: `{ orderId, expectedVersion, promotionId, reason, authorizationId }`. */
export async function removePromotionAction(input: unknown) {
  const i = obj(input);
  const reason = reasonText(i.reason, MAX_REASON);
  const authorizationId = authOf(i.authorizationId);
  if (
    !isUuid(i.orderId) ||
    !isVersion(i.expectedVersion) ||
    !isUuid(i.promotionId) ||
    !reason ||
    authorizationId === undefined
  ) {
    return fail("invalid");
  }
  const { orderId, expectedVersion, promotionId } = i;
  return run("removePromotionAction", "order.manage", (c) =>
    removePromotion(c, orderId, expectedVersion, promotionId, reason, authorizationId),
  );
}

/** `input`: `{ orderId, expectedVersion, customerName }`; vacío = quitar el nombre. */
export async function setOrderCustomerAction(input: unknown) {
  const i = obj(input);
  const name = optText(i.customerName, MAX_NAME);
  if (!isUuid(i.orderId) || !isVersion(i.expectedVersion) || name === undefined) return fail("invalid");
  const { orderId, expectedVersion } = i;
  return run("setOrderCustomerAction", "order.manage", (c) =>
    setOrderCustomer(c, orderId, expectedVersion, name),
  );
}

// ---------------------------------------------------------------------------- reembolsos y ventas

/**
 * `input`: `{ orderId, amountCents, tipCents, method, reason, requestId, authorizationId }`.
 * `requestId`: UUID nuevo por cada intento distinto (ver `payments.ts`).
 */
export async function refundOrderAction(input: unknown) {
  const i = obj(input);
  const reason = reqText(i.reason, MAX_REASON);
  const authorizationId = authOf(i.authorizationId);
  if (
    !isUuid(i.orderId) ||
    !isMoney(i.amountCents) ||
    !isMoney(i.tipCents) ||
    i.amountCents + i.tipCents === 0 ||
    !isMethod(i.method) ||
    !reason ||
    !isUuid(i.requestId) ||
    authorizationId === undefined
  ) {
    return fail("invalid");
  }
  const { orderId, amountCents, tipCents, method, requestId } = i;
  return run("refundOrderAction", "payment.take", (c) =>
    refundOrder(c, orderId, { amountCents, tipCents, method, reason, requestId, authorizationId }),
  );
}

export async function getSaleAction(orderId: unknown) {
  if (!isUuid(orderId)) return fail("invalid");
  return run("getSaleAction", "payment.take", (c) => getSale(c, orderId));
}

export async function listShiftSalesAction(shiftId: unknown) {
  if (!isUuid(shiftId)) return fail("invalid");
  return run("listShiftSalesAction", "payment.take", (c) => listShiftSales(c, shiftId));
}

export async function findSaleByFolioAction(folio: unknown) {
  if (!isVersion(folio)) return fail("invalid");
  return run("findSaleByFolioAction", "payment.take", (c) => findSaleByFolio(c, folio));
}

export async function getShiftSummaryAction(shiftId: unknown) {
  if (!isUuid(shiftId)) return fail("invalid");
  return run("getShiftSummaryAction", "shift.manage", (c) => getShiftSummary(c, shiftId));
}

/**
 * Configuración de propinas, empleados activos y quién checó en el turno, leídos de nuevo al
 * revisar el corte para no cerrar con una lista vieja. Si falla la configuración o la lista de
 * empleados, falla toda la acción; si falla solo el reloj checador, `clocked` va en `null` (el
 * corte sigue con todos marcados y la pantalla lo avisa).
 */
export async function getTipContextAction(
  shiftId: unknown,
): Promise<OrderResult<{ config: TipConfig; members: TipMember[]; clocked: ClockedMembers | null }>> {
  if (!isUuid(shiftId)) return fail("invalid");
  return run("getTipContextAction", "shift.manage", async (c) => {
    const [config, members, clocked] = await Promise.all([
      getTipConfig(c),
      listTipMembers(c),
      getClockedMembers(c, shiftId),
    ]);
    if (!config.ok) return config;
    if (!members.ok) return members;
    return ok({ config: config.data, members: members.data, clocked: clocked.ok ? clocked.data : null });
  });
}
