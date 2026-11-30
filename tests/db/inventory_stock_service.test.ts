import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient, cleanup, createOrgMember, createOrgWithOwner, type OrgMember, type OrgWithOwner } from "./helpers";
import { addOk, freshOrder, seedKitchenCatalog, type FreshOrder, type KitchenCatalog } from "./helpers/orders";
import { unlockStaff } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";
import {
  loadShoppingList,
  loadStock,
  priceHistory,
  recordCount,
  recordPurchase,
  recordWaste,
  reverseItem,
  saveItem,
  saveRecipe,
  setConsume,
  setLevels,
} from "@/lib/inventory/service";
import type { InvCtx } from "@/lib/inventory/types";

/**
 * Inventario, Etapa 2: el servicio de existencias contra la base real (0054). Lo que la base falsa
 * de `tests/lib/inventory-stock-service.test.ts` no puede probar: nombres de columnas del jsonb,
 * tipos (numeric del valor), milésimas contra presentación y los errores reales de cada RPC.
 */

const admin = adminClient();
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let pinClient: SupabaseClient;
let cat: KitchenCatalog;
let ctx: InvCtx;
let nopales = "";
let queso = "";
let aceite = "";
let foreignItem = "";
const users: string[] = [];

const ok = { ok: true, data: null } as const;
const req = () => randomUUID();

async function mkItem(c: InvCtx, name: string, baseUnit: "g" | "ml" | "pza" = "g"): Promise<string> {
  const r = await saveItem(c, { name, baseUnit, purchaseLabel: "kg", purchaseFactor: 1000 });
  if (!r.ok) throw new Error(`insumo ${name}: ${r.error}`);
  return r.data.id;
}

