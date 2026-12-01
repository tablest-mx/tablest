import { describe, expect, it } from "vitest";
import {
  authChangedSince,
  authGone,
  payState,
  planAuthorized,
  planReceiptUse,
  authSnapshot,
  canPay,
  createBusyGuard,
  discountBase,
  discountScope,
  parseDiscountInput,
  snapshotScope,
  manualDiscount,
  promotionScope,
  visiblePromotions,
  visibleRewards,
  lineScope,
  orderScope,
  outcomeOf,
  pickOrder,
  receiptUsable,
  reconcileReceipt,
  rewardNotice,
  rewardScope,
  sentLines,
  settleReceipt,
  shouldReloadMenu,
  thrownResult,
  type AuthIntent,
  type Receipt,
} from "@/lib/orders/account-state";
import { fail, ORDER_ERROR_KEYS, ok } from "@/lib/orders/errors";
import type { OrderAdjustment, OrderDetail, OrderLine } from "@/lib/orders/service";

const line = (p: Partial<OrderLine> & { id: string }): OrderLine => ({
  product_id: "p1",
  name_snapshot: "Quesadilla",
  base_price_cents: 0,
  tax_rate_bps: 1600,
  tax_kind: "rate",
  qty: 1,
  note: null,
  status: "active",
  round: 1,
  sent_at: "2026-11-12T10:00:00Z",
  line_total_cents: 5800,
  discount_cents: 0,
  tax_cents: 800,
  void_reason: null,
  voided_at: null,
  created_at: "2026-11-12T09:59:00Z",
  modifiers: [],
  ...p,
});

const order = (p: Partial<OrderDetail> = {}): OrderDetail => ({
  id: "o1",
  shift_id: "s1",
  kind: "dine_in",
  table_id: "t1",
  takeout_number: null,
  customer_name: null,
  customer_id: null,
  status: "open",
  version: 5,
  gross_cents: 11600,
  discount_cents: 0,
  subtotal_cents: 0,
  tax_cents: 0,
  total_cents: 11600,
  opened_by: "m1",
  opened_at: "2026-11-12T09:00:00Z",
  cancel_reason: null,
  lines: [line({ id: "l1" }), line({ id: "l2" })],
  adjustments: [],
  ...p,
});

describe("pickOrder: qué cuenta gana por versión", () => {
  it("una lectura vieja no pisa la versión ya aplicada", () => {
    const current = order({ version: 7 });
    const old = order({ version: 6 });
    expect(pickOrder(current, old)).toBe(current);
  });
  it("una versión mayor gana", () => {
    const current = order({ version: 7 });
    const next = order({ version: 8 });
    expect(pickOrder(current, next)).toBe(next);
  });
  it("a igual versión gana la lectura nueva", () => {
    const current = order({ version: 7 });
    const next = order({ version: 7 });
    expect(pickOrder(current, next)).toBe(next);
  });
});

describe("createBusyGuard: una acción a la vez", () => {
  it("el segundo toque no entra hasta soltar", () => {
    const g = createBusyGuard();
    expect(g.busy).toBe(false);
    expect(g.tryAcquire()).toBe(true);
    expect(g.busy).toBe(true);
    expect(g.tryAcquire()).toBe(false);
    g.release();
    expect(g.busy).toBe(false);
    expect(g.tryAcquire()).toBe(true);
  });
});

describe("outcomeOf y shouldReloadMenu: manejo de stale y errores", () => {
  it("éxito: sin aviso y sin recargar el menú", () => {
    expect(outcomeOf(ok({ version: 2 }))).toEqual({ notice: null, reloadMenu: false });
  });
  it("stale: aviso de cuenta cambiada y el menú también se vuelve a pedir", () => {
    expect(outcomeOf(fail("stale"))).toEqual({ notice: { kind: "stale" }, reloadMenu: true });
  });
  it("invalid, not_found y conflict recargan el menú; los demás no", () => {
    for (const key of ORDER_ERROR_KEYS) {
      const expected = ["stale", "invalid", "not_found", "conflict"].includes(key);
      expect(shouldReloadMenu(key)).toBe(expected);
    }
  });
  it("cada error trae su aviso (no_device incluido; unauthenticated se muestra como no_device)", () => {
    expect(outcomeOf(fail("invalid")).notice).toEqual({ kind: "error", key: "invalid" });
    expect(outcomeOf(fail("no_open_shift")).notice).toEqual({ kind: "error", key: "no_open_shift" });
    expect(outcomeOf(fail("unauthenticated")).notice).toEqual({ kind: "error", key: "no_device" });
    expect(outcomeOf(fail("failed")).notice).toEqual({ kind: "error", key: "failed" });
  });
  it("una acción que lanza cuenta como fallo", () => {
    expect(thrownResult()).toEqual(fail("failed"));
  });
});

