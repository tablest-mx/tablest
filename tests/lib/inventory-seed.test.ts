import { readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMPLEMENTO_USE,
  EJEMPLO,
  GUISADO_USE,
  ITEMS,
  PURCHASE_EXAMPLE,
  RECIPES,
  seedInventarioEjemplo,
  STOCK,
  stableUuid,
} from "../../scripts/seed/inventario.marykekas";
import { GUISADOS, COMPLEMENTOS, FOOD_PRODUCTS } from "../../scripts/seed/catalogo.marykekas";
import { memDb, type Row } from "./inventory-mem-db";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ORG = u(1);
const BRANCH = u(2);

/** Catálogo mínimo con los mismos nombres que el seed de Mary Kekas. */
function catalog(): Record<string, Row[]> {
  const guisadoG = u(100);
  const extraG = u(101);
  const compG = u(102);
  let n = 1000;
  const mods: Row[] = [];
  for (const names of Object.values(GUISADOS))
    for (const name of names) {
      mods.push({ id: u(n++), org_id: ORG, group_id: guisadoG, name });
      mods.push({ id: u(n++), org_id: ORG, group_id: extraG, name });
    }
  for (const name of COMPLEMENTOS) mods.push({ id: u(n++), org_id: ORG, group_id: compG, name });
  return {
    products: FOOD_PRODUCTS.map((p, i) => ({ id: u(200 + i), org_id: ORG, name: p.name })),
    modifier_groups: [
      { id: guisadoG, org_id: ORG, name: "Guisado" },
      { id: extraG, org_id: ORG, name: "Guisado extra" },
      { id: compG, org_id: ORG, name: "Complementos extra" },
    ],
    modifiers: mods,
  };
}

function setup() {
  const logged = new Set<string>();
  const seen = new Set<string>();
  const qty = new Map<string, number>();
  const levels = new Map<string, { min: number | null; par: number | null }>();
  const ref: { db?: ReturnType<typeof memDb> } = {};
  const db = memDb({
    tables: catalog(),
    rpc: {
      // Existencias (Etapa 2): estado mínimo en memoria, idempotente por request_id.
      inventory_stock: () => ({
        data: (ref.db!.tables.inventory_items ?? []).map((i) => ({
          item_id: i.id,
          qty_milli: qty.get(String(i.id)) ?? 0,
          min_qty_milli: levels.get(String(i.id))?.min ?? null,
          par_qty_milli: levels.get(String(i.id))?.par ?? null,
        })),
      }),
      inventory_record_count: (a) => {
        if (seen.has(String(a.p_request_id))) return { data: null };
        seen.add(String(a.p_request_id));
        for (const l of a.p_lines as { item_id: string; counted_qty_milli: number }[]) qty.set(l.item_id, l.counted_qty_milli);
        return { data: null };
      },
      inventory_record_purchase: (a) => {
        if (!seen.has(String(a.p_request_id))) {
          seen.add(String(a.p_request_id));
          for (const l of a.p_lines as { item_id: string; qty_milli: number }[]) qty.set(l.item_id, (qty.get(l.item_id) ?? 0) + l.qty_milli);
          ref.db!.tables.inventory_purchases ??= [];
          ref.db!.tables.inventory_purchases.push({
            id: String(a.p_request_id),
            total_cents: 1,
            created_at: "2026-01-01T00:00:00Z",
            supplier: a.p_supplier,
            reference: a.p_reference,
          });
        }
        return { data: { purchase_id: String(a.p_request_id) } };
      },
      inventory_set_levels: (a) => {
        levels.set(String(a.p_item), { min: a.p_min_milli as number | null, par: a.p_par_milli as number | null });
        return { data: null };
      },
      inventory_set_consume: (a) => {
        ref.db!.tables.inventory_branch_settings ??= [];
        ref.db!.tables.inventory_branch_settings.push({ org_id: ORG, branch_id: BRANCH, consume_enabled: a.p_enabled });
        return { data: null };
      },
      // Imita la RPC: idempotente por request_id, guarda el costo y el historial.
      inventory_quote_price: (a) => {
        const reqId = String(a.p_request_id);
        const cost = ref.db!.tables.inventory_costs?.find((c) => c.item_id === a.p_item);
        const prev = (cost?.last_cost_cc as number | undefined) ?? null;
        if (logged.has(reqId)) return { data: { cost_cc: cost?.last_cost_cc, prev_cost_cc: prev, changed_bps: null } };
        logged.add(reqId);
        db.tables.inventory_price_log ??= [];
        db.tables.inventory_price_log.push({ id: reqId, item_id: a.p_item, org_id: ORG, branch_id: BRANCH, prev_cost_cc: prev, created_at: String(logged.size).padStart(6, "0") });
        db.tables.inventory_costs ??= [];
        if (cost) cost.last_cost_cc = a.p_cost_cc;
        else db.tables.inventory_costs.push({ org_id: ORG, branch_id: BRANCH, item_id: a.p_item, last_cost_cc: a.p_cost_cc, updated_at: null });
        return { data: { cost_cc: a.p_cost_cc, prev_cost_cc: prev, changed_bps: null } };
      },
    },
  });
  ref.db = db;
  return db;
}

