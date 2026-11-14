"use server";

import { revalidatePath } from "next/cache";
import { isCents, isUuid } from "@/lib/catalog/service-core";
import { requireOrderCtx, type OrderPermission } from "@/lib/orders/context";
import { fail, type OrderResult } from "@/lib/orders/errors";
import { hasControlChars } from "@/lib/orders/text";
import {
  addCashMovement,
  addItem,
  cancelOrder,
  closeShift,
  getMenu,
  getOpenShift,
  getOrder,
  listOpenOrders,
  listTables,
  openOrder,
  openShift,
  removeItem,
  sendToKitchen,
  updateItem,
  voidItem,
  type OrderCtx,
} from "@/lib/orders/service";

/**
 * Acciones de servidor de cuentas y turnos. Son puntos de entrada PÚBLICOS: todo argumento es
 * no confiable y se vuelve a validar aquí (la base lo valida de nuevo). Cada una exige el
 * permiso (`requireOrderCtx`) ANTES de tocar nada; el negocio sale de la sesión y la sucursal
 * de la caja vinculada, nunca de los argumentos. Devuelven resultados simples y serializables.
 */

const INT32_MAX = 2_147_483_647;
const MAX_NOTE = 200;
const MAX_REASON = 200;
const MAX_NAME = 120;
// Tope del efectivo contado al cerrar: el mismo que close_shift en la base (0020).
const MAX_COUNTED_CENTS = 100_000_000;
const MAX_SHIFT_NOTE = 500; // el límite de `shifts.note`
const MAX_TIP_MEMBERS = 200; // presentes en el corte para el reparto de propinas
const MAX_MODIFIERS = 50;

async function run<T>(
  label: string,
  permission: OrderPermission,
  orgId: unknown,
  fn: (ctx: OrderCtx) => Promise<OrderResult<T>>,
  revalidate = true,
): Promise<OrderResult<T>> {
  try {
    // `orgId` solo elige entre los negocios propios (lo valida resolveSessionContext).
    if (orgId != null && typeof orgId !== "string") return fail("invalid");
    const ctx = await requireOrderCtx(permission, orgId ?? null);
    if (!ctx.ok) return ctx;
    const result = await fn(ctx.data);
    // Revalidar re-ejecuta la página abierta en el servidor; si una lectura falla un instante, la
    // página sustituye la pantalla por un error y el cliente pierde su estado. Por eso las
    // acciones de una cuenta abierta NO revalidan (`revalidate = false`): la pantalla se recarga
    // sola con `getOrderAction` tras cada acción y con su sondeo, y las páginas de caja son
    // dinámicas (cookies), sin caché de cliente que volver a pedir al regresar.
    if (revalidate && result.ok) revalidatePath("/caja", "layout");
    return result;
  } catch (e) {
    console.error(`${label} falló`, e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}

const obj = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const isVersion = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= INT32_MAX;
const isQty = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 99;
/** Monto de dinero positivo en centavos. */
const isPositiveCents = (v: unknown): v is number => isCents(v) && v > 0;

/** Texto opcional acotado: vacío o solo espacios -> null; lo que no es texto o es muy largo -> undefined. */
function optText(v: unknown, max: number): string | null | undefined {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  if (t.length > max) return undefined;
  return t === "" ? null : t;
}

/** Texto obligatorio (1..max tras recortar) o null si no cumple. */
function reqText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= 1 && t.length <= max ? t : null;
}

/** Arreglo de ids de opciones: ausente = []; no arreglo, demasiado largo o con algo que no es UUID = null. */
function modifierIdsOf(v: unknown): string[] | null {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_MODIFIERS) return null;
  return v.every(isUuid) ? [...v] : null;
}

/** Comprobante de gerente: UUID, o ausente = null; cualquier otra cosa es inválida (undefined). */
function authOf(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  return isUuid(v) ? v : undefined;
}

// ---------------------------------------------------------------------------- turnos

/** Turno abierto de la sucursal (o null) con sus movimientos. Lo leen todos los que atienden cuentas. */
export async function getOpenShiftAction(orgId?: unknown) {
  return run("getOpenShiftAction", "order.manage", orgId, (c) => getOpenShift(c), false);
}