describe("alcance del comprobante: lo que el gerente vio", () => {
  it("línea: solo una línea activa y enviada; la huella cambia si la línea cambia", () => {
    const o = order();
    const a = lineScope(o, "l1", "Se cayó");
    expect(a).toMatchObject({ subject: "l1", version: 5, reason: "Se cayó" });
    expect(lineScope(o, "nope", "x")).toBeNull();
    expect(lineScope(order({ lines: [line({ id: "l1", sent_at: null })] }), "l1", "x")).toBeNull();
    expect(lineScope(order({ lines: [line({ id: "l1", status: "void" })] }), "l1", "x")).toBeNull();
    const changed = lineScope(order({ lines: [line({ id: "l1", qty: 2 })] }), "l1", "Se cayó");
    expect(changed?.seen).not.toBe(a?.seen);
  });

  it("cuenta: solo abierta; la huella cambia si cambian las líneas enviadas o el total", () => {
    const o = order();
    const a = orderScope(o, "Error");
    expect(a).toMatchObject({ subject: "o1", version: 5, reason: "Error" });
    expect(orderScope(order({ status: "cancelled" }), "x")).toBeNull();
    expect(orderScope(order({ status: "closed" }), "x")).toBeNull();
    const more = orderScope(order({ lines: [...o.lines, line({ id: "l3" })] }), "Error");
    expect(more?.seen).not.toBe(a?.seen);
    const total = orderScope(order({ total_cents: 999 }), "Error");
    expect(total?.seen).not.toBe(a?.seen);
  });

  it("la huella de la cuenta no depende del orden de las líneas y no cuenta las por enviar", () => {
    const l1 = line({ id: "l1" });
    const l2 = line({ id: "l2" });
    const a = orderScope(order({ lines: [l1, l2] }), "r");
    const b = orderScope(order({ lines: [l2, l1, line({ id: "x", sent_at: null })] }), "r");
    expect(b?.seen).toBe(a?.seen);
    expect(sentLines(order({ lines: [l1, line({ id: "v", status: "void" }), line({ id: "p", sent_at: null })] })).map((l) => l.id)).toEqual(["l1"]);
  });
});

describe("receiptUsable / reconcileReceipt: el comprobante nunca se reutiliza con otro estado", () => {
  const base = lineScope(order(), "l1", "Se cayó")!;
  const receipt: Receipt = { ...base, id: "auth-1" };

  it("idéntico: sirve", () => {
    expect(receiptUsable(receipt, base)).toBe(true);
    expect(reconcileReceipt(receipt, base)).toBe(receipt);
  });

  it("otra versión (la cuenta cambió, p. ej. tras stale): se descarta", () => {
    const want = lineScope(order({ version: 6 }), "l1", "Se cayó")!;
    expect(receiptUsable(receipt, want)).toBe(false);
    expect(reconcileReceipt(receipt, want)).toBeNull();
  });

  it("otro motivo: se descarta", () => {
    const want = lineScope(order(), "l1", "Otro motivo")!;
    expect(reconcileReceipt(receipt, want)).toBeNull();
  });

  it("otra línea: se descarta", () => {
    const want = lineScope(order(), "l2", "Se cayó")!;
    expect(reconcileReceipt(receipt, want)).toBeNull();
  });

  it("misma versión pero la línea cambió de contenido: se descarta", () => {
    const want = lineScope(order({ lines: [line({ id: "l1", qty: 3 }), line({ id: "l2" })] }), "l1", "Se cayó")!;
    expect(reconcileReceipt(receipt, want)).toBeNull();
  });

  it("cancelar cuenta: si llegaron más líneas enviadas, el comprobante de las anteriores no sirve", () => {
    const seen = orderScope(order(), "Error")!;
    const r: Receipt = { ...seen, id: "auth-2" };
    expect(receiptUsable(r, seen)).toBe(true);
    const grown = orderScope(order({ version: 6, lines: [...order().lines, line({ id: "l3" }), line({ id: "l4" })] }), "Error")!;
    expect(receiptUsable(r, grown)).toBe(false);
  });

  it("lineScope y orderScope no llevan importe (anular y cancelar no lo usan)", () => {
    expect(base.amountCents).toBeNull();
    expect(orderScope(order(), "Error")!.amountCents).toBeNull();
  });

  it("otro importe (el que el gerente vio ya no es el que se va a aplicar): se descarta", () => {
    const seen = { ...base, amountCents: 2350 };
    const r: Receipt = { ...seen, id: "auth-3" };
    expect(receiptUsable(r, seen)).toBe(true);
    expect(receiptUsable(r, { ...seen, amountCents: 2351 })).toBe(false);
    expect(receiptUsable(r, { ...seen, amountCents: 0 })).toBe(false);
    // Con importe y sin importe no son lo mismo, en ningún sentido.
    expect(receiptUsable(r, { ...seen, amountCents: null })).toBe(false);
    expect(receiptUsable(receipt, { ...base, amountCents: 0 })).toBe(false);
    expect(reconcileReceipt(r, { ...seen, amountCents: 2351 })).toBeNull();
    expect(reconcileReceipt(r, seen)).toBe(r);
  });

  it("sin comprobante o sin nada que hacer: no hay uso posible", () => {
    expect(receiptUsable(null, base)).toBe(false);
    expect(receiptUsable(receipt, null)).toBe(false);
    expect(reconcileReceipt(null, base)).toBeNull();
    expect(reconcileReceipt(receipt, null)).toBeNull();
  });
});

