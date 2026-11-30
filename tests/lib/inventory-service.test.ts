import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  listItems,
  loadCostingData,
  loadRecipes,
  loadSettings,
  priceHistory,
  quotePrice,
  saveItem,
  saveRecipe,
  saveTargets,
  setItemActive,
} from "@/lib/inventory/service";
import type { AppliesTo, InvCtx, RecipeInput } from "@/lib/inventory/types";
import { memDb, type MemDbOptions, type Row } from "./inventory-mem-db";

/** uuid de prueba determinista: u(3) = 00000003-0000-4000-8000-000000000000 */
const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ORG = u(1);
const OTHER_ORG = u(2);
const BRANCH = u(10);
const OTHER_BRANCH = u(11);
const ITEM = u(20);
const ITEM_B = u(21);
const ITEM_C = u(22);
const ITEM_D = u(23);
const PRODUCT = u(30);
const MODIFIER = u(40);
const GROUP = u(50);
const GROUP_2 = u(51);
const REQ = u(60);

function setup(opts: MemDbOptions = {}, branchId: string | null = BRANCH) {
  const db = memDb(opts);
  const ctx: InvCtx = { db: db as unknown as SupabaseClient, orgId: ORG, branchId };
  return { db, ctx };
}

const item = (id: string, extra: Row = {}): Row => ({
  id,
  org_id: ORG,
  name: "Nopales",
  base_unit: "g",
  purchase_label: "kg",
  purchase_factor: 1000,
  kind: "raw",
  yield_bps: null,
  active: true,
  ...extra,
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const cleanFail = (r: unknown, error: string) => {
  expect(r).toEqual({ ok: false, error });
  expect(JSON.stringify(r)).not.toContain("secreto");
};

// ------------------------------------------------------------------ quotePrice

describe("quotePrice", () => {
  const base = { itemId: ITEM, purchaseCostCents: 3200, purchaseQty: "1", source: "quote" as const, requestId: REQ };
  const rpcOk = (data: unknown) => ({ inventory_quote_price: () => ({ data }) });
  const withItem = (extra: MemDbOptions = {}) =>
    setup({ tables: { inventory_items: [item(ITEM)] }, rpc: rpcOk({ cost_cc: 320, prev_cost_cc: null, changed_bps: null }), ...extra });

  it("convierte a cc por unidad base con el factor del insumo y llama a la RPC con todo explícito", async () => {
    const { db, ctx } = withItem();
    const r = await quotePrice(ctx, { ...base, note: "  mercado  " });
    expect(r).toEqual({ ok: true, data: { costCc: 320, prevCostCc: null, changedBps: null } });
    expect(db.rpcCalls).toEqual([
      {
        name: "inventory_quote_price",
        args: {
          p_org: ORG,
          p_branch: BRANCH,
          p_item: ITEM,
          p_cost_cc: 320,
          p_source: "quote",
          p_note: "mercado",
          p_request_id: REQ,
        },
      },
    ]);
  });

  it("1.5 kg a $48.00 = 320 cc por gramo; la nota vacía va como null", async () => {
    const { db, ctx } = withItem();
    await quotePrice(ctx, { ...base, purchaseCostCents: 4800, purchaseQty: "1.5", note: "   " });
    expect(db.rpcCalls[0].args).toMatchObject({ p_cost_cc: 320, p_note: null });
  });

  it("redondea una sola vez, mitades hacia arriba, con enteros (sin flotantes)", async () => {
    // $1.00 por 3 kg = 100*100*1000/(3000*1000) = 3.333 cc/g → 3
    const { db, ctx } = withItem();
    await quotePrice(ctx, { ...base, purchaseCostCents: 100, purchaseQty: "3" });
    expect(db.rpcCalls[0].args.p_cost_cc).toBe(3);
  });

  it("devuelve la variación que calculó la base (320 → 378 = 1813)", async () => {
    const { ctx } = setup({
      tables: { inventory_items: [item(ITEM)] },
      rpc: rpcOk({ cost_cc: 378, prev_cost_cc: 320, changed_bps: 1813 }),
    });
    expect(await quotePrice(ctx, { ...base, purchaseCostCents: 3780, source: "purchase" })).toEqual({
      ok: true,
      data: { costCc: 378, prevCostCc: 320, changedBps: 1813 },
    });
  });

  it("repetir el mismo request_id devuelve lo mismo (idempotente) y no es error", async () => {
    const { db, ctx } = withItem();
    const a = await quotePrice(ctx, base);
    const b = await quotePrice(ctx, base);
    expect(a).toEqual(b);
    expect(a.ok).toBe(true);
    expect(db.rpcCalls).toHaveLength(2);
    expect(db.rpcCalls[0].args.p_request_id).toBe(db.rpcCalls[1].args.p_request_id);
  });

  const bad: [string, Record<string, unknown>][] = [
    ["cantidad vacía", { purchaseQty: "" }],
    ["cantidad cero", { purchaseQty: "0" }],
    ["cantidad no numérica", { purchaseQty: "abc" }],
    ["cantidad con 4 decimales", { purchaseQty: "1.0005" }],
    ["cantidad negativa", { purchaseQty: "-1" }],
    ["cantidad en notación científica", { purchaseQty: "1e3" }],
    ["cantidad que no es texto", { purchaseQty: 1 }],
    ["costo cero", { purchaseCostCents: 0 }],
    ["costo negativo", { purchaseCostCents: -5 }],
    ["costo con decimales", { purchaseCostCents: 12.5 }],
    ["costo NaN", { purchaseCostCents: NaN }],
    ["costo infinito", { purchaseCostCents: Infinity }],
    ["costo en texto", { purchaseCostCents: "3200" }],
    ["costo fuera de entero seguro", { purchaseCostCents: 2 ** 53 }],
    ["fuente desconocida", { source: "buy" }],
    ["fuente ausente", { source: undefined }],
    ["insumo que no es uuid", { itemId: "no-es-uuid" }],
    ["request_id que no es uuid", { requestId: "x" }],
    ["nota de más de 200 caracteres", { note: "n".repeat(201) }],
    ["nota con salto de línea", { note: "a\nb" }],
    ["nota que no es texto", { note: 5 }],
    ["costo por unidad base que redondea a 0", { purchaseCostCents: 1, purchaseQty: "999999.999" }],
    ["costo por unidad base mayor al tope", { purchaseCostCents: 100_000_000_000, purchaseQty: "0.001" }],
  ];
  it.each(bad)("rechaza %s sin tocar la base", async (_name, patch) => {
    const { db, ctx } = withItem();
    const r = await quotePrice(ctx, { ...base, ...patch } as never);
    expect(r).toEqual({ ok: false, error: "invalid" });
    expect(db.rpcCalls).toHaveLength(0);
  });

  it("costo que redondea a 0 con un factor enorme", async () => {
    const { db, ctx } = setup({
      tables: { inventory_items: [item(ITEM, { purchase_factor: 1_000_000 })] },
      rpc: rpcOk({ cost_cc: 1 }),
    });
    expect(await quotePrice(ctx, { ...base, purchaseCostCents: 1, purchaseQty: "999999" })).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(db.rpcCalls).toHaveLength(0);
  });

  it("sin sucursal elegible no se cotiza", async () => {
    const { db, ctx } = setup({ tables: { inventory_items: [item(ITEM)] }, rpc: rpcOk({}) }, null);
    expect(await quotePrice(ctx, base)).toEqual({ ok: false, error: "invalid" });
    expect(db.rpcCalls).toHaveLength(0);
  });

  it("insumo de otro negocio o inexistente: not_found sin llamar a la RPC", async () => {
    const { db, ctx } = setup({ tables: { inventory_items: [item(ITEM, { org_id: OTHER_ORG })] }, rpc: rpcOk({}) });
    expect(await quotePrice(ctx, base)).toEqual({ ok: false, error: "not_found" });
    expect(db.rpcCalls).toHaveLength(0);
  });

  it("falla al leer el insumo: failed, sin texto de la base", async () => {
    const { ctx } = withItem({
      fail: [{ table: "inventory_items", op: "select", error: { code: "XX000", message: "secreto interno" } }],
    });
    cleanFail(await quotePrice(ctx, base), "failed");
  });

  const rpcErrors: [string, { code?: string; message?: string }, string][] = [
    ["42501 → forbidden", { code: "42501", message: "forbidden" }, "forbidden"],
    ["P0001 invalid", { code: "P0001", message: "invalid" }, "invalid"],
    ["P0001 not_found", { code: "P0001", message: "not_found" }, "not_found"],
    ["P0001 conflict (mismo request_id con otros datos)", { code: "P0001", message: "conflict" }, "conflict"],
    ["entrada mala 22003", { code: "22003", message: "secreto" }, "invalid"],
    ["mensaje desconocido", { code: "P0001", message: "secreto" }, "failed"],
    ["código desconocido", { code: "XX000", message: "secreto" }, "failed"],
  ];
  it.each(rpcErrors)("error de la RPC %s", async (_n, error, expected) => {
    const { ctx } = withItem({ rpc: { inventory_quote_price: () => ({ error }) } });
    cleanFail(await quotePrice(ctx, base), expected);
  });

  it.each([[null], [{}], [{ cost_cc: "x" }], [{ cost_cc: 0 }], [{ cost_cc: 320, prev_cost_cc: "x" }]])(
    "respuesta mal formada de la RPC (%j) es failed",
    async (data) => {
      const { ctx } = withItem({ rpc: { inventory_quote_price: () => ({ data }) } });
      expect(await quotePrice(ctx, base)).toEqual({ ok: false, error: "failed" });
    },
  );
});

// -------------------------------------------------------------------- saveItem

describe("saveItem", () => {
  const input = { name: "  Nopales  ", baseUnit: "g" as const, purchaseLabel: "kg", purchaseFactor: 1000 };

  it("alta sin id: genera el uuid, usa el negocio del contexto y recorta el nombre", async () => {
    const { db, ctx } = setup();
    const r = await saveItem(ctx, { ...input, org_id: OTHER_ORG } as never);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(db.writes).toEqual([
      {
        op: "insert",
        table: "inventory_items",
        payload: {
          id: r.data.id,
          org_id: ORG,
          name: "Nopales",
          base_unit: "g",
          purchase_label: "kg",
          purchase_factor: 1000,
          kind: "raw",
          yield_bps: null,
        },
        where: {},
      },
    ]);
  });

  it("alta con id del cliente y rendimiento", async () => {
    const { db, ctx } = setup();
    const id = "ABCDEF01-0000-4000-8000-000000000000";
    const r = await saveItem(ctx, { ...input, id, kind: "prepared", yieldBps: 8000 });
    expect(r).toEqual({ ok: true, data: { id: id.toLowerCase() } });
    expect(db.writes[0].payload).toMatchObject({ id: id.toLowerCase(), kind: "prepared", yield_bps: 8000 });
  });

  it("edición: actualiza solo las columnas editables y conserva el id", async () => {
    const { db, ctx } = setup({ tables: { inventory_items: [item(ITEM)] } });
    const r = await saveItem(ctx, { ...input, id: ITEM, name: "Nopales limpios", yieldBps: 8000 });
    expect(r).toEqual({ ok: true, data: { id: ITEM } });
    expect(db.writes).toEqual([
      {
        op: "update",
        table: "inventory_items",
        payload: {
          name: "Nopales limpios",
          base_unit: "g",
          purchase_label: "kg",
          purchase_factor: 1000,
          kind: "raw",
          yield_bps: 8000,
        },
        where: { org_id: ORG, id: ITEM },
      },
    ]);
  });

  it("reenviar el alta con el mismo id (doble clic) actualiza en vez de duplicar", async () => {
    const { db, ctx } = setup({ unique: { inventory_items: [["id"]] } });
    const a = await saveItem(ctx, { ...input, id: ITEM });
    const b = await saveItem(ctx, { ...input, id: ITEM });
    expect(a).toEqual(b);
    expect(db.tables.inventory_items).toHaveLength(1);
  });

  it("un id que ya es de otro negocio no se pisa: conflict", async () => {
    const { db, ctx } = setup({
      tables: { inventory_items: [item(ITEM, { org_id: OTHER_ORG })] },
      unique: { inventory_items: [["id"]] },
    });
    expect(await saveItem(ctx, { ...input, id: ITEM })).toEqual({ ok: false, error: "conflict" });
    expect(db.tables.inventory_items).toHaveLength(1);
  });

  it("no deja cambiar la unidad base de un insumo que ya tiene costo", async () => {
    const { db, ctx } = setup({
      tables: { inventory_items: [item(ITEM)], inventory_costs: [{ org_id: ORG, branch_id: BRANCH, item_id: ITEM, last_cost_cc: 320 }] },
    });
    expect(await saveItem(ctx, { ...input, id: ITEM, baseUnit: "ml" })).toEqual({ ok: false, error: "conflict" });
    expect(db.writes).toHaveLength(0);
  });

  it("no deja cambiar la unidad base de un insumo que ya está en una receta", async () => {
    const { db, ctx } = setup({
      tables: {
        inventory_items: [item(ITEM)],
        recipe_lines: [{ org_id: ORG, product_id: PRODUCT, item_id: ITEM, qty_milli: 1000, applies_to: "all" }],
      },
    });
    expect(await saveItem(ctx, { ...input, id: ITEM, baseUnit: "pza" })).toEqual({ ok: false, error: "conflict" });
    expect(db.writes).toHaveLength(0);
  });

  it("sí deja cambiar la unidad base de un insumo sin uso", async () => {
    const { db, ctx } = setup({ tables: { inventory_items: [item(ITEM)] } });
    expect(await saveItem(ctx, { ...input, id: ITEM, baseUnit: "ml" })).toEqual({ ok: true, data: { id: ITEM } });
    expect(db.writes[0].payload).toMatchObject({ base_unit: "ml" });
  });

  const bad: [string, Record<string, unknown>][] = [
    ["nombre vacío", { name: "" }],
    ["nombre solo espacios", { name: "   " }],
    ["nombre solo de caracteres invisibles", { name: "​" }],
    ["nombre de 121 caracteres", { name: "x".repeat(121) }],
    ["nombre que no es texto", { name: 5 }],
    ["unidad base inválida", { baseUnit: "kg" }],
    ["unidad base en mayúscula", { baseUnit: "G" }],
    ["unidad base nula", { baseUnit: null }],
    ["presentación vacía", { purchaseLabel: "" }],
    ["presentación de 61 caracteres", { purchaseLabel: "p".repeat(61) }],
    ["factor cero", { purchaseFactor: 0 }],
    ["factor negativo", { purchaseFactor: -1 }],
    ["factor decimal", { purchaseFactor: 1.5 }],
    ["factor mayor al tope", { purchaseFactor: 1_000_001 }],
    ["factor en texto", { purchaseFactor: "1000" }],
    ["factor NaN", { purchaseFactor: NaN }],
    ["tipo de insumo inválido", { kind: "other" }],
    ["rendimiento cero", { yieldBps: 0 }],
    ["rendimiento mayor a 100000", { yieldBps: 100001 }],
    ["rendimiento decimal", { yieldBps: 80.5 }],
    ["rendimiento en texto", { yieldBps: "8000" }],
    ["id que no es uuid", { id: "abc" }],
  ];
  it.each(bad)("rechaza %s", async (_n, patch) => {
    const { db, ctx } = setup();
    expect(await saveItem(ctx, { ...input, ...patch } as never)).toEqual({ ok: false, error: "invalid" });
    expect(db.writes).toHaveLength(0);
  });

  it.each([
    [{ yieldBps: null }],
    [{ yieldBps: 1 }],
    [{ yieldBps: 100000 }],
    [{ purchaseFactor: 1 }],
    [{ purchaseFactor: 1_000_000 }],
    [{ name: "x".repeat(120) }],
    [{ kind: "prepared" }],
    [{ baseUnit: "pza" }],
  ])("acepta el límite válido %j", async (patch) => {
    const { ctx } = setup();
    expect((await saveItem(ctx, { ...input, ...patch } as never)).ok).toBe(true);
  });

  it("mapea los errores de la base sin filtrar su texto", async () => {
    for (const [code, expected] of [
      ["42501", "forbidden"],
      ["23505", "conflict"],
      ["23514", "invalid"],
      ["XX000", "failed"],
    ] as const) {
      const { ctx } = setup({ fail: [{ table: "inventory_items", op: "insert", error: { code, message: "secreto" } }] });
      cleanFail(await saveItem(ctx, input), expected);
    }
  });
});

describe("setItemActive", () => {
  it("activa y desactiva solo dentro del negocio", async () => {
    const { db, ctx } = setup({ tables: { inventory_items: [item(ITEM)] } });
    expect(await setItemActive(ctx, ITEM, false)).toEqual({ ok: true, data: null });
    expect(db.tables.inventory_items[0].active).toBe(false);
    expect(db.writes[0]).toMatchObject({ op: "update", payload: { active: false }, where: { org_id: ORG, id: ITEM } });
  });

  it("valida la forma y distingue not_found", async () => {
    const { ctx } = setup({ tables: { inventory_items: [item(ITEM, { org_id: OTHER_ORG })] } });
    expect(await setItemActive(ctx, "x", true)).toEqual({ ok: false, error: "invalid" });
    expect(await setItemActive(ctx, ITEM, "si" as never)).toEqual({ ok: false, error: "invalid" });
    expect(await setItemActive(ctx, ITEM, true)).toEqual({ ok: false, error: "not_found" });
  });

  it("RLS que no deja escribir es forbidden", async () => {
    const { ctx } = setup({ fail: [{ table: "inventory_items", op: "update", error: { code: "42501" } }] });
    expect(await setItemActive(ctx, ITEM, true)).toEqual({ ok: false, error: "forbidden" });
  });
});

// ------------------------------------------------------------------- listItems

describe("listItems", () => {
  const log = (item_id: string, cost_cc: number, prev_cost_cc: number | null, created_at: string, extra: Row = {}) => ({
    id: `${item_id}-${created_at}`,
    org_id: ORG,
    branch_id: BRANCH,
    item_id,
    cost_cc,
    prev_cost_cc,
    created_at,
    ...extra,
  });

  it("une costo, costo anterior y variación de la sucursal, ordenado por nombre", async () => {
    const { ctx } = setup({
      tables: {
        inventory_items: [
          item(ITEM, { name: "Zanahoria" }),
          item(ITEM_B, { name: "Aceite", base_unit: "ml", purchase_label: "litro", yield_bps: 9000 }),
          item(ITEM_C, { name: "Sal" }),
          item(ITEM_D, { name: "Ajeno", org_id: OTHER_ORG }),
        ],
        inventory_costs: [
          { org_id: ORG, branch_id: BRANCH, item_id: ITEM, last_cost_cc: 378, updated_at: "2026-11-02T10:00:00Z" },
          { org_id: ORG, branch_id: OTHER_BRANCH, item_id: ITEM_C, last_cost_cc: 9, updated_at: "2026-11-02T10:00:00Z" },
          { org_id: ORG, branch_id: BRANCH, item_id: ITEM_B, last_cost_cc: 500, updated_at: "2026-11-01T10:00:00Z" },
        ],
        inventory_price_log: [
          log(ITEM, 320, null, "2026-11-01T10:00:00Z"),
          log(ITEM, 378, 320, "2026-11-02T10:00:00Z"),
          log(ITEM_B, 500, null, "2026-11-01T10:00:00Z"),
          log(ITEM_C, 9, null, "2026-11-02T10:00:00Z", { branch_id: OTHER_BRANCH }),
        ],
      },
    });
    const r = await listItems(ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.map((i) => i.name)).toEqual(["Aceite", "Sal", "Zanahoria"]);
    const [aceite, sal, zanahoria] = r.data;
    expect(aceite).toEqual({
      id: ITEM_B,
      name: "Aceite",
      baseUnit: "ml",
      purchaseLabel: "litro",
      purchaseFactor: 1000,
      kind: "raw",
      yieldBps: 9000,
      active: true,
      lastCostCc: 500,
      prevCostCc: null,
      changedBps: null,
      quotedAt: "2026-11-01T10:00:00Z",
    });
    expect(zanahoria).toMatchObject({ lastCostCc: 378, prevCostCc: 320, changedBps: 1813, quotedAt: "2026-11-02T10:00:00Z" });
    // la cotización de otra sucursal no cuenta: sin costo aquí
    expect(sal).toMatchObject({ lastCostCc: null, prevCostCc: null, changedBps: null, quotedAt: null });
  });

  it("una baja da variación negativa (378 → 320 = -1534)", async () => {
    const { ctx } = setup({
      tables: {
        inventory_items: [item(ITEM)],
        inventory_costs: [{ org_id: ORG, branch_id: BRANCH, item_id: ITEM, last_cost_cc: 320, updated_at: "t" }],
        inventory_price_log: [log(ITEM, 320, 378, "2026-11-03T10:00:00Z"), log(ITEM, 378, null, "2026-11-01T10:00:00Z")],
      },
    });
    const r = await listItems(ctx);
    expect(r.ok && r.data[0]).toMatchObject({ lastCostCc: 320, prevCostCc: 378, changedBps: -1534 });
  });

  it("sin sucursal elegible: lista los insumos sin costos y no consulta costos", async () => {
    const { db, ctx } = setup({ tables: { inventory_items: [item(ITEM)], inventory_costs: [{ org_id: ORG, branch_id: BRANCH, item_id: ITEM, last_cost_cc: 1 }] } }, null);
    const r = await listItems(ctx);
    expect(r.ok && r.data[0]).toMatchObject({ lastCostCc: null, changedBps: null });
    expect(db.reads).not.toContain("inventory_costs");
    expect(db.reads).not.toContain("inventory_price_log");
  });

  it("un error de lectura es una llave cerrada", async () => {
    const { ctx } = setup({ fail: [{ table: "inventory_items", op: "select", error: { code: "XX000", message: "secreto" } }] });
    cleanFail(await listItems(ctx), "failed");
    const { ctx: c2 } = setup({ fail: [{ table: "inventory_items", op: "select", error: { code: "42501" } }] });
    expect(await listItems(c2)).toEqual({ ok: false, error: "forbidden" });
  });
});

describe("priceHistory", () => {
  const row = (n: number, extra: Row = {}): Row => ({
    id: u(900 + n),
    org_id: ORG,
    branch_id: BRANCH,
    item_id: ITEM,
    cost_cc: 300 + n,
    prev_cost_cc: n === 1 ? null : 300 + n - 1,
    source: "quote",
    note: null,
    created_by: u(70),
    created_at: `2026-11-0${n}T10:00:00Z`,
    ...extra,
  });

  it("devuelve las cotizaciones del insumo en la sucursal, la más reciente primero, con quién la capturó", async () => {
    const { ctx } = setup({
      tables: {
        inventory_price_log: [
          row(1),
          row(2, { note: "mercado", source: "purchase" }),
          row(3, { branch_id: OTHER_BRANCH }),
          row(4, { org_id: OTHER_ORG }),
          row(5, { item_id: ITEM_B }),
        ],
        memberships: [{ id: u(70), org_id: ORG, display_name: "Luis" }],
      },
    });
    const r = await priceHistory(ctx, ITEM);
    expect(r).toEqual({
      ok: true,
      data: [
        { id: u(902), costCc: 302, prevCostCc: 301, changedBps: 33, source: "purchase", note: "mercado", createdAt: "2026-11-02T10:00:00Z", createdByName: "Luis" },
        { id: u(901), costCc: 301, prevCostCc: null, changedBps: null, source: "quote", note: null, createdAt: "2026-11-01T10:00:00Z", createdByName: "Luis" },
      ],
    });
  });

  it("si no se puede leer el nombre, el historial igual sale", async () => {
    const { ctx } = setup({
      tables: { inventory_price_log: [row(1)] },
      fail: [{ table: "memberships", op: "select", error: { code: "XX000", message: "secreto" } }],
    });
    const r = await priceHistory(ctx, ITEM);
    expect(r.ok && r.data[0].createdByName).toBeNull();
  });

  it("valida el id y, sin sucursal, devuelve vacío", async () => {
    const { ctx } = setup({ tables: { inventory_price_log: [row(1)] } });
    expect(await priceHistory(ctx, "x")).toEqual({ ok: false, error: "invalid" });
    const { ctx: sin } = setup({ tables: { inventory_price_log: [row(1)] } }, null);
    expect(await priceHistory(sin, ITEM)).toEqual({ ok: true, data: [] });
  });
});

// ------------------------------------------------------------------- settings

describe("loadSettings", () => {
  it("sin fila: sin meta y alerta de alza de 10 %", async () => {
    const { ctx } = setup();
    expect(await loadSettings(ctx)).toEqual({ ok: true, data: { targetCostBps: null, riseAlertBps: 1000 } });
  });

  it("con fila: la del negocio", async () => {
    const { ctx } = setup({
      tables: {
        inventory_settings: [
          { org_id: ORG, target_cost_bps: 3500, rise_alert_bps: 500 },
          { org_id: OTHER_ORG, target_cost_bps: 1, rise_alert_bps: 1 },
        ],
      },
    });
    expect(await loadSettings(ctx)).toEqual({ ok: true, data: { targetCostBps: 3500, riseAlertBps: 500 } });
  });
});

// ---------------------------------------------------------------------- recetas

describe("loadRecipes", () => {
  it("devuelve receta, consumo, porciones y reemplazos solo del negocio", async () => {
    const { ctx } = setup({
      tables: {
        recipe_lines: [
          { org_id: ORG, product_id: PRODUCT, item_id: ITEM, qty_milli: 80000, applies_to: "all" },
          { org_id: OTHER_ORG, product_id: PRODUCT, item_id: ITEM, qty_milli: 1, applies_to: "all" },
        ],
        modifier_consumption: [{ org_id: ORG, modifier_id: MODIFIER, item_id: ITEM_B, qty_milli: 90000 }],
        product_portion: [{ org_id: ORG, product_id: PRODUCT, group_id: GROUP, factor_bps: 15000 }],
        modifier_product_override: [{ org_id: ORG, product_id: PRODUCT, modifier_id: MODIFIER, item_id: ITEM_C, qty_milli: 5000 }],
      },
    });
    expect(await loadRecipes(ctx)).toEqual({
      ok: true,
      data: {
        lines: [{ productId: PRODUCT, itemId: ITEM, qtyMilli: 80000, appliesTo: "all" }],
        consumption: [{ modifierId: MODIFIER, itemId: ITEM_B, qtyMilli: 90000 }],
        portions: [{ productId: PRODUCT, groupId: GROUP, factorBps: 15000 }],
        overrides: [{ productId: PRODUCT, modifierId: MODIFIER, itemId: ITEM_C, qtyMilli: 5000 }],
      },
    });
  });

  it("una tabla que falla da error cerrado", async () => {
    const { ctx } = setup({ fail: [{ table: "modifier_consumption", op: "select", error: { code: "XX000", message: "secreto" } }] });
    cleanFail(await loadRecipes(ctx), "failed");
  });
});

describe("saveRecipe: receta de un producto", () => {
  const line = (itemId: string, qtyMilli: number, appliesTo: AppliesTo = "all") => ({ itemId, qtyMilli, appliesTo });
  const existing = (itemId: string, qty: number, applies = "all"): Row => ({
    org_id: ORG,
    product_id: PRODUCT,
    item_id: itemId,
    qty_milli: qty,
    applies_to: applies,
  });
  const tables = () => ({
    products: [{ id: PRODUCT, org_id: ORG }],
    recipe_lines: [existing(ITEM, 1000), existing(ITEM_B, 2000), existing(ITEM_C, 500, "takeout"), { ...existing(ITEM, 7), product_id: u(31) }],
  });

  it("reemplaza con inserciones primero, luego cambios y al final borrados; lo igual no se toca", async () => {
    const { db, ctx } = setup({ tables: tables() });
    const r = await saveRecipe(ctx, {
      scope: "product",
      productId: PRODUCT,
      lines: [line(ITEM, 1500), line(ITEM_C, 500, "takeout"), line(ITEM_D, 100)],
    });
    expect(r).toEqual({ ok: true, data: null });
    expect(db.writes.map((w) => `${w.op}:${w.table}`)).toEqual(["insert:recipe_lines", "update:recipe_lines", "delete:recipe_lines"]);
    expect(db.writes[0].payload).toEqual([{ org_id: ORG, product_id: PRODUCT, item_id: ITEM_D, qty_milli: 100, applies_to: "all" }]);
    expect(db.writes[1]).toMatchObject({
      payload: { qty_milli: 1500 },
      where: { org_id: ORG, product_id: PRODUCT, item_id: ITEM, applies_to: "all" },
    });
    expect(db.writes[2].where).toMatchObject({ org_id: ORG, product_id: PRODUCT, applies_to: "all", item_id: [ITEM_B] });
    const mine = db.tables.recipe_lines.filter((x) => x.product_id === PRODUCT);
    expect(mine.map((x) => `${x.item_id}/${x.applies_to}/${x.qty_milli}`).sort()).toEqual(
      [`${ITEM}/all/1500`, `${ITEM_C}/takeout/500`, `${ITEM_D}/all/100`].sort(),
    );
    // otro producto: intacto
    expect(db.tables.recipe_lines.find((x) => x.product_id === u(31))?.qty_milli).toBe(7);
  });

  it("lista vacía borra la receta del producto (y solo la de ese producto)", async () => {
    const { db, ctx } = setup({ tables: tables() });
    expect(await saveRecipe(ctx, { scope: "product", productId: PRODUCT, lines: [] })).toEqual({ ok: true, data: null });
    expect(db.tables.recipe_lines.map((x) => x.product_id)).toEqual([u(31)]);
  });

  it("si la inserción falla no se borra ni se cambia nada (la receta vieja sigue entera)", async () => {
    const { db, ctx } = setup({
      tables: tables(),
      fail: [{ table: "recipe_lines", op: "insert", error: { code: "23503", message: "secreto" } }],
    });
    const r = await saveRecipe(ctx, { scope: "product", productId: PRODUCT, lines: [line(u(99), 100)] });
    cleanFail(r, "invalid");
    expect(db.writes.map((w) => w.op)).toEqual(["insert"]);
    expect(db.tables.recipe_lines).toHaveLength(4);
  });

  it("producto inexistente o de otro negocio: not_found sin escribir", async () => {
    const { db, ctx } = setup({ tables: { ...tables(), products: [{ id: PRODUCT, org_id: OTHER_ORG }] } });
    expect(await saveRecipe(ctx, { scope: "product", productId: PRODUCT, lines: [line(ITEM, 1000)] })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(db.writes).toHaveLength(0);
  });

  it("factores de porción por grupo: inserta, cambia y borra; sin `portions` no los toca", async () => {
    const { db, ctx } = setup({
      tables: {
        ...tables(),
        product_portion: [
          { org_id: ORG, product_id: PRODUCT, group_id: GROUP, factor_bps: 10000 },
          { org_id: ORG, product_id: PRODUCT, group_id: GROUP_2, factor_bps: 5000 },
        ],
      },
    });
    const same = [line(ITEM, 1000), line(ITEM_B, 2000), line(ITEM_C, 500, "takeout")];
    expect(await saveRecipe(ctx, { scope: "product", productId: PRODUCT, lines: same })).toEqual({ ok: true, data: null });
    expect(db.writes.filter((w) => w.table === "product_portion")).toHaveLength(0);

    const r = await saveRecipe(ctx, {
      scope: "product",
      productId: PRODUCT,
      lines: same,
      portions: [{ groupId: GROUP, factorBps: 15000 }, { groupId: u(52), factorBps: 5000 }],
    });
    expect(r).toEqual({ ok: true, data: null });
    expect(
      db.tables.product_portion.map((p) => `${p.group_id}:${p.factor_bps}`).sort(),
    ).toEqual([`${GROUP}:15000`, `${u(52)}:5000`].sort());
  });

  const bad: [string, Record<string, unknown>][] = [
    ["cantidad cero", { lines: [line(ITEM, 0)] }],
    ["cantidad negativa", { lines: [line(ITEM, -5)] }],
    ["cantidad decimal", { lines: [line(ITEM, 1.5)] }],
    ["cantidad mayor al tope", { lines: [line(ITEM, 1_000_000_001)] }],
    ["cantidad en texto", { lines: [{ itemId: ITEM, qtyMilli: "1000", appliesTo: "all" }] }],
    ["applies_to inválido", { lines: [line(ITEM, 1000, "delivery" as AppliesTo)] }],
    ["applies_to ausente", { lines: [{ itemId: ITEM, qtyMilli: 1000 }] }],
    ["insumo que no es uuid", { lines: [line("x", 1000)] }],
    ["insumo repetido con el mismo applies_to", { lines: [line(ITEM, 1000), line(ITEM, 2000)] }],
    ["más de 200 renglones", { lines: Array.from({ length: 201 }, (_, i) => line(u(1000 + i), 1000)) }],
    ["renglones que no son lista", { lines: "x" }],
    ["factor de porción menor a 1000", { portions: [{ groupId: GROUP, factorBps: 999 }] }],
    ["factor de porción mayor a 100000", { portions: [{ groupId: GROUP, factorBps: 100001 }] }],
    ["factor de porción decimal", { portions: [{ groupId: GROUP, factorBps: 10000.5 }] }],
    ["grupo repetido en las porciones", { portions: [{ groupId: GROUP, factorBps: 10000 }, { groupId: GROUP, factorBps: 5000 }] }],
    ["grupo que no es uuid", { portions: [{ groupId: "x", factorBps: 10000 }] }],
    ["producto que no es uuid", { productId: "x" }],
  ];
  it.each(bad)("rechaza %s sin escribir", async (_n, patch) => {
    const { db, ctx } = setup({ tables: tables() });
    const r = await saveRecipe(ctx, { scope: "product", productId: PRODUCT, lines: [line(ITEM, 1000)], ...patch } as never);
    expect(r).toEqual({ ok: false, error: "invalid" });
    expect(db.writes).toHaveLength(0);
  });

  it("el mismo insumo con distinto applies_to es válido (mesa y llevar)", async () => {
    const { db, ctx } = setup({ tables: tables() });
    const r = await saveRecipe(ctx, {
      scope: "product",
      productId: PRODUCT,
      lines: [line(ITEM, 1000), line(ITEM, 1000, "takeout")],
    });
    expect(r.ok).toBe(true);
    expect(db.tables.recipe_lines.filter((x) => x.item_id === ITEM && x.product_id === PRODUCT)).toHaveLength(2);
  });
});

describe("saveRecipe: consumo de una opción y reemplazo por producto", () => {
  it("consumo de la opción: reemplazo completo de sus filas", async () => {
    const { db, ctx } = setup({
      tables: {
        modifiers: [{ id: MODIFIER, org_id: ORG }],
        modifier_consumption: [
          { org_id: ORG, modifier_id: MODIFIER, item_id: ITEM, qty_milli: 90000 },
          { org_id: ORG, modifier_id: MODIFIER, item_id: ITEM_B, qty_milli: 3000 },
          { org_id: ORG, modifier_id: u(41), item_id: ITEM, qty_milli: 1 },
        ],
      },
    });
    const input: RecipeInput = {
      scope: "option",
      modifierId: MODIFIER,
      lines: [{ itemId: ITEM, qtyMilli: 100000 }, { itemId: ITEM_C, qtyMilli: 500 }],
    };
    expect(await saveRecipe(ctx, input)).toEqual({ ok: true, data: null });
    expect(db.writes.map((w) => `${w.op}:${w.table}`)).toEqual([
      "insert:modifier_consumption",
      "update:modifier_consumption",
      "delete:modifier_consumption",
    ]);
    expect(
      db.tables.modifier_consumption.map((x) => `${x.modifier_id}/${x.item_id}/${x.qty_milli}`).sort(),
    ).toEqual([`${MODIFIER}/${ITEM}/100000`, `${MODIFIER}/${ITEM_C}/500`, `${u(41)}/${ITEM}/1`].sort());
  });

  it("opción inexistente: not_found; cantidades inválidas o insumo repetido: invalid", async () => {
    const { db, ctx } = setup({ tables: { modifiers: [{ id: MODIFIER, org_id: OTHER_ORG }] } });
    expect(await saveRecipe(ctx, { scope: "option", modifierId: MODIFIER, lines: [{ itemId: ITEM, qtyMilli: 1000 }] })).toEqual({
      ok: false,
      error: "not_found",
    });
    for (const lines of [
      [{ itemId: ITEM, qtyMilli: 0 }],
      [{ itemId: ITEM, qtyMilli: -1 }],
      [{ itemId: ITEM, qtyMilli: 1000 }, { itemId: ITEM, qtyMilli: 1000 }],
      [{ itemId: "x", qtyMilli: 1000 }],
    ]) {
      expect(await saveRecipe(ctx, { scope: "option", modifierId: MODIFIER, lines } as never)).toEqual({ ok: false, error: "invalid" });
    }
    expect(db.writes).toHaveLength(0);
  });

  it("reemplazo por (producto, opción): reemplaza solo esas filas", async () => {
    const { db, ctx } = setup({
      tables: {
        products: [{ id: PRODUCT, org_id: ORG }],
        modifiers: [{ id: MODIFIER, org_id: ORG }],
        modifier_product_override: [
          { org_id: ORG, product_id: PRODUCT, modifier_id: MODIFIER, item_id: ITEM, qty_milli: 50000 },
          { org_id: ORG, product_id: PRODUCT, modifier_id: u(41), item_id: ITEM, qty_milli: 1 },
        ],
      },
    });
    const r = await saveRecipe(ctx, {
      scope: "override",
      productId: PRODUCT,
      modifierId: MODIFIER,
      lines: [{ itemId: ITEM_B, qtyMilli: 70000 }],
    });
    expect(r).toEqual({ ok: true, data: null });
    expect(
      db.tables.modifier_product_override.map((x) => `${x.modifier_id}/${x.item_id}/${x.qty_milli}`).sort(),
    ).toEqual([`${MODIFIER}/${ITEM_B}/70000`, `${u(41)}/${ITEM}/1`].sort());
  });

  it("alcance desconocido o cuerpo que no es objeto: invalid", async () => {
    const { db, ctx } = setup();
    for (const input of [null, "x", 5, {}, { scope: "otro" }, { scope: "product" }, []]) {
      expect(await saveRecipe(ctx, input as never)).toEqual({ ok: false, error: "invalid" });
    }
    expect(db.writes).toHaveLength(0);
  });
});

// ------------------------------------------------------------------------ metas

describe("saveTargets", () => {
  const P1 = u(31);
  const P2 = u(32);
  const P3 = u(33);

  it("sin fila de ajustes la crea; con fila la actualiza", async () => {
    const { db, ctx } = setup();
    expect(await saveTargets(ctx, { generalBps: 3500, riseAlertBps: 1000, byProduct: {} })).toEqual({ ok: true, data: null });
    expect(db.writes[0]).toMatchObject({
      op: "insert",
      table: "inventory_settings",
      payload: { org_id: ORG, target_cost_bps: 3500, rise_alert_bps: 1000 },
    });
    expect(await saveTargets(ctx, { generalBps: null, riseAlertBps: 500, byProduct: {} })).toEqual({ ok: true, data: null });
    expect(db.writes[1]).toMatchObject({
      op: "update",
      table: "inventory_settings",
      payload: { target_cost_bps: null, rise_alert_bps: 500 },
      where: { org_id: ORG },
    });
    expect(db.tables.inventory_settings).toEqual([{ org_id: ORG, target_cost_bps: null, rise_alert_bps: 500 }]);
  });

  it("dos guardados a la vez: si la inserción choca (23505) se actualiza", async () => {
    const { db, ctx } = setup({
      fail: [{ table: "inventory_settings", op: "insert", error: { code: "23505" }, times: 1 }],
    });
    expect(await saveTargets(ctx, { generalBps: 3000, riseAlertBps: 1000, byProduct: {} })).toEqual({ ok: true, data: null });
    expect(db.writes.map((w) => w.op)).toEqual(["insert", "update"]);
  });

  it("metas por producto: null borra, número cambia o crea, lo no mencionado queda", async () => {
    const { db, ctx } = setup({
      tables: {
        inventory_product_targets: [
          { org_id: ORG, product_id: P1, target_cost_bps: 3000 },
          { org_id: ORG, product_id: P2, target_cost_bps: 4000 },
          { org_id: ORG, product_id: u(34), target_cost_bps: 2000 },
        ],
      },
    });
    const r = await saveTargets(ctx, { generalBps: 3500, riseAlertBps: 1000, byProduct: { [P1]: 3500, [P2]: null, [P3]: 2500 } });
    expect(r).toEqual({ ok: true, data: null });
    expect(
      db.tables.inventory_product_targets.map((t) => `${t.product_id}:${t.target_cost_bps}`).sort(),
    ).toEqual([`${P1}:3500`, `${P3}:2500`, `${u(34)}:2000`].sort());
  });

  it("un producto que no es del negocio (llave foránea) es invalid", async () => {
    const { ctx } = setup({ fail: [{ table: "inventory_product_targets", op: "insert", error: { code: "23503", message: "secreto" } }] });
    cleanFail(await saveTargets(ctx, { generalBps: null, riseAlertBps: 1000, byProduct: { [P1]: 3000 } }), "invalid");
  });

  const bad: [string, unknown][] = [
    ["meta general cero", { generalBps: 0, riseAlertBps: 1000, byProduct: {} }],
    ["meta general mayor a 10000", { generalBps: 10001, riseAlertBps: 1000, byProduct: {} }],
    ["meta general decimal", { generalBps: 35.5, riseAlertBps: 1000, byProduct: {} }],
    ["meta general en texto", { generalBps: "3500", riseAlertBps: 1000, byProduct: {} }],
    ["alerta de alza nula", { generalBps: null, riseAlertBps: null, byProduct: {} }],
    ["alerta de alza cero", { generalBps: null, riseAlertBps: 0, byProduct: {} }],
    ["alerta de alza mayor a 10000", { generalBps: null, riseAlertBps: 10001, byProduct: {} }],
    ["producto que no es uuid", { generalBps: null, riseAlertBps: 1000, byProduct: { x: 3000 } }],
    ["meta de producto cero", { generalBps: null, riseAlertBps: 1000, byProduct: { [P1]: 0 } }],
    ["meta de producto mayor a 10000", { generalBps: null, riseAlertBps: 1000, byProduct: { [P1]: 10001 } }],
    ["por producto que no es objeto", { generalBps: null, riseAlertBps: 1000, byProduct: [] }],
    ["cuerpo que no es objeto", null],
  ];
  it.each(bad)("rechaza %s sin escribir", async (_n, input) => {
    const { db, ctx } = setup();
    expect(await saveTargets(ctx, input as never)).toEqual({ ok: false, error: "invalid" });
    expect(db.writes).toHaveLength(0);
  });
});

// -------------------------------------------------------------- loadCostingData

describe("loadCostingData", () => {
  const tables = (): Record<string, Row[]> => ({
    products: [
      { id: PRODUCT, org_id: ORG, category_id: u(80), tax_id: u(81), name: "Quesarina", base_price_cents: 0, active: true, sort_order: 1 },
      { id: u(31), org_id: OTHER_ORG, category_id: u(80), tax_id: u(81), name: "Ajeno", base_price_cents: 100, active: true, sort_order: 1 },
    ],
    taxes: [{ id: u(81), org_id: ORG, rate_bps: 1600, kind: "rate" }],
    modifier_groups: [{ id: GROUP, org_id: ORG, name: "Guisado", min_select: 1, max_select: 1, sort_order: 0, active: true }],
    modifier_sections: [{ id: u(90), org_id: ORG, group_id: GROUP, name: "Verde", sort_order: 0 }],
    modifiers: [{ id: MODIFIER, org_id: ORG, group_id: GROUP, section_id: u(90), name: "Nopales", price_cents: 0, sort_order: 0, active: true }],
    product_modifier_groups: [{ org_id: ORG, product_id: PRODUCT, group_id: GROUP, sort_order: 0 }],
    section_prices: [{ org_id: ORG, product_id: PRODUCT, group_id: GROUP, section_id: u(90), price_cents: 4000 }],
    inventory_items: [item(ITEM, { yield_bps: 8000 })],
    inventory_costs: [{ org_id: ORG, branch_id: BRANCH, item_id: ITEM, last_cost_cc: 320, updated_at: "t" }],
    inventory_price_log: [{ id: u(95), org_id: ORG, branch_id: BRANCH, item_id: ITEM, cost_cc: 320, prev_cost_cc: null, created_at: "t" }],
    recipe_lines: [{ org_id: ORG, product_id: PRODUCT, item_id: ITEM, qty_milli: 80000, applies_to: "all" }],
    modifier_consumption: [{ org_id: ORG, modifier_id: MODIFIER, item_id: ITEM, qty_milli: 90000 }],
    product_portion: [],
    modifier_product_override: [],
    inventory_settings: [{ org_id: ORG, target_cost_bps: 3500, rise_alert_bps: 1000 }],
    inventory_product_targets: [{ org_id: ORG, product_id: PRODUCT, target_cost_bps: 3000 }],
  });

  it("arma productos con su IVA, opciones, precios por sección, costos, recetas y metas", async () => {
    const { ctx } = setup({ tables: tables() });
    const r = await loadCostingData(ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.products).toEqual([
      { id: PRODUCT, name: "Quesarina", categoryId: u(80), active: true, basePriceCents: 0, taxBps: 1600 },
    ]);
    expect(r.data.groups).toEqual([{ id: GROUP, name: "Guisado", minSelect: 1, maxSelect: 1, sortOrder: 0, active: true }]);
    expect(r.data.sections).toEqual([{ id: u(90), groupId: GROUP, name: "Verde", sortOrder: 0 }]);
    expect(r.data.modifiers).toEqual([
      { id: MODIFIER, groupId: GROUP, sectionId: u(90), name: "Nopales", priceCents: 0, sortOrder: 0, active: true },
    ]);
    expect(r.data.productGroups).toEqual([{ productId: PRODUCT, groupId: GROUP, sortOrder: 0 }]);
    expect(r.data.sectionPrices).toEqual([{ productId: PRODUCT, groupId: GROUP, sectionId: u(90), priceCents: 4000 }]);
    expect(r.data.items).toHaveLength(1);
    expect(r.data.items[0]).toMatchObject({ id: ITEM, yieldBps: 8000, lastCostCc: 320, prevCostCc: null });
    expect(r.data.recipes.lines).toEqual([{ productId: PRODUCT, itemId: ITEM, qtyMilli: 80000, appliesTo: "all" }]);
    expect(r.data.recipes.consumption).toEqual([{ modifierId: MODIFIER, itemId: ITEM, qtyMilli: 90000 }]);
    expect(r.data.settings).toEqual({ targetCostBps: 3500, riseAlertBps: 1000 });
    expect(r.data.productTargets).toEqual([{ productId: PRODUCT, targetCostBps: 3000 }]);
  });

  it("un producto con un impuesto que no aparece cuenta con 0 % (y exento también)", async () => {
    const t = tables();
    t.taxes = [];
    const { ctx } = setup({ tables: t });
    const r = await loadCostingData(ctx);
    expect(r.ok && r.data.products[0].taxBps).toBe(0);
  });

  it("sin sucursal: costos vacíos, el resto sale", async () => {
    const { ctx } = setup({ tables: tables() }, null);
    const r = await loadCostingData(ctx);
    expect(r.ok && r.data.items[0].lastCostCc).toBeNull();
    expect(r.ok && r.data.products).toHaveLength(1);
  });

  it("cualquier lectura que falle da error cerrado", async () => {
    for (const table of ["products", "taxes", "section_prices", "modifiers", "inventory_settings", "inventory_product_targets"]) {
      const { ctx } = setup({ tables: tables(), fail: [{ table, op: "select", error: { code: "XX000", message: "secreto" } }] });
      cleanFail(await loadCostingData(ctx), "failed");
    }
  });
});