export async function openShiftAction(openingCashCents: unknown, orgId?: unknown) {
  if (!isCents(openingCashCents)) return fail("invalid");
  return run("openShiftAction", "shift.manage", orgId, (c) => openShift(c, openingCashCents));
}

/**
 * Corte del turno. `input`: `{ shiftId, counted: { cashCents, cardCents, transferCents }, note,
 * tipMembers }`; cada importe contado de 0 a 100,000,000 centavos, la nota de hasta 500 y hasta
 * 200 membresías presentes (UUID, sin repetir) para el reparto de propinas. Sin `orgId`.
 */
export async function closeShiftAction(input: unknown) {
  const i = obj(input);
  const counted = obj(i.counted);
  const n = optText(i.note, MAX_SHIFT_NOTE);
  const members = i.tipMembers;
  const isCounted = (v: unknown): v is number => isCents(v) && v <= MAX_COUNTED_CENTS;
  if (
    !isUuid(i.shiftId) ||
    !isCounted(counted.cashCents) ||
    !isCounted(counted.cardCents) ||
    !isCounted(counted.transferCents) ||
    n === undefined ||
    (n !== null && hasControlChars(n)) ||
    !Array.isArray(members) ||
    members.length > MAX_TIP_MEMBERS ||
    !members.every(isUuid) ||
    new Set(members).size !== members.length
  ) {
    return fail("invalid");
  }
  const shiftId = i.shiftId;
  const amounts = { cashCents: counted.cashCents, cardCents: counted.cardCents, transferCents: counted.transferCents };
  const tipMembers = [...(members as string[])];
  return run("closeShiftAction", "shift.manage", null, (c) => closeShift(c, shiftId, amounts, n, tipMembers));
}

export async function addCashMovementAction(
  shiftId: unknown,
  kind: unknown,
  amountCents: unknown,
  reason: unknown,
  orgId?: unknown,
) {
  const r = reqText(reason, MAX_REASON);
  if (!isUuid(shiftId) || (kind !== "in" && kind !== "out") || !isPositiveCents(amountCents) || !r) {
    return fail("invalid");
  }
  return run("addCashMovementAction", "shift.manage", orgId, (c) =>
    addCashMovement(c, shiftId, kind, amountCents, r),
  );
}

// ---------------------------------------------------------------------------- lecturas

export async function listTablesAction(orgId?: unknown) {
  return run("listTablesAction", "order.manage", orgId, (c) => listTables(c), false);
}

export async function listOpenOrdersAction(orgId?: unknown) {
  return run("listOpenOrdersAction", "order.manage", orgId, (c) => listOpenOrders(c), false);
}

export async function getOrderAction(orderId: unknown, orgId?: unknown) {
  if (!isUuid(orderId)) return fail("invalid");
  // Lo leen la cuenta (`order.manage`) y la pantalla de cobro (`payment.take`): un rol con solo
  // el segundo también debe poder refrescar. La base y el RLS siguen decidiendo qué se ve.
  const read = (c: OrderCtx) => getOrder(c, orderId);
  const res = await run("getOrderAction", "order.manage", orgId, read, false);
  if (!res.ok && res.error === "forbidden") return run("getOrderAction", "payment.take", orgId, read, false);
  return res;
}

export async function getMenuAction(orgId?: unknown) {
  return run("getMenuAction", "order.manage", orgId, (c) => getMenu(c), false);
}

// ---------------------------------------------------------------------------- cuentas

export async function openOrderAction(input: unknown, orgId?: unknown) {
  const i = obj(input);
  const name = optText(i.customerName, MAX_NAME);
  if (name === undefined) return fail("invalid");
  if (i.kind === "dine_in") {
    if (!isUuid(i.tableId)) return fail("invalid");
    const tableId = i.tableId;
    return run("openOrderAction", "order.manage", orgId, (c) =>
      openOrder(c, { kind: "dine_in", tableId, customerName: name }),
    );
  }
  if (i.kind === "takeout") {
    if (i.tableId !== undefined && i.tableId !== null) return fail("invalid");
    return run("openOrderAction", "order.manage", orgId, (c) =>
      openOrder(c, { kind: "takeout", tableId: null, customerName: name }),
    );
  }
  return fail("invalid");
}

