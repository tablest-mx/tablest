// Lógica pura de la pantalla de la cuenta (sin React ni servidor), extraída para poder probarla.
// Aquí vive lo que más riesgo tiene: qué lectura de la cuenta gana, cuándo un comprobante de
// gerente se puede reutilizar y cómo se reparte el trabajo tras una acción (avisos, recargas).
import { boardErrorKey, fail, type OrderErrorKey, type OrderResult } from "./errors";
import { parsePesosToCents } from "@/lib/catalog/money";
import { discountAmount } from "./payments";
import { hasControlChars } from "./text";
import { percentToBps } from "./tips";
import type { OrderAdjustment, OrderDetail, OrderLine } from "./service";

// ------------------------------------------------------------------ cuenta vigente

/**
 * Cuál de dos lecturas de la cuenta se queda. Nunca retrocede: una lectura que salió antes de
 * una acción (versión menor) no pisa la que ya se aplicó. A igual versión gana la nueva.
 */
export function pickOrder<T extends { version: number }>(current: T, next: T): T {
  return next.version < current.version ? current : next;
}

// ------------------------------------------------------------------ una acción a la vez

export type BusyGuard = { tryAcquire(): boolean; release(): void; readonly busy: boolean };

/** Guardia síncrona de "una acción a la vez": el segundo toque antes de terminar no entra. */
export function createBusyGuard(): BusyGuard {
  let busy = false;
  return {
    tryAcquire() {
      if (busy) return false;
      busy = true;
      return true;
    },
    release() {
      busy = false;
    },
    get busy() {
      return busy;
    },
  };
}

// ------------------------------------------------------------------ avisos y resultado de una acción

export type ActionKind =
  | "add"
  | "update"
  | "remove"
  | "send"
  | "void"
  | "cancel"
  | "discount"
  | "undiscount"
  | "unpromo"
  /** Canjear un premio (pieza gratis) en una línea. */
  | "reward"
  /** Quitar un canje de recompensa de la cuenta. */
  | "unreward"
  | "customer"
  /** Ligar o quitar el cliente frecuente (panel de cliente). */
  | "customerLink";

export type Notice =
  | { kind: "error"; key: OrderErrorKey }
  | { kind: "stale" }
  /** Lo que se estaba autorizando ya no existe en la cuenta: el aviso dice qué era. */
  | { kind: "authGone"; subject: AuthIntent["kind"] }
  | { kind: "sent"; round: number }
  /** Otra acción seguía en curso: el toque se descartó (se avisa, no se pierde en silencio). */
  | { kind: "busy" }
  /** El producto que se configuraba ya no está en el menú. */
  | { kind: "gone" }
  /** Rechazo al canjear o quitar un canje, con su texto propio (ver `rewardNotice`). */
  | { kind: "rewardError"; key: RewardErrorKey };

/** Rechazos del canje con texto propio; los demás usan los avisos de siempre. */
export type RewardErrorKey = "conflict" | "forbidden" | "no_open_shift" | "invalid" | "not_found" | "removeConflict";

const REDEEM_ERROR_KEYS: readonly OrderErrorKey[] = ["conflict", "forbidden", "no_open_shift", "invalid", "not_found"];

/**
 * Aviso tras un rechazo al canjear (`redeem`) o al quitar un canje (`remove`): `stale` como
 * siempre (la cuenta se relee); los rechazos propios del canje con su texto; el resto, el genérico.
 */
export function rewardNotice(action: "redeem" | "remove", error: OrderErrorKey): Notice {
  if (error === "stale") return { kind: "stale" };
  if (action === "remove" && error === "conflict") return { kind: "rewardError", key: "removeConflict" };
  if (action === "redeem" && REDEEM_ERROR_KEYS.includes(error)) {
    return { kind: "rewardError", key: error as RewardErrorKey };
  }
  return { kind: "error", key: boardErrorKey(error) };
}

/** Errores tras los que el menú pudo haber cambiado: se vuelve a pedir. */
const MENU_RELOAD_ERRORS: readonly OrderErrorKey[] = ["stale", "invalid", "not_found", "conflict"];

export function shouldReloadMenu(error: OrderErrorKey): boolean {
  return MENU_RELOAD_ERRORS.includes(error);
}