const snapshot = (db: ReturnType<typeof memDb>) => JSON.stringify(db.tables);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("seed de ejemplo de inventario", () => {
  it("carga insumos, recetas, consumos y metas con nombres de ejemplo", async () => {
    const db = setup();
    const r = await seedInventarioEjemplo(db as unknown as SupabaseClient, ORG, BRANCH);
    expect(r.items).toBe(ITEMS.length);
    expect(ITEMS.length).toBeGreaterThanOrEqual(20);
    expect(db.tables.inventory_items).toHaveLength(ITEMS.length);
    expect(db.tables.inventory_items.every((i) => String(i.name).endsWith(EJEMPLO))).toBe(true);
    expect(db.tables.inventory_costs).toHaveLength(ITEMS.length);
    expect(r.recipes).toBe(Object.keys(RECIPES).length);
    expect(db.tables.product_portion).toHaveLength(4); // pambazo y huarache × guisado y extra, a 150 %
    expect(db.tables.product_portion.every((p) => p.factor_bps === 15000)).toBe(true);
    // 15 guisados + 15 extras + 5 complementos
    expect(r.options).toBe(Object.keys(GUISADO_USE).length * 2 + Object.keys(COMPLEMENTO_USE).length);
    expect(r.options).toBe(35);
    expect(new Set(db.tables.modifier_consumption.map((c) => c.modifier_id)).size).toBe(35);
    expect(db.tables.inventory_settings[0]).toMatchObject({ target_cost_bps: 4500 });
  });

  it("es idempotente: una segunda corrida no cambia nada", async () => {
    const db = setup();
    const c = db as unknown as SupabaseClient;
    await seedInventarioEjemplo(c, ORG, BRANCH);
    const before = snapshot(db);
    const again = await seedInventarioEjemplo(c, ORG, BRANCH);
    expect(snapshot(db)).toBe(before);
    expect(again).toMatchObject({ quotes: 0, recipes: 0, options: 0, targets: false });
  });

  it("carga existencias de ejemplo: conteo inicial, compra, niveles y descuento activado", async () => {
    const db = setup();
    const r = await seedInventarioEjemplo(db as unknown as SupabaseClient, ORG, BRANCH);
    expect(r.stock).toBe(true);
    expect(Object.keys(STOCK).sort()).toEqual(ITEMS.map((i) => i.key).sort());
    expect(PURCHASE_EXAMPLE.every((l) => l.key in STOCK)).toBe(true);
    const names = db.rpcCalls.map((c) => c.name);
    expect(names.indexOf("inventory_record_count")).toBeLessThan(names.indexOf("inventory_record_purchase"));
    expect(names.filter((n) => n === "inventory_set_levels")).toHaveLength(ITEMS.length);
    expect(db.tables.inventory_branch_settings).toEqual([{ org_id: ORG, branch_id: BRANCH, consume_enabled: true }]);
    // El aguacate queda bajo su mínimo a propósito.
    expect(STOCK.aguacate.count).toBeLessThan(STOCK.aguacate.min);
  });

  it("no vuelve a cargar existencias ni a encender un descuento que alguien apagó", async () => {
    const db = setup();
    const c = db as unknown as SupabaseClient;
    await seedInventarioEjemplo(c, ORG, BRANCH);
    db.tables.inventory_branch_settings[0].consume_enabled = false;
    db.rpcCalls.length = 0;
    const again = await seedInventarioEjemplo(c, ORG, BRANCH);
    const names = db.rpcCalls.map((x) => x.name);
    expect(again.stock).toBe(false);
    expect(names).not.toContain("inventory_record_count");
    expect(names).not.toContain("inventory_record_purchase");
    expect(names).not.toContain("inventory_set_levels");
    expect(names).not.toContain("inventory_set_consume");
    expect(db.tables.inventory_branch_settings[0].consume_enabled).toBe(false);
  });

  it("no pisa una receta ya editada", async () => {
    const db = setup();
    const c = db as unknown as SupabaseClient;
    await seedInventarioEjemplo(c, ORG, BRANCH);
    const line = db.tables.recipe_lines[0];
    line.qty_milli = 1;
    await seedInventarioEjemplo(c, ORG, BRANCH);
    expect(db.tables.recipe_lines[0].qty_milli).toBe(1);
  });

  it("el id de cotización es determinista y con forma de uuid", () => {
    expect(stableUuid("a")).toBe(stableUuid("a"));
    expect(stableUuid("a")).not.toBe(stableUuid("b"));
    expect(stableUuid("a")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("cada guisado, extra y complemento del catálogo tiene consumo y cada insumo usado existe", () => {
    const keys = new Set(ITEMS.map((i) => i.key));
    expect(Object.keys(GUISADO_USE).sort()).toEqual(Object.values(GUISADOS).flat().sort());
    expect(Object.keys(COMPLEMENTO_USE).sort()).toEqual([...COMPLEMENTOS].sort());
    for (const uses of [...Object.values(GUISADO_USE), ...Object.values(COMPLEMENTO_USE), ...Object.values(RECIPES)])
      for (const [k] of uses) expect(keys.has(k), k).toBe(true);
  });
});

describe("el seed de producción no tiene ruta al de ejemplo", () => {
  const read = (f: string) => readFileSync(path.resolve(__dirname, "../../scripts/seed", f), "utf8");
  it("produccion.ts no importa ni menciona inventario.marykekas", () => {
    expect(read("produccion.ts")).not.toMatch(/inventario\.marykekas|seedInventarioEjemplo/);
  });
  it("produccion.ts nunca activa el descuento ni carga existencias", () => {
    expect(read("produccion.ts")).not.toMatch(/setConsume|inventory_set_consume|recordCount|recordPurchase|inventory_record/);
  });
  it("marykekas.ts (desarrollo) sí lo invoca", () => {
    expect(read("marykekas.ts")).toMatch(/seedInventarioEjemplo/);
  });
});