describe("settleReceipt: qué queda del comprobante tras intentar la acción", () => {
  const scope = lineScope(order(), "l1", "r")!;
  const receipt: Receipt = { ...scope, id: "auth-1" };

  it("éxito: se gastó", () => {
    expect(settleReceipt(receipt, ok({}))).toBeNull();
  });
  it("stale y cualquier otro error: se suelta (no se reutiliza con otro estado)", () => {
    expect(settleReceipt(receipt, fail("stale"))).toBeNull();
    expect(settleReceipt(receipt, fail("forbidden"))).toBeNull();
    expect(settleReceipt(receipt, fail("failed"))).toBeNull();
    expect(settleReceipt(receipt, fail("conflict"))).toBeNull();
  });
  it("la guardia busy descartó el intento (null): el comprobante no se usó y se conserva", () => {
    expect(settleReceipt(receipt, null)).toBe(receipt);
  });
  it("conservado por busy, solo vuelve a servir si todo sigue idéntico", () => {
    const kept = settleReceipt(receipt, null);
    expect(reconcileReceipt(kept, lineScope(order(), "l1", "r"))).toBe(receipt);
    expect(reconcileReceipt(kept, lineScope(order({ version: 6 }), "l1", "r"))).toBeNull();
  });
});

describe("authSnapshot: lo que ve el gerente sale de la cuenta vigente", () => {
  const intentItem: AuthIntent = { kind: "item", lineId: "l1", reason: "Se cayó", openedVersion: 5 };
  const intentOrder: AuthIntent = { kind: "order", reason: "Error", openedVersion: 5 };

  it("sin intención o sin nada que autorizar: null", () => {
    expect(authSnapshot(null, order())).toBeNull();
    expect(authSnapshot(intentItem, order({ lines: [line({ id: "l1", status: "void" })] }))).toBeNull();
    expect(authSnapshot(intentOrder, order({ status: "cancelled" }))).toBeNull();
  });

  it("línea: trae la línea y el alcance con la versión vigente", () => {
    const s = authSnapshot(intentItem, order());
    expect(s?.kind).toBe("item");
    expect(s?.scope).toMatchObject({ subject: "l1", version: 5, reason: "Se cayó" });
    expect(s && authChangedSince(intentItem, s)).toBe(false);
  });

  it("cuenta: lista las líneas enviadas que se anularán y el total", () => {
    const o = order({ lines: [line({ id: "l1" }), line({ id: "l2" }), line({ id: "p", sent_at: null })] });
    const s = authSnapshot(intentOrder, o);
    expect(s?.kind === "order" && s.lines.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect(s?.kind === "order" && s.totalCents).toBe(11600);
  });

  it("si la lista cambia (versión nueva) el alcance cambia y se avisa que cambió", () => {
    const before = authSnapshot(intentOrder, order())!;
    const grownOrder = order({ version: 6, lines: [...order().lines, line({ id: "l3" })] });
    const after = authSnapshot(intentOrder, grownOrder)!;
    expect(after.scope.version).toBe(6);
    expect(after.scope.seen).not.toBe(before.scope.seen);
    expect(authChangedSince(intentOrder, after)).toBe(true);
    // El comprobante de lo que se vio antes no sirve para lo de ahora.
    expect(receiptUsable({ ...before.scope, id: "x" }, after.scope)).toBe(false);
  });
});

const adj = (p: Partial<OrderAdjustment> & { id: string }): OrderAdjustment => ({
  kind: "promotion",
  promotion_id: "pr1",
  name: "3x2 en pambazos",
  amount_cents: 5000,
  percent_bps: null,
  value_cents: null,
  reason: null,
  item_id: null,
  stamps_cost: null,
  ...p,
});

describe("discountBase: bruto menos promociones", () => {
  it("resta solo las promociones, no el descuento manual ni las promociones quitadas", () => {
    const o = order({
      gross_cents: 23500,
      adjustments: [
        adj({ id: "a1", amount_cents: 5000 }),
        adj({ id: "a2", promotion_id: "pr2", amount_cents: 1000 }),
        adj({ id: "a3", kind: "discount", promotion_id: null, name: null, amount_cents: 700 }),
        adj({ id: "a4", kind: "promotion_removed", promotion_id: "pr3", amount_cents: 0 }),
      ],
    });
    expect(discountBase(o)).toBe(17500);
    expect(discountBase(order({ gross_cents: 9000 }))).toBe(9000);
  });
});

describe("canje: discountBase y visibleRewards", () => {
  const rw = (id: string, amount: number) =>
    adj({ id, kind: "reward", promotion_id: null, name: "Pambazo", amount_cents: amount, item_id: "l1", stamps_cost: 10 });
  it("discountBase resta promociones y recompensas", () => {
    const o = order({ gross_cents: 30000, adjustments: [adj({ id: "a1", amount_cents: 7000 }), rw("r1", 7000)] });
    expect(discountBase(o)).toBe(16000);
  });
  it("discountScope usa esa base", () => {
    const o = order({ gross_cents: 30000, adjustments: [rw("r1", 10000)] });
    expect(discountScope(o, "percent", 1000, "x")?.amountCents).toBe(2000);
  });
  it("visibleRewards conserva el orden, incluye importe 0 y excluye otros tipos", () => {
    const o = order({ adjustments: [rw("r2", 0), adj({ id: "a1" }), rw("r1", 7000)] });
    expect(visibleRewards(o).map((a) => a.id)).toEqual(["r2", "r1"]);
  });
});

describe("discountScope: lo que ve el gerente al autorizar un descuento", () => {
  const o = order({ gross_cents: 23500 });
  it("porcentaje: importe efectivo sobre la base, ligado a cuenta y versión", () => {
    expect(discountScope(o, "percent", 1000, "Cliente frecuente")).toMatchObject({
      subject: "o1",
      version: 5,
      reason: "Cliente frecuente",
      amountCents: 2350,
    });
  });
  it("la base ya descuenta las promociones", () => {
    const withPromo = order({ gross_cents: 23500, adjustments: [adj({ id: "a1", amount_cents: 3500 })] });
    expect(discountScope(withPromo, "percent", 1000, "x")?.amountCents).toBe(2000);
  });
  it("monto fijo: es el propio monto; mayor que la base es null", () => {
    expect(discountScope(o, "amount", 5000, "x")?.amountCents).toBe(5000);
    expect(discountScope(o, "amount", 23501, "x")).toBeNull();
  });
  it("null con motivo vacío, valor inválido o cuenta que no está abierta", () => {
    expect(discountScope(o, "percent", 1000, "   ")).toBeNull();
    expect(discountScope(o, "percent", 0, "x")).toBeNull();
    expect(discountScope(o, "percent", 10001, "x")).toBeNull();
    expect(discountScope(order({ status: "closed", gross_cents: 23500 }), "percent", 1000, "x")).toBeNull();
  });
  it("el comprobante deja de servir si cambia la versión, el motivo o el importe", () => {
    const want = discountScope(o, "percent", 1000, "Cliente")!;
    const receipt: Receipt = { ...want, id: "auth1" };
    expect(receiptUsable(receipt, discountScope(o, "percent", 1000, "Cliente"))).toBe(true);
    expect(receiptUsable(receipt, discountScope(order({ gross_cents: 23500, version: 6 }), "percent", 1000, "Cliente"))).toBe(false);
    expect(receiptUsable(receipt, discountScope(o, "percent", 1000, "Otro motivo"))).toBe(false);
    expect(receiptUsable(receipt, discountScope(o, "percent", 1500, "Cliente"))).toBe(false);
    expect(receiptUsable(receipt, discountScope(o, "amount", 2350, "Cliente"))).toBe(true);
    expect(reconcileReceipt(receipt, discountScope(o, "percent", 1500, "Cliente"))).toBeNull();
  });
});

describe("promotionScope y visiblePromotions", () => {
  const o = order({
    adjustments: [
      adj({ id: "a1", promotion_id: "pr1", amount_cents: 5000 }),
      adj({ id: "a2", promotion_id: "pr2", name: "Combo", amount_cents: 0 }),
      adj({ id: "a3", kind: "promotion_removed", promotion_id: "pr3", amount_cents: 0 }),
      adj({ id: "a4", kind: "discount", promotion_id: null, name: null, amount_cents: 300 }),
    ],
  });
  it("toma el importe de esa promoción y ata cuenta, versión y motivo", () => {
    expect(promotionScope(o, "pr1", "Se acabó")).toMatchObject({
      subject: "o1",
      version: 5,
      reason: "Se acabó",
      amountCents: 5000,
    });
  });
  it("null si la promoción no está aplicada, fue quitada, el motivo está vacío o la cuenta no está abierta", () => {
    expect(promotionScope(o, "nope", "x")).toBeNull();
    expect(promotionScope(o, "pr3", "x")).toBeNull();
    expect(promotionScope(o, "pr1", "  ")).toBeNull();
    expect(promotionScope({ ...o, status: "closed" }, "pr1", "x")).toBeNull();
  });
  it("el importe de la huella cambia si el recálculo cambia el importe de la promoción", () => {
    const later = order({ adjustments: [adj({ id: "zzz", promotion_id: "pr1", amount_cents: 4000 })] });
    const a = promotionScope(o, "pr1", "x")!;
    expect(receiptUsable({ ...a, id: "r" }, promotionScope(later, "pr1", "x"))).toBe(false);
  });
  it("visiblePromotions: solo promociones aplicadas, también en 0, ordenadas por promotion_id (no por id de fila)", () => {
    const shown = visiblePromotions(o);
    expect(shown.map((a) => a.promotion_id)).toEqual(["pr1", "pr2"]);
    expect(shown[1].amount_cents).toBe(0);
    // Un recálculo cambia los id de fila pero no el orden ni la clave.
    const again = order({
      adjustments: [
        adj({ id: "n2", promotion_id: "pr2", name: "Combo", amount_cents: 0 }),
        adj({ id: "n1", promotion_id: "pr1", amount_cents: 5000 }),
      ],
    });
    expect(visiblePromotions(again).map((a) => a.promotion_id)).toEqual(["pr1", "pr2"]);
  });
  it("la fila del descuento manual se encuentra aparte", () => {
    expect(manualDiscount(o)?.amount_cents).toBe(300);
    expect(manualDiscount(order())).toBeNull();
  });
});

describe("canPay", () => {
  const perms = ["payment.take", "order.manage"];
  it("abierta, con alguna línea activa y con payment.take", () => {
    expect(canPay(order(), perms)).toBe(true);
  });
  it("falso para mesero (sin payment.take)", () => {
    expect(canPay(order(), ["order.manage"])).toBe(false);
  });
  it("falso con la cuenta vacía o con solo líneas anuladas", () => {
    expect(canPay(order({ lines: [] }), perms)).toBe(false);
    expect(canPay(order({ lines: [line({ id: "l1", status: "void" })] }), perms)).toBe(false);
  });
  it("falso con la cuenta cancelada o cerrada", () => {
    expect(canPay(order({ status: "cancelled" }), perms)).toBe(false);
    expect(canPay(order({ status: "closed" }), perms)).toBe(false);
  });
});

describe("parseDiscountInput", () => {
  it("porcentaje en puntos base y monto en centavos", () => {
    expect(parseDiscountInput("percent", "10")).toBe(1000);
    expect(parseDiscountInput("percent", "12.5")).toBe(1250);
    expect(parseDiscountInput("percent", "100")).toBe(10000);
    expect(parseDiscountInput("amount", "50")).toBe(5000);
    expect(parseDiscountInput("amount", "23.50")).toBe(2350);
  });
  it("null si está vacío, es cero, es texto o el porcentaje pasa de 100", () => {
    for (const kind of ["percent", "amount"] as const) {
      expect(parseDiscountInput(kind, "")).toBeNull();
      expect(parseDiscountInput(kind, "0")).toBeNull();
      expect(parseDiscountInput(kind, "abc")).toBeNull();
      expect(parseDiscountInput(kind, "-5")).toBeNull();
    }
    expect(parseDiscountInput("percent", "101")).toBeNull();
  });
});

describe("autorización de descuento y de promoción quitada", () => {
  const o = order({
    gross_cents: 23500,
    adjustments: [adj({ id: "a1", promotion_id: "pr1", amount_cents: 3500 })],
  });
  const discountIntent: AuthIntent = {
    kind: "discount",
    discountKind: "percent",
    value: 1000,
    reason: "Cliente",
    openedVersion: 5,
  };
  const promoIntent: AuthIntent = { kind: "promotion", promotionId: "pr1", reason: "Se acabó", openedVersion: 5 };

  it("descuento: el gerente ve el importe efectivo sobre la base vigente", () => {
    const snap = authSnapshot(discountIntent, o);
    expect(snap).toMatchObject({ kind: "discount", baseCents: 20000, amountCents: 2000 });
    expect(snap?.scope.amountCents).toBe(2000);
    expect(authChangedSince(discountIntent, snap!)).toBe(false);
    expect(authChangedSince(discountIntent, authSnapshot(discountIntent, { ...o, version: 6 })!)).toBe(true);
  });
  it("promoción: el gerente ve el nombre y el importe vigentes", () => {
    const snap = authSnapshot(promoIntent, o);
    expect(snap).toMatchObject({ kind: "promotion", promotion: { promotion_id: "pr1", amount_cents: 3500 } });
    expect(snap?.scope.amountCents).toBe(3500);
  });
  it("sin nada que autorizar (promoción ya no aplicada, cuenta no abierta) es null", () => {
    expect(authSnapshot(promoIntent, order())).toBeNull();
    expect(authSnapshot(discountIntent, { ...o, status: "cancelled" })).toBeNull();
  });
  it("snapshotScope: lo vigente ahora; un comprobante de lo que se vio ya no sirve si cambió el importe", () => {
    const snap = authSnapshot(discountIntent, o)!;
    const receipt: Receipt = { ...snap.scope, id: "r1" };
    expect(receiptUsable(receipt, snapshotScope(snap, o))).toBe(true);
    const more = { ...o, adjustments: [adj({ id: "a9", promotion_id: "pr1", amount_cents: 0 })] };
    expect(receiptUsable(receipt, snapshotScope(snap, more))).toBe(false);
    const psnap = authSnapshot(promoIntent, o)!;
    expect(receiptUsable({ ...psnap.scope, id: "r2" }, snapshotScope(psnap, o))).toBe(true);
    expect(snapshotScope(psnap, order())).toBeNull();
  });
});

describe("planReceiptUse: reutilizar, pedir al gerente o no hay nada que hacer", () => {
  const o = order({ gross_cents: 23500, adjustments: [adj({ id: "a1", promotion_id: "pr1", amount_cents: 3500 })] });
  const scope = discountScope(o, "percent", 1000, "Cliente")!;
  const held: Receipt = { ...scope, id: "r1" };

  it("comprobante idéntico: se usa y se conserva", () => {
    expect(planReceiptUse(held, scope)).toEqual({ action: "use", retained: held });
  });
  it("otra versión, otro motivo u otro importe: se descarta y se pide al gerente", () => {
    for (const want of [
      discountScope({ ...o, version: 6 }, "percent", 1000, "Cliente"),
      discountScope(o, "percent", 1000, "Otro motivo"),
      discountScope(o, "percent", 1500, "Cliente"),
      promotionScope(o, "pr1", "Cliente"),
    ]) {
      expect(planReceiptUse(held, want)).toEqual({ action: "ask", retained: null });
    }
  });
  it("sin comprobante: se pide al gerente", () => {
    expect(planReceiptUse(null, scope)).toEqual({ action: "ask", retained: null });
  });
  it("sin alcance (ya no hay qué autorizar): no se hace nada y el comprobante se suelta", () => {
    expect(planReceiptUse(held, null)).toEqual({ action: "unavailable", retained: null });
    expect(planReceiptUse(null, null)).toEqual({ action: "unavailable", retained: null });
  });
  it("tras usarlo: un intento descartado por `busy` lo conserva; stale o failed lo sueltan, y entonces se vuelve a pedir", () => {
    const used = planReceiptUse(held, scope);
    if (used.action !== "use") throw new Error("use");
    expect(settleReceipt(used.retained, null)).toBe(held);
    for (const res of [fail("stale" as const), fail("failed" as const), ok(1)]) {
      const after = settleReceipt(used.retained, res);
      expect(after).toBeNull();
      expect(planReceiptUse(after, scope).action).toBe("ask");
    }
  });
});

describe("planAuthorized: qué hacer cuando el gerente teclea su PIN", () => {
  const o = order({ gross_cents: 23500, adjustments: [adj({ id: "a1", promotion_id: "pr1", amount_cents: 3500 })] });
  const discountIntent: AuthIntent = { kind: "discount", discountKind: "percent", value: 1000, reason: "Cliente", openedVersion: 5 };
  const promoIntent: AuthIntent = { kind: "promotion", promotionId: "pr1", reason: "Se acabó", openedVersion: 5 };

  it("lo que vio sigue vigente: se ejecuta con el comprobante atado a lo que vio", () => {
    const shown = authSnapshot(discountIntent, o)!;
    expect(planAuthorized(shown, "auth-1", o)).toEqual({ action: "run", receipt: { ...shown.scope, id: "auth-1" } });
  });
  it("la base del descuento cambió (otra versión o importe): no se ejecuta, se vuelve a pedir", () => {
    const shown = authSnapshot(discountIntent, o)!;
    expect(planAuthorized(shown, "auth-1", { ...o, version: 6 })).toEqual({ action: "reask" });
    const cheaper = { ...o, gross_cents: 13500 };
    expect(planAuthorized(shown, "auth-1", cheaper)).toEqual({ action: "reask" });
  });
  it("la promoción ya no está aplicada o la cuenta se cerró: gone (se cierra el diálogo con aviso)", () => {
    const shown = authSnapshot(promoIntent, o)!;
    expect(planAuthorized(shown, "auth-1", order({ version: 6 }))).toEqual({ action: "gone" });
    expect(planAuthorized(shown, "auth-1", { ...o, status: "closed" })).toEqual({ action: "gone" });
  });
});

describe("authGone: lo que se autoriza dejó de existir mientras el gerente teclea", () => {
  const o = order({ gross_cents: 23500, adjustments: [adj({ id: "a1", promotion_id: "pr1", amount_cents: 3500 })] });
  it("sin autorización pendiente: nada", () => {
    expect(authGone(null, o)).toBe(false);
  });
  it("promoción quitada por el recálculo: se va (y no reaparece al volver la promoción, porque la intención se limpia)", () => {
    const intent: AuthIntent = { kind: "promotion", promotionId: "pr1", reason: "x", openedVersion: 5 };
    expect(authGone(intent, o)).toBe(false);
    expect(authGone(intent, order({ version: 6 }))).toBe(true);
  });
  it("descuento por monto mayor que la nueva base: se va", () => {
    const intent: AuthIntent = { kind: "discount", discountKind: "amount", value: 19000, reason: "x", openedVersion: 5 };
    expect(authGone(intent, o)).toBe(false);
    expect(authGone(intent, { ...o, version: 6, gross_cents: 15000 })).toBe(true);
  });
  it("línea o cuenta: la línea anulada o la cuenta cerrada en otro lado", () => {
    const item: AuthIntent = { kind: "item", lineId: "l1", reason: "x", openedVersion: 5 };
    expect(authGone(item, o)).toBe(false);
    expect(authGone(item, { ...o, lines: [line({ id: "l1", status: "void" })] })).toBe(true);
    const whole: AuthIntent = { kind: "order", reason: "x", openedVersion: 5 };
    expect(authGone(whole, { ...o, status: "cancelled" })).toBe(true);
  });
  it("solo cambió la versión (sigue existiendo): no se va; el diálogo se rehace con lo vigente", () => {
    const intent: AuthIntent = { kind: "discount", discountKind: "percent", value: 1000, reason: "x", openedVersion: 5 };
    expect(authGone(intent, { ...o, version: 9 })).toBe(false);
  });
});

describe("payState: botón Cobrar", () => {
  const perms = ["payment.take"];
  it("con turno abierto se cobra; sin turno abierto se muestra deshabilitado con motivo", () => {
    expect(payState(order(), perms, true)).toBe("pay");
    expect(payState(order(), perms, false)).toBe("no_shift");
  });
  it("sin poder cobrar (permiso, líneas, estado) no se muestra, con o sin turno", () => {
    expect(payState(order(), ["order.manage"], true)).toBeNull();
    expect(payState(order({ lines: [] }), perms, false)).toBeNull();
    expect(payState(order({ status: "closed" }), perms, true)).toBeNull();
  });
});

describe("canje con PIN: rewardScope, authSnapshot y snapshotScope", () => {
  const o = order();
  it("rewardScope: atado a la cuenta, su versión, el motivo, el importe y la línea", () => {
    expect(rewardScope(o, "l1", " Cumpleaños ", 7000)).toEqual({
      subject: "o1",
      version: 5,
      reason: "Cumpleaños",
      seen: JSON.stringify(["o1", "l1", 1, 5800, 7000]),
      amountCents: 7000,
    });
  });
  it("rewardScope: línea anulada, inexistente, motivo vacío o cuenta cerrada → null", () => {
    expect(rewardScope({ ...o, lines: [line({ id: "l1", status: "void" })] }, "l1", "x", 7000)).toBeNull();
    expect(rewardScope(o, "zz", "x", 7000)).toBeNull();
    expect(rewardScope(o, "l1", "  ", 7000)).toBeNull();
    expect(rewardScope({ ...o, status: "closed" }, "l1", "x", 7000)).toBeNull();
  });
  it("authSnapshot de una intención reward trae la línea vigente y el importe", () => {
    const intent: AuthIntent = { kind: "reward", itemId: "l1", amountCents: 7000, reason: "Cumpleaños", openedVersion: 5 };
    const s = authSnapshot(intent, o);
    expect(s?.kind).toBe("reward");
    if (s?.kind !== "reward") return;
    expect(s.line.id).toBe("l1");
    expect(s.amountCents).toBe(7000);
    expect(s.scope.amountCents).toBe(7000);
    expect(authGone(intent, { ...o, lines: [line({ id: "l1", status: "void" })] })).toBe(true);
  });
  it("snapshotScope cambia si cambia la cantidad de la línea: el comprobante ya no sirve", () => {
    const intent: AuthIntent = { kind: "reward", itemId: "l1", amountCents: 7000, reason: "x", openedVersion: 5 };
    const shown = authSnapshot(intent, o)!;
    const same = snapshotScope(shown, o);
    expect(same).toEqual(shown.scope);
    const changed = snapshotScope(shown, { ...o, lines: [line({ id: "l1", qty: 2 }), line({ id: "l2" })] });
    expect(changed).not.toBeNull();
    expect(changed!.seen).not.toBe(shown.scope.seen);
    expect(planAuthorized(shown, "auth-1", { ...o, lines: [line({ id: "l1", qty: 2 })] })).toEqual({ action: "reask" });
    expect(planAuthorized(shown, "auth-1", o)).toMatchObject({ action: "run", receipt: { id: "auth-1", amountCents: 7000 } });
  });
  it("planReceiptUse reutiliza el comprobante retenido solo con el mismo alcance", () => {
    const scope = rewardScope(o, "l1", "x", 7000)!;
    const receipt: Receipt = { ...scope, id: "auth-1" };
    expect(planReceiptUse(receipt, scope).action).toBe("use");
    expect(planReceiptUse(receipt, rewardScope(o, "l1", "x", 6999)).action).toBe("ask");
  });
});

describe("rewardNotice: avisos propios del canje", () => {
  it("conflict, forbidden, no_open_shift, invalid y not_found con su texto; stale como siempre", () => {
    expect(rewardNotice("redeem", "conflict")).toEqual({ kind: "rewardError", key: "conflict" });
    expect(rewardNotice("redeem", "forbidden")).toEqual({ kind: "rewardError", key: "forbidden" });
    expect(rewardNotice("redeem", "no_open_shift")).toEqual({ kind: "rewardError", key: "no_open_shift" });
    expect(rewardNotice("redeem", "invalid")).toEqual({ kind: "rewardError", key: "invalid" });
    expect(rewardNotice("redeem", "not_found")).toEqual({ kind: "rewardError", key: "not_found" });
    expect(rewardNotice("redeem", "stale")).toEqual({ kind: "stale" });
    expect(rewardNotice("redeem", "failed")).toEqual({ kind: "error", key: "failed" });
  });
  it("quitar un canje que ya no está: su propio aviso", () => {
    expect(rewardNotice("remove", "conflict")).toEqual({ kind: "rewardError", key: "removeConflict" });
    expect(rewardNotice("remove", "stale")).toEqual({ kind: "stale" });
  });
});