/**
 * Qué hacer tras una acción de escritura. La cuenta SIEMPRE se vuelve a leer (también tras
 * `stale`, para que el siguiente intento use la versión nueva); el menú solo si el error sugiere
 * que cambió. Un éxito no deja aviso (lo pone quien lo sabe, p. ej. "enviado a cocina").
 */
export function outcomeOf(res: OrderResult<unknown>): { notice: Notice | null; reloadMenu: boolean } {
  if (res.ok) return { notice: null, reloadMenu: false };
  return {
    notice: res.error === "stale" ? { kind: "stale" } : { kind: "error", key: boardErrorKey(res.error) },
    reloadMenu: shouldReloadMenu(res.error),
  };
}

/** Una acción que lanzó (red, servidor): para la pantalla es un fallo, no un éxito dudoso. */
export const thrownResult = (): OrderResult<never> => fail("failed");

// ------------------------------------------------------------------ comprobante de gerente

/**
 * Lo que el gerente VIO al autorizar. El comprobante solo vale para esto: el mismo sujeto
 * (línea o cuenta), la misma versión de la cuenta, el mismo motivo, el mismo importe y el mismo
 * contenido.
 *
 * `subject`, `version`, `reason` y `amountCents` viajan al servidor al pedir el comprobante y
 * quedan guardados en la base (`pin_authorizations.subject_id`, `subject_version`,
 * `subject_reason` y `subject_amount_cents`; migraciones 0019, 0022 y 0024), que los comprueba
 * al canjearlo: esa atadura no depende del navegador. El contenido (`seen`) solo se compara
 * aquí; queda cubierto por la versión (cualquier cambio de la cuenta la sube).
 *
 * `amountCents` es el importe que se le mostró al gerente (descuento, promoción quitada,
 * reembolso); null en las operaciones que no llevan importe (anular una línea, cancelar).
 */
export type ReceiptScope = {
  subject: string;
  version: number;
  reason: string;
  seen: string;
  amountCents: number | null;
};
export type Receipt = ReceiptScope & { id: string };

const sortedIds = (line: OrderLine) => line.modifiers.map((m) => m.modifier_id).sort();

/** Huella de una línea tal como la vio el gerente. */
export function lineSeen(line: OrderLine): string {
  return JSON.stringify([line.id, line.status, line.sent_at !== null, line.qty, line.line_total_cents, sortedIds(line)]);
}

/** Líneas activas ya enviadas a cocina: lo que cancelar la cuenta anula. */
export function sentLines(order: Pick<OrderDetail, "lines">): OrderLine[] {
  return order.lines.filter((l) => l.status === "active" && l.sent_at !== null);
}