async function stockOf(c: InvCtx, id: string) {
  const r = await loadStock(c);
  if (!r.ok) throw new Error(`loadStock: ${r.error}`);
  return r.data.find((s) => s.itemId === id);
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Existencias svc A ${run}`);
  b = await createOrgWithOwner(`Existencias svc B ${run}`);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  users.push(a.userId, b.userId, manager.userId, cashier.userId);
  cat = await seedKitchenCatalog(a.orgId);
  ctx = { db: a.client, orgId: a.orgId, branchId: a.branchId };

  const pin = "73910";
  const staff = await createStaff(a.client, admin, { orgId: a.orgId, role: "cashier", displayName: "Inv svc PIN", pin });
  if (!staff.ok) throw new Error(`alta PIN: ${staff.error}`);
  const m = await admin.from("memberships").select("user_id").eq("id", staff.membershipId).single<{ user_id: string }>();
  if (m.data) users.push(m.data.user_id);
  pinClient = anonClient();
  const unlocked = await unlockStaff(admin, pinClient, { orgId: a.orgId }, staff.membershipId, pin);
  if (!unlocked.ok) throw new Error(`PIN: ${unlocked.reason}`);

  nopales = await mkItem(ctx, "Nopales");
  queso = await mkItem(ctx, "Queso");
  aceite = await mkItem(ctx, "Aceite", "ml");
  foreignItem = await mkItem({ db: b.client, orgId: b.orgId, branchId: b.branchId }, "Ajeno");
}, 120_000);

afterAll(async () => {
  await cleanup([a.orgId, b.orgId], users);
});

describe("compra", () => {
  it("varias líneas: presentación a milésimas, costo por unidad base, promedio y último costo", async () => {
    const r = await recordPurchase(ctx, {
      supplier: "  Central de Abasto ",
      reference: "F-100",
      lines: [
        { itemId: nopales, purchaseQty: "2", totalCostCents: 6400 },
        { itemId: queso, purchaseQty: "1.5", totalCostCents: 18000 },
      ],
      requestId: req(),
    });
    expect(r.ok).toBe(true);
    const n = await stockOf(ctx, nopales);
    expect(n).toMatchObject({ qtyMilli: 2_000_000, avgCostCc: 320, lastCostCc: 320, baseUnit: "g", name: "Nopales" });
    const q = await stockOf(ctx, queso);
    expect(q).toMatchObject({ qtyMilli: 1_500_000, avgCostCc: 1200, lastCostCc: 1200 });
    expect(n?.valueCc).toBe(640_000);

    const p = await admin
      .from("inventory_purchases")
      .select("supplier, reference, total_cents")
      .eq("id", (r as { data: { purchaseId: string } }).data.purchaseId)
      .single();
    expect(p.data).toEqual({ supplier: "Central de Abasto", reference: "F-100", total_cents: 24400 });
  });

  it("segunda compra: promedio ponderado, último costo y bitácora de precios", async () => {
    expect((await recordPurchase(ctx, { lines: [{ itemId: nopales, purchaseQty: "1", totalCostCents: 4000 }], requestId: req() })).ok).toBe(true);
    // (2 000 000 × 320 + 4000 × 100 × 1000) / 3 000 000 = 346.67 -> 347
    expect(await stockOf(ctx, nopales)).toMatchObject({ qtyMilli: 3_000_000, avgCostCc: 347, lastCostCc: 400, valueCc: 1_041_000 });
    const h = await priceHistory(ctx, nopales);
    expect(h.ok && h.data.map((x) => [x.costCc, x.prevCostCc, x.changedBps, x.source])).toEqual([
      [400, 320, 2500, "purchase"],
      [320, null, null, "purchase"],
    ]);
  });

  it("idempotente por requestId; otros datos o un id de otra operación, conflict", async () => {
    const requestId = req();
    const input = { supplier: "Don Pepe", lines: [{ itemId: aceite, purchaseQty: "1", totalCostCents: 5000 }], requestId };
    const first = await recordPurchase(ctx, input);
    expect(first.ok).toBe(true);
    expect(await recordPurchase(ctx, input)).toEqual(first);
    expect(await stockOf(ctx, aceite)).toMatchObject({ qtyMilli: 1_000_000, avgCostCc: 500 });
    expect(await recordPurchase(ctx, { ...input, lines: [{ itemId: aceite, purchaseQty: "1", totalCostCents: 5100 }] })).toEqual({ ok: false, error: "conflict" });
    expect(await recordPurchase(ctx, { ...input, supplier: "Otro" })).toEqual({ ok: false, error: "conflict" });
    expect(await recordWaste(ctx, { itemId: aceite, qty: "1", reason: "se_cayo", requestId })).toEqual({ ok: false, error: "conflict" });
  });

  it("rechazos: vacía, repetida, cantidad mala, insumo ajeno o inexistente", async () => {
    const line = { itemId: queso, purchaseQty: "1", totalCostCents: 100 };
    expect(await recordPurchase(ctx, { lines: [], requestId: req() })).toEqual({ ok: false, error: "invalid" });
    expect(await recordPurchase(ctx, { lines: [line, line], requestId: req() })).toEqual({ ok: false, error: "invalid" });
    expect(await recordPurchase(ctx, { lines: [{ ...line, purchaseQty: "0" }], requestId: req() })).toEqual({ ok: false, error: "invalid" });
    expect(await recordPurchase(ctx, { lines: [{ ...line, totalCostCents: 0 }], requestId: req() })).toEqual({ ok: false, error: "invalid" });
    expect(await recordPurchase(ctx, { lines: [{ ...line, itemId: foreignItem }], requestId: req() })).toEqual({ ok: false, error: "not_found" });
    expect(await recordPurchase(ctx, { lines: [{ ...line, itemId: randomUUID() }], requestId: req() })).toEqual({ ok: false, error: "not_found" });
    expect(await recordPurchase({ ...ctx, branchId: null }, { lines: [line], requestId: req() })).toEqual({ ok: false, error: "invalid" });
  });
});

describe("merma", () => {
  it("descuenta con el costo promedio congelado; es idempotente", async () => {
    const requestId = req();
    const input = { itemId: nopales, qty: "250", reason: "se_cayo" as const, note: " cayó al piso ", requestId };
    expect(await recordWaste(ctx, input)).toEqual(ok);
    expect(await recordWaste(ctx, input)).toEqual(ok);
    expect((await stockOf(ctx, nopales))?.qtyMilli).toBe(2_750_000);
    const mv = await admin
      .from("inventory_movements")
      .select("kind, qty_delta_milli, unit_cost_cc, cost_cc, reason, note")
      .eq("request_id", requestId)
      .single();
    expect(mv.data).toMatchObject({ kind: "waste", qty_delta_milli: -250_000, unit_cost_cc: 347, reason: "se_cayo", note: "cayó al piso" });
    expect(Number(mv.data?.cost_cc)).toBe(-86_750);
    expect(await recordWaste(ctx, { ...input, qty: "251" })).toEqual({ ok: false, error: "conflict" });
  });

  it("rechazos: cantidad, motivo, insumo ajeno", async () => {
    expect(await recordWaste(ctx, { itemId: nopales, qty: "0", reason: "se_cayo", requestId: req() })).toEqual({ ok: false, error: "invalid" });
    expect(await recordWaste(ctx, { itemId: nopales, qty: "1", reason: "robo" as never, requestId: req() })).toEqual({ ok: false, error: "invalid" });
    expect(await recordWaste(ctx, { itemId: foreignItem, qty: "1", reason: "error", requestId: req() })).toEqual({ ok: false, error: "not_found" });
  });

  it("un valor con decimales (existencia × promedio no múltiplo de 1000) se lee redondeado", async () => {
    expect(await recordWaste(ctx, { itemId: nopales, qty: "0.001", reason: "error", requestId: req() })).toEqual(ok);
    // 2 749 999 × 347 / 1000 = 954 249.653 -> 954 250
    expect(await stockOf(ctx, nopales)).toMatchObject({ qtyMilli: 2_749_999, valueCc: 954_250 });
  });
});

describe("conteo", () => {
  it("fija la existencia; las compras y mermas posteriores se suman al conteo", async () => {
    const requestId = req();
    const input = {
      lines: [
        { itemId: queso, countedQty: "1000" },
        { itemId: aceite, countedQty: "0" },
      ],
      requestId,
    };
    expect(await recordCount(ctx, input)).toEqual(ok);
    expect(await recordCount(ctx, input)).toEqual(ok);
    expect((await stockOf(ctx, queso))?.qtyMilli).toBe(1_000_000);
    expect((await stockOf(ctx, aceite))?.qtyMilli).toBe(0);
    const mv = await admin
      .from("inventory_movements")
      .select("qty_delta_milli, counted_qty_milli")
      .eq("request_id", requestId)
      .eq("item_id", queso)
      .single();
    expect(mv.data).toEqual({ qty_delta_milli: -500_000, counted_qty_milli: 1_000_000 });

    expect(await recordWaste(ctx, { itemId: queso, qty: "100", reason: "caduco", requestId: req() })).toEqual(ok);
    expect(await recordPurchase(ctx, { lines: [{ itemId: queso, purchaseQty: "0.5", totalCostCents: 6000 }], requestId: req() })).toMatchObject({ ok: true });
    expect((await stockOf(ctx, queso))?.qtyMilli).toBe(1_400_000);

    expect(await recordCount(ctx, { ...input, lines: [{ itemId: queso, countedQty: "999" }] })).toEqual({ ok: false, error: "conflict" });
  });

  it("rechazos: vacío, repetido, negativo, insumo ajeno", async () => {
    expect(await recordCount(ctx, { lines: [], requestId: req() })).toEqual({ ok: false, error: "invalid" });
    const l = { itemId: queso, countedQty: "1" };
    expect(await recordCount(ctx, { lines: [l, l], requestId: req() })).toEqual({ ok: false, error: "invalid" });
    expect(await recordCount(ctx, { lines: [{ ...l, countedQty: "-1" }], requestId: req() })).toEqual({ ok: false, error: "invalid" });
    expect(await recordCount(ctx, { lines: [{ ...l, itemId: foreignItem }], requestId: req() })).toEqual({ ok: false, error: "not_found" });
  });
});

describe("niveles, existencias y lista de compras", () => {
  it("setLevels: sin costo en la sucursal es not_found; par menor que mínimo es invalid", async () => {
    const lonely = await mkItem(ctx, "Sin costo");
    expect(await setLevels(ctx, { itemId: lonely, minQty: "1", parQty: "2" })).toEqual({ ok: false, error: "not_found" });
    expect(await setLevels(ctx, { itemId: queso, minQty: "5", parQty: "2" })).toEqual({ ok: false, error: "invalid" });
    expect(await setLevels(ctx, { itemId: queso, minQty: "x", parQty: null })).toEqual({ ok: false, error: "invalid" });
  });

  it("low es estricto (qty < mínimo) y la compra sugerida es par − existencia", async () => {
    expect(await setLevels(ctx, { itemId: queso, minQty: "1500", parQty: "4000" })).toEqual(ok);
    expect(await setLevels(ctx, { itemId: nopales, minQty: "2749.999", parQty: "5000" })).toEqual(ok);
    const q = await stockOf(ctx, queso);
    expect(q).toMatchObject({ minQtyMilli: 1_500_000, parQtyMilli: 4_000_000, low: true, negative: false });
    // la existencia es igual al mínimo: no está bajo
    expect(await stockOf(ctx, nopales)).toMatchObject({ qtyMilli: 2_749_999, minQtyMilli: 2_749_999, low: false });
    let list = await loadShoppingList(ctx);
    expect(list).toEqual({ ok: true, data: [{ itemId: queso, name: "Queso", buyMilli: 2_600_000, unitLabel: "g" }] });

    // un milésimo más de mínimo: ahora sí está bajo
    expect(await setLevels(ctx, { itemId: nopales, minQty: "2750", parQty: "5000" })).toEqual(ok);
    expect((await stockOf(ctx, nopales))?.low).toBe(true);
    list = await loadShoppingList(ctx);
    expect(list.ok && list.data.map((r) => [r.name, r.buyMilli])).toEqual([
      ["Nopales", 2_250_001],
      ["Queso", 2_600_000],
    ]);

    // quitar niveles (null) saca el insumo de la lista
    expect(await setLevels(ctx, { itemId: nopales, minQty: null, parQty: null })).toEqual(ok);
    expect(await stockOf(ctx, nopales)).toMatchObject({ minQtyMilli: null, parQtyMilli: null, low: false });
  });

  it("existencia negativa: marcada como faltante y no 'baja' sin mínimo", async () => {
    expect(await recordWaste(ctx, { itemId: aceite, qty: "300", reason: "se_quemo", requestId: req() })).toEqual(ok);
    expect(await stockOf(ctx, aceite)).toMatchObject({ qtyMilli: -300_000, negative: true, low: false });
  });

  it("las existencias salen por nombre con unidad (también el insumo sin costo)", async () => {
    const r = await loadStock(ctx);
    expect(r.ok && r.data.map((s) => [s.name, s.baseUnit])).toEqual([
      ["Aceite", "ml"],
      ["Nopales", "g"],
      ["Queso", "g"],
      ["Sin costo", "g"],
    ]);
  });
});

describe("consumo y reverso", () => {
  let shop: FreshOrder;
  let shopCtx: InvCtx;
  let line = "";

  it("setConsume activa la sucursal y la venta descuenta; un reverso solo de líneas anuladas, una vez", async () => {
    shop = await freshOrder(a);
    shopCtx = { db: a.client, orgId: a.orgId, branchId: shop.branch };
    expect(await recordPurchase(shopCtx, { lines: [{ itemId: nopales, purchaseQty: "1", totalCostCents: 4000 }], requestId: req() })).toMatchObject({ ok: true });
    expect(await saveRecipe(shopCtx, { scope: "product", productId: cat.quesadilla, lines: [{ itemId: nopales, qtyMilli: 80_000, appliesTo: "all" }] })).toEqual(ok);

    expect(await setConsume(shopCtx, true)).toEqual(ok);
    const cfg = await admin.from("inventory_branch_settings").select("consume_enabled, started_at").eq("branch_id", shop.branch).single();
    expect(cfg.data?.consume_enabled).toBe(true);
    expect(cfg.data?.started_at).not.toBeNull();

    const added = await addOk(a.orgId, a.client, shop, cat.quesadilla, 2, [cat.rajas]);
    line = added.item_id;
    const sent = await a.client.rpc("send_to_kitchen", { p_org: a.orgId, p_order: shop.orderId, p_expected_version: shop.version });
    expect(sent.error, sent.error?.message).toBeNull();
    shop.version = (sent.data as { version: number }).version;
    expect((await stockOf(shopCtx, nopales))?.qtyMilli).toBe(1_000_000 - 160_000);

    const why = { orderItemId: line, reason: "No se preparó", requestId: req() };
    expect(await reverseItem(shopCtx, why)).toEqual({ ok: false, error: "conflict" }); // la línea sigue activa

    const voided = await a.client.rpc("void_item", {
      p_org: a.orgId,
      p_order: shop.orderId,
      p_item: line,
      p_expected_version: shop.version,
      p_reason: "Se equivocó",
      p_authorization: null,
    });
    expect(voided.error, voided.error?.message).toBeNull();
    expect((await stockOf(shopCtx, nopales))?.qtyMilli).toBe(840_000); // anular no devuelve

    expect(await reverseItem(shopCtx, why)).toEqual(ok);
    expect((await stockOf(shopCtx, nopales))?.qtyMilli).toBe(1_000_000);
    expect(await reverseItem(shopCtx, why)).toEqual(ok); // misma petición: sin duplicar
    expect(await reverseItem(shopCtx, { ...why, requestId: req() })).toEqual({ ok: false, error: "conflict" });
    expect((await stockOf(shopCtx, nopales))?.qtyMilli).toBe(1_000_000);
  });

  it("línea inexistente: not_found; motivo vacío: invalid; apagar el interruptor", async () => {
    expect(await reverseItem(shopCtx, { orderItemId: randomUUID(), reason: "x", requestId: req() })).toEqual({ ok: false, error: "not_found" });
    expect(await reverseItem(shopCtx, { orderItemId: line, reason: "  ", requestId: req() })).toEqual({ ok: false, error: "invalid" });
    expect(await setConsume(shopCtx, false)).toEqual(ok);
    const cfg = await admin.from("inventory_branch_settings").select("consume_enabled").eq("branch_id", shop.branch).single();
    expect(cfg.data?.consume_enabled).toBe(false);
    expect(await setConsume(shopCtx, "si" as never)).toEqual({ ok: false, error: "invalid" });
  });
});

describe("cuentas sin permiso", () => {
  it("cajero con correo, cuenta PIN y otro negocio: forbidden en todo", async () => {
    const clients: [string, SupabaseClient][] = [
      ["cajero", cashier.client],
      ["PIN", pinClient],
      ["otro negocio", b.client],
    ];
    for (const [who, db] of clients) {
      const c: InvCtx = { ...ctx, db };
      const results = [
        await loadStock(c),
        await loadShoppingList(c),
        await recordPurchase(c, { lines: [{ itemId: queso, purchaseQty: "1", totalCostCents: 100 }], requestId: req() }),
        await recordWaste(c, { itemId: queso, qty: "1", reason: "error", requestId: req() }),
        await recordCount(c, { lines: [{ itemId: queso, countedQty: "1" }], requestId: req() }),
        await setLevels(c, { itemId: queso, minQty: "1", parQty: "2" }),
        await setConsume(c, true),
        await reverseItem(c, { orderItemId: randomUUID(), reason: "x", requestId: req() }),
      ];
      results.forEach((r, i) => expect(r, `${who} #${i}`).toEqual({ ok: false, error: "forbidden" }));
    }
  });

  it("el gerente con correo sí puede", async () => {
    const c: InvCtx = { ...ctx, db: manager.client };
    expect((await loadStock(c)).ok).toBe(true);
    expect(await recordWaste(c, { itemId: queso, qty: "1", reason: "error", requestId: req() })).toEqual(ok);
  });
});