export async function addItemAction(input: unknown, orgId?: unknown) {
  const i = obj(input);
  const note = optText(i.note, MAX_NOTE);
  const modifierIds = modifierIdsOf(i.modifierIds);
  if (
    !isUuid(i.orderId) ||
    !isVersion(i.expectedVersion) ||
    !isUuid(i.productId) ||
    !isQty(i.qty) ||
    note === undefined ||
    !modifierIds
  ) {
    return fail("invalid");
  }
  const args = {
    orderId: i.orderId,
    expectedVersion: i.expectedVersion,
    productId: i.productId,
    qty: i.qty,
    note,
    modifierIds,
  };
  return run("addItemAction", "order.manage", orgId, (c) => addItem(c, args), false);
}

export async function updateItemAction(input: unknown, orgId?: unknown) {
  const i = obj(input);
  const note = optText(i.note, MAX_NOTE);
  const modifierIds = modifierIdsOf(i.modifierIds);
  if (
    !isUuid(i.orderId) ||
    !isUuid(i.itemId) ||
    !isVersion(i.expectedVersion) ||
    !isQty(i.qty) ||
    note === undefined ||
    !modifierIds
  ) {
    return fail("invalid");
  }
  const args = {
    orderId: i.orderId,
    itemId: i.itemId,
    expectedVersion: i.expectedVersion,
    qty: i.qty,
    note,
    modifierIds,
  };
  return run("updateItemAction", "order.manage", orgId, (c) => updateItem(c, args), false);
}

export async function removeItemAction(input: unknown, orgId?: unknown) {
  const i = obj(input);
  if (!isUuid(i.orderId) || !isUuid(i.itemId) || !isVersion(i.expectedVersion)) {
    return fail("invalid");
  }
  const args = { orderId: i.orderId, itemId: i.itemId, expectedVersion: i.expectedVersion };
  return run("removeItemAction", "order.manage", orgId, (c) => removeItem(c, args), false);
}

export async function sendToKitchenAction(orderId: unknown, expectedVersion: unknown, orgId?: unknown) {
  if (!isUuid(orderId) || !isVersion(expectedVersion)) return fail("invalid");
  return run(
    "sendToKitchenAction",
    "order.manage",
    orgId,
    (c) => sendToKitchen(c, orderId, expectedVersion),
    false,
  );
}

/** `authorizationId`: comprobante de gerente atado a esta línea (`authorizeAction(..., itemId, version)`). */
export async function voidItemAction(input: unknown, orgId?: unknown) {
  const i = obj(input);
  const reason = reqText(i.reason, MAX_REASON);
  const authorizationId = authOf(i.authorizationId);
  if (
    !isUuid(i.orderId) ||
    !isUuid(i.itemId) ||
    !isVersion(i.expectedVersion) ||
    !reason ||
    authorizationId === undefined
  ) {
    return fail("invalid");
  }
  const args = {
    orderId: i.orderId,
    itemId: i.itemId,
    expectedVersion: i.expectedVersion,
    reason,
    authorizationId,
  };
  return run("voidItemAction", "order.manage", orgId, (c) => voidItem(c, args), false);
}

/**
 * `authorizationId`: comprobante de gerente atado a esta cuenta Y a esta versión
 * (`authorizeAction(..., orderId, expectedVersion)`): la base rechaza uno de otra versión.
 */
export async function cancelOrderAction(input: unknown, orgId?: unknown) {
  const i = obj(input);
  const reason = reqText(i.reason, MAX_REASON);
  const authorizationId = authOf(i.authorizationId);
  if (!isUuid(i.orderId) || !isVersion(i.expectedVersion) || !reason || authorizationId === undefined) {
    return fail("invalid");
  }
  const args = {
    orderId: i.orderId,
    expectedVersion: i.expectedVersion,
    reason,
    authorizationId,
  };
  return run("cancelOrderAction", "order.manage", orgId, (c) => cancelOrder(c, args), false);
}