/** Huella de lo que cancelar la cuenta anula: la cuenta, su total y cada línea enviada. */
export function orderSeen(order: OrderDetail): string {
  return JSON.stringify([
    order.id,
    order.total_cents,
    sentLines(order)
      .map((l) => [l.id, l.qty, l.line_total_cents, sortedIds(l)] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
  ]);
}

/** Alcance de anular una línea enviada con la cuenta tal como está; null si la línea ya no existe. */
export function lineScope(order: OrderDetail, lineId: string, reason: string): ReceiptScope | null {
  const line = order.lines.find((l) => l.id === lineId);
  if (!line || line.status !== "active" || line.sent_at === null) return null;
  return { subject: line.id, version: order.version, reason, seen: lineSeen(line), amountCents: null };
}

/** Alcance de cancelar la cuenta; null si ya no está abierta. */
export function orderScope(order: OrderDetail, reason: string): ReceiptScope | null {
  if (order.status !== "open") return null;
  return { subject: order.id, version: order.version, reason, seen: orderSeen(order), amountCents: null };
}

/**
 * El comprobante se puede usar solo si TODO coincide con lo que se va a hacer ahora. Cualquier
 * cambio (versión, contenido, motivo, importe, otro sujeto) lo vuelve inútil: hay que pedir al gerente
 * otra vez, con lo que se muestra ahora.
 */
export function receiptUsable(receipt: Receipt | null, want: ReceiptScope | null): receipt is Receipt {
  return (
    receipt !== null &&
    want !== null &&
    receipt.subject === want.subject &&
    receipt.version === want.version &&
    receipt.reason === want.reason &&
    receipt.amountCents === want.amountCents &&
    receipt.seen === want.seen
  );
}

/** El comprobante retenido, o null si ya no corresponde a lo que se va a hacer (se descarta). */
export function reconcileReceipt(receipt: Receipt | null, want: ReceiptScope | null): Receipt | null {
  return receiptUsable(receipt, want) ? receipt : null;
}

/**
 * Qué queda del comprobante tras intentar la acción. `res === null`: la guardia `busy` descartó
 * el intento, el comprobante no se usó y se conserva (sigue atado a su alcance). Cualquier
 * resultado real lo suelta: si salió bien se gastó; si falló (también `stale`) no se sabe si la
 * base lo consumió, y reutilizarlo con otro estado es justo lo que no debe pasar.
 */
export function settleReceipt(receipt: Receipt | null, res: OrderResult<unknown> | null): Receipt | null {
  return res === null ? receipt : null;
}

// ------------------------------------------------------------------ autorización pendiente

/** Lo que el cajero quiso hacer y falta autorizar; lo que se muestra al gerente sale de la cuenta vigente. */
export type AuthIntent =
  | { kind: "item"; lineId: string; reason: string; openedVersion: number }
  | { kind: "order"; reason: string; openedVersion: number }
  | {
      kind: "discount";
      discountKind: "percent" | "amount";
      /** Puntos base (porcentaje) o centavos (monto). */
      value: number;
      reason: string;
      openedVersion: number;
    }
  | { kind: "promotion"; promotionId: string; reason: string; openedVersion: number }
  /** Canje de una pieza gratis sin `reward.redeem`: `amountCents` es el importe que vio el cajero. */
  | { kind: "reward"; itemId: string; amountCents: number; reason: string; openedVersion: number };

export type AuthSnapshot =
  | { kind: "item"; line: OrderLine; scope: ReceiptScope }
  | { kind: "order"; lines: OrderLine[]; totalCents: number; scope: ReceiptScope }
  | {
      kind: "discount";
      discountKind: "percent" | "amount";
      value: number;
      baseCents: number;
      amountCents: number;
      scope: ReceiptScope;
    }
  | { kind: "promotion"; promotion: OrderAdjustment; scope: ReceiptScope }
  | { kind: "reward"; line: OrderLine; amountCents: number; scope: ReceiptScope };

/**
 * Lo que ve el gerente ahora: la línea, o las líneas enviadas que se anularán y el total, con el
 * alcance al que quedaría atado su comprobante. null si ya no hay nada que autorizar.
 */
export function authSnapshot(intent: AuthIntent | null, order: OrderDetail): AuthSnapshot | null {
  if (!intent) return null;
  if (intent.kind === "item") {
    const scope = lineScope(order, intent.lineId, intent.reason);
    const line = order.lines.find((l) => l.id === intent.lineId);
    return scope && line ? { kind: "item", line, scope } : null;
  }
  if (intent.kind === "discount") {
    const scope = discountScope(order, intent.discountKind, intent.value, intent.reason);
    return scope && scope.amountCents !== null
      ? {
          kind: "discount",
          discountKind: intent.discountKind,
          value: intent.value,
          baseCents: discountBase(order),
          amountCents: scope.amountCents,
          scope,
        }
      : null;
  }
  if (intent.kind === "promotion") {
    const scope = promotionScope(order, intent.promotionId, intent.reason);
    const promotion = visiblePromotions(order).find((a) => a.promotion_id === intent.promotionId);
    return scope && promotion ? { kind: "promotion", promotion, scope } : null;
  }
  if (intent.kind === "reward") {
    const scope = rewardScope(order, intent.itemId, intent.reason, intent.amountCents);
    const line = order.lines.find((l) => l.id === intent.itemId);
    return scope && line ? { kind: "reward", line, amountCents: intent.amountCents, scope } : null;
  }
  const scope = orderScope(order, intent.reason);
  return scope ? { kind: "order", lines: sentLines(order), totalCents: order.total_cents, scope } : null;
}

/** Alcance vigente ahora de lo que el gerente vio (`shown`); null si ya no existe o no es aplicable. */
export function snapshotScope(shown: AuthSnapshot, order: OrderDetail): ReceiptScope | null {
  switch (shown.kind) {
    case "item":
      return lineScope(order, shown.line.id, shown.scope.reason);
    case "order":
      return orderScope(order, shown.scope.reason);
    case "discount":
      return discountScope(order, shown.discountKind, shown.value, shown.scope.reason);
    case "promotion":
      return promotionScope(order, shown.promotion.promotion_id ?? "", shown.scope.reason);
    case "reward":
      return rewardScope(order, shown.line.id, shown.scope.reason, shown.amountCents);
  }
}

/**
 * Qué hacer al pedir una acción que puede necesitar al gerente, con el comprobante retenido y el
 * alcance vigente: `use` (el comprobante coincide en todo), `ask` (hay que pedir al gerente: el
 * retenido se descarta) o `unavailable` (ya no hay nada que autorizar; también se suelta).
 * `retained` es lo que debe quedar guardado.
 */
export type ReceiptUsePlan =
  | { action: "use"; retained: Receipt }
  | { action: "ask"; retained: null }
  | { action: "unavailable"; retained: null };

export function planReceiptUse(retained: Receipt | null, scope: ReceiptScope | null): ReceiptUsePlan {
  if (scope === null) return { action: "unavailable", retained: null };
  return receiptUsable(retained, scope) ? { action: "use", retained } : { action: "ask", retained: null };
}

/**
 * El gerente tecleó su PIN viendo `shown`: `run` si eso sigue siendo exactamente lo vigente (con
 * el comprobante atado a lo que vio); `reask` si cambió pero sigue habiendo algo que autorizar
 * (el diálogo se rehace con lo vigente; el comprobante no se usa); `gone` si ya no existe (se
 * cierra el diálogo con aviso).
 */
export type AuthorizedPlan = { action: "run"; receipt: Receipt } | { action: "reask" } | { action: "gone" };

export function planAuthorized(shown: AuthSnapshot, authorizationId: string, order: OrderDetail): AuthorizedPlan {
  const receipt: Receipt = { ...shown.scope, id: authorizationId };
  const live = snapshotScope(shown, order);
  if (live === null) return { action: "gone" };
  return receiptUsable(receipt, live) ? { action: "run", receipt } : { action: "reask" };
}

/**
 * Hay una autorización pendiente cuyo sujeto ya no existe en la cuenta vigente (promoción que el
 * recálculo quitó, descuento por monto mayor que la nueva base, línea anulada, cuenta cerrada):
 * la pantalla limpia la intención y avisa, para que el diálogo no desaparezca en silencio ni
 * reaparezca solo después.
 */
/** Qué se estaba autorizando (para el aviso propio cuando desaparece); null sin autorización pendiente. */
export function authGoneSubject(intent: AuthIntent | null): AuthIntent["kind"] | null {
  return intent ? intent.kind : null;
}

/** Motivo de un descuento o de una promoción quitada: obligatorio y sin caracteres de control. */
export function reasonError(reason: string): "empty" | "control" | null {
  const r = reason.trim();
  if (r === "") return "empty";
  return hasControlChars(r) ? "control" : null;
}

export function authGone(intent: AuthIntent | null, order: OrderDetail): boolean {
  return intent !== null && authSnapshot(intent, order) === null;
}

/** Texto del cajero a valor del descuento: puntos base (porcentaje) o centavos (monto); null si no sirve. */
export function parseDiscountInput(kind: "percent" | "amount", text: string): number | null {
  const v = kind === "percent" ? percentToBps(text) : parsePesosToCents(text);
  return v !== null && v >= 1 ? v : null;
}

/** El diálogo muestra algo distinto de lo que el cajero pidió al abrirlo (la cuenta cambió). */
export function authChangedSince(intent: AuthIntent, snapshot: AuthSnapshot): boolean {
  return snapshot.scope.version !== intent.openedVersion;
}

// ------------------------------------------------------------------ promociones, descuento y cobro

/**
 * Base sobre la que se calcula el descuento manual: bruto menos las promociones aplicadas y las
 * recompensas canjeadas (el canje se calcula antes que las promociones y antes que el manual).
 */
export function discountBase(order: Pick<OrderDetail, "gross_cents" | "adjustments">): number {
  return (
    order.gross_cents -
    order.adjustments
      .filter((a) => a.kind === "promotion" || a.kind === "reward")
      .reduce((sum, a) => sum + a.amount_cents, 0)
  );
}

/** Canjes de la cuenta en el orden de `getOrder`, también los que quedaron en $0.00. */
export function visibleRewards(order: Pick<OrderDetail, "adjustments">): OrderAdjustment[] {
  return order.adjustments.filter((a) => a.kind === "reward");
}

/**
 * Promociones que se muestran: las aplicadas (también las de $0.00; las `promotion_removed` no se
 * muestran), en orden estable por `promotion_id`. La clave de cada renglón es `promotion_id`
 * porque los `id` de las filas cambian en cada recálculo.
 */
export function visiblePromotions(order: Pick<OrderDetail, "adjustments">): OrderAdjustment[] {
  return order.adjustments
    .filter((a) => a.kind === "promotion" && a.promotion_id !== null)
    .sort((a, b) => (a.promotion_id! < b.promotion_id! ? -1 : a.promotion_id! > b.promotion_id! ? 1 : 0));
}

/** El descuento manual de la cuenta, si lo hay. */
export function manualDiscount(order: Pick<OrderDetail, "adjustments">): OrderAdjustment | null {
  return order.adjustments.find((a) => a.kind === "discount") ?? null;
}

/**
 * Alcance de aplicar un descuento manual con la cuenta tal como está: el importe es el efectivo
 * (`discountAmount` sobre `discountBase`), el que ve el gerente y la base compara. Null si la
 * cuenta no está abierta, el motivo está vacío o el valor es inválido.
 */
export function discountScope(
  order: OrderDetail,
  kind: "percent" | "amount",
  value: number,
  reason: string,
): ReceiptScope | null {
  const r = reason.trim();
  if (order.status !== "open" || r === "") return null;
  const amount = discountAmount(discountBase(order), kind, value);
  if (amount === null) return null;
  return {
    subject: order.id,
    version: order.version,
    reason: r,
    seen: JSON.stringify([order.id, order.gross_cents, discountBase(order)]),
    amountCents: amount,
  };
}

/** Alcance de quitar una promoción aplicada; null si ya no está aplicada o la cuenta no está abierta. */
export function promotionScope(order: OrderDetail, promotionId: string, reason: string): ReceiptScope | null {
  const r = reason.trim();
  if (order.status !== "open" || r === "") return null;
  const promo = visiblePromotions(order).find((a) => a.promotion_id === promotionId);
  if (!promo) return null;
  return {
    subject: order.id,
    version: order.version,
    reason: r,
    seen: JSON.stringify([order.id, promo.promotion_id, promo.name, promo.amount_cents]),
    amountCents: promo.amount_cents,
  };
}

/**
 * Alcance de canjear una pieza gratis de la línea `itemId` con PIN de gerente: la cuenta, su
 * versión, el motivo y el importe que ve el gerente (la base compara los cuatro); el contenido
 * (`seen`) cubre la línea tal como se vio. Null si la cuenta no está abierta, el motivo está vacío
 * o la línea no está activa.
 */
export function rewardScope(
  order: OrderDetail,
  itemId: string,
  reason: string,
  amountCents: number,
): ReceiptScope | null {
  const r = reason.trim();
  if (order.status !== "open" || r === "") return null;
  const line = order.lines.find((l) => l.id === itemId);
  if (!line || line.status !== "active") return null;
  return {
    subject: order.id,
    version: order.version,
    reason: r,
    seen: JSON.stringify([order.id, itemId, line.qty, line.line_total_cents, amountCents]),
    amountCents,
  };
}

/** Se puede cobrar: cuenta abierta con alguna línea activa y permiso `payment.take`. */
export function canPay(order: Pick<OrderDetail, "status" | "lines">, permissions: string[]): boolean {
  return (
    order.status === "open" &&
    permissions.includes("payment.take") &&
    order.lines.some((l) => l.status === "active")
  );
}

/**
 * Botón Cobrar: `pay` si se puede cobrar con el turno de la cuenta abierto; `no_shift` si se
 * podría pero el turno no está abierto (se muestra deshabilitado con el motivo); null si no se
 * muestra. La base lo vuelve a exigir (`no_open_shift`).
 */
export function payState(
  order: Pick<OrderDetail, "status" | "lines">,
  permissions: string[],
  shiftOpen: boolean,
): "pay" | "no_shift" | null {
  if (!canPay(order, permissions)) return null;
  return shiftOpen ? "pay" : "no_shift";
}
