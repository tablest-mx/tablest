/**
 * Datos de EJEMPLO de inventario (Etapa 1, costeo) para el negocio de prueba de Mary Kekas.
 *
 * SOLO DESARROLLO. Lo invoca únicamente `marykekas.ts` (el seed local); `produccion.ts` NUNCA lo
 * importa (lo vigila `tests/lib/inventory-seed.test.ts`). Todos los insumos llevan " (ejemplo)"
 * en el nombre y todo precio, gramaje, factor y meta de aquí es un SUPUESTO plausible, no un dato
 * de Mary Kekas: los reales se capturan en /inventario (ver docs/INVENTARIO.md).
 *
 * Usa el servicio de inventario (sin `server-only`) con la sesión del dueño de prueba: la cotización
 * de precio es una RPC que exige `inventory.manage` de una cuenta con correo. Es idempotente: insumos
 * por nombre; cotizaciones con `requestId` determinista (repetir
 * no escribe otra vez); recetas, consumos y metas solo se cargan si todavía no existen (nunca pisa
 * lo que alguien editó en la pantalla).
 *
 * Etapa 2 (existencias): conteo inicial y una compra de ejemplo (con `requestId` determinista y solo
 * si la sucursal aún no tiene existencias ni compras), mínimos y pares (solo a los insumos que no
 * tienen) y el descuento por venta ACTIVADO (solo si la sucursal nunca tuvo ajustes: si alguien lo
 * apagó, no se vuelve a encender). Activar el descuento es SOLO de desarrollo: en producción lo
 * enciende Mary cuando termine su conteo inicial y sus recetas reales.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import {
  listItems,
  listPurchases,
  loadRecipes,
  loadSettings,
  loadStock,
  quotePrice,
  recordCount,
  recordPurchase,
  saveItem,
  saveRecipe,
  saveTargets,
  setConsume,
  setLevels,
} from "../../src/lib/inventory/service";
import type { AppliesTo, BaseUnit, InvCtx, InvResult } from "../../src/lib/inventory/types";

export const EJEMPLO = " (ejemplo)";

type ItemDef = {
  key: string;
  name: string;
  unit: BaseUnit;
  label: string;
  /** Unidades base por presentación de compra. */
  factor: number;
  /** Precio ANTERIOR (centavos por presentación) y el de hoy: la diferencia da el "↑ x %". */
  oldCents: number;
  cents: number;
};

const def = (key: string, name: string, unit: BaseUnit, label: string, factor: number, oldCents: number, cents: number): ItemDef => ({
  key,
  name: `${name}${EJEMPLO}`,
  unit,
  label,
  factor,
  oldCents,
  cents,
});

/** ≈22 insumos de ejemplo. Precios en centavos MXN por presentación (supuestos). */
export const ITEMS: readonly ItemDef[] = [
  def("masa", "Masa de maíz", "g", "kg", 1000, 1800, 1800),
  def("tortilla", "Tortilla de maíz", "pza", "paquete de 30", 30, 4200, 4500),
  def("tostada", "Tostada", "pza", "paquete de 50", 50, 6500, 6500),
  def("pan", "Pan para pambazo", "pza", "bolsa de 10", 10, 6000, 6500),
  def("oaxaca", "Queso Oaxaca", "g", "kg", 1000, 13500, 14000),
  def("fresco", "Queso fresco", "g", "kg", 1000, 12000, 12000),
  def("frijol", "Frijol refrito", "g", "kg", 1000, 3200, 3200),
  def("nopales", "Nopales", "g", "kg", 1000, 2400, 3200),
  def("chorizo", "Chorizo", "g", "kg", 1000, 12000, 12500),
  def("aguacate", "Aguacate", "g", "kg", 1000, 7000, 8500),
  def("jitomate", "Jitomate", "g", "kg", 1000, 2800, 2600),
  def("crema", "Crema", "ml", "litro", 1000, 6500, 6500),
  def("lechuga", "Lechuga", "g", "pieza de 500 g", 500, 2200, 2200),
  def("aceite", "Aceite vegetal", "ml", "litro", 1000, 4200, 4200),
  def("res", "Carne de res", "g", "kg", 1000, 21000, 22000),
  def("puerco", "Carne de puerco", "g", "kg", 1000, 15000, 15000),
  def("pollo", "Pollo", "g", "kg", 1000, 8500, 8800),
  def("molida", "Carne molida", "g", "kg", 1000, 12000, 12000),
  def("champis", "Champiñones", "g", "kg", 1000, 8000, 8000),
  def("espinaca", "Espinacas", "g", "kg", 1000, 6000, 6000),
  def("papa", "Papa", "g", "kg", 1000, 2500, 2500),
  def("chicharron", "Chicharrón prensado", "g", "kg", 1000, 13000, 13000),
  def("rajas", "Rajas de chile poblano", "g", "kg", 1000, 5500, 5500),
  def("tomatillo", "Tomate verde", "g", "kg", 1000, 3000, 3000),
  def("empaque", "Empaque para llevar", "pza", "paquete de 50", 50, 15000, 15000),
];

const g = (n: number) => Math.round(n * 1000);

/** Gramos (o ml) del guisado por porción, por nombre de guisado. SUPUESTOS. */
export const GUISADO_USE: Record<string, [string, number][]> = {
  "Carne asada": [["res", 80]],
  "Champiñones": [["champis", 80]],
  Rajas: [["rajas", 70]],
  "Puerco asado": [["puerco", 80]],
  "Tinga de res": [["res", 70], ["jitomate", 20]],
  "Pollo asado": [["pollo", 80]],
  "Carne molida": [["molida", 80]],
  "Tinga de pollo": [["pollo", 70], ["jitomate", 20]],
  Quesillo: [["oaxaca", 60]],
  Espinacas: [["espinaca", 70]],
  Chorizo: [["chorizo", 60]],
  "Chicharrón prensado": [["chicharron", 50]],
  "Papa con chorizo": [["papa", 60], ["chorizo", 30]],
  "Chicharrón en salsa verde": [["chicharron", 50], ["tomatillo", 30]],
  Nopales: [["nopales", 90]],
};

/** El guisado extra lleva media porción del guisado (SUPUESTO, pendiente de confirmar con Mary). */
export const EXTRA_FACTOR = 0.5;

export const COMPLEMENTO_USE: Record<string, [string, number][]> = {
  Crema: [["crema", 30]],
  Lechuga: [["lechuga", 25]],
  "Queso fresco": [["fresco", 25]],
  Aguacate: [["aguacate", 40]],
  Jitomate: [["jitomate", 30]],
};

/** Receta base de cada platillo (sin el guisado, que se suma aparte). SUPUESTOS. */
export const RECIPES: Record<string, [string, number, AppliesTo][]> = {
  Quesarina: [["masa", 90, "all"], ["oaxaca", 40, "all"], ["aceite", 5, "all"], ["empaque", 1, "takeout"]],
  Tostada: [["tostada", 1, "all"], ["frijol", 40, "all"], ["lechuga", 15, "all"], ["crema", 15, "all"], ["fresco", 10, "all"], ["empaque", 1, "takeout"]],
  Pambazo: [["pan", 1, "all"], ["frijol", 30, "all"], ["lechuga", 20, "all"], ["crema", 20, "all"], ["fresco", 15, "all"], ["aceite", 15, "all"], ["empaque", 1, "takeout"]],
  Huarache: [["masa", 140, "all"], ["frijol", 40, "all"], ["lechuga", 20, "all"], ["crema", 20, "all"], ["fresco", 15, "all"], ["aceite", 10, "all"], ["empaque", 1, "takeout"]],
  Sope: [["masa", 80, "all"], ["frijol", 40, "all"], ["lechuga", 15, "all"], ["crema", 15, "all"], ["fresco", 10, "all"], ["aceite", 8, "all"], ["empaque", 1, "takeout"]],
  Quesadilla: [["tortilla", 1, "all"], ["oaxaca", 50, "all"], ["aceite", 8, "all"], ["empaque", 1, "takeout"]],
};

/** Pambazo y huarache llevan 1.5 veces el guisado y el extra (SUPUESTO, pendiente de confirmar). */
export const BIG_PRODUCTS = ["Pambazo", "Huarache"] as const;
export const BIG_FACTOR_BPS = 15000;

/**
 * Existencias de ejemplo por insumo, en unidad base: conteo inicial, mínimo y par. SUPUESTOS.
 * El aguacate y el empaque quedan bajo el mínimo a propósito (tarjeta del tablero y lista de compras).
 */
export const STOCK: Record<string, { count: number; min: number; par: number }> = {
  masa: { count: 6000, min: 3000, par: 12000 },
  tortilla: { count: 40, min: 30, par: 90 },
  tostada: { count: 60, min: 30, par: 100 },
  pan: { count: 20, min: 10, par: 30 },
  oaxaca: { count: 2500, min: 1500, par: 5000 },
  fresco: { count: 1500, min: 800, par: 3000 },
  frijol: { count: 4000, min: 2000, par: 8000 },
  nopales: { count: 3000, min: 1500, par: 5000 },
  chorizo: { count: 1800, min: 1000, par: 3000 },
  aguacate: { count: 400, min: 1500, par: 4000 },
  jitomate: { count: 3000, min: 1500, par: 5000 },
  crema: { count: 2000, min: 1000, par: 4000 },
  lechuga: { count: 1500, min: 750, par: 3000 },
  aceite: { count: 4000, min: 2000, par: 8000 },
  res: { count: 5000, min: 3000, par: 10000 },
  puerco: { count: 4000, min: 2000, par: 8000 },
  pollo: { count: 4000, min: 2000, par: 8000 },
  molida: { count: 3000, min: 1500, par: 6000 },
  champis: { count: 2000, min: 1000, par: 3000 },
  espinaca: { count: 1500, min: 800, par: 2500 },
  papa: { count: 5000, min: 2000, par: 8000 },
  chicharron: { count: 1500, min: 800, par: 3000 },
  rajas: { count: 2000, min: 1000, par: 4000 },
  tomatillo: { count: 1500, min: 800, par: 3000 },
  empaque: { count: 15, min: 30, par: 100 },
};

/** Compra de ejemplo (presentaciones, al precio de hoy de cada insumo) que sigue al conteo inicial. */
export const PURCHASE_EXAMPLE: { key: string; qty: number }[] = [
  { key: "masa", qty: 6 },
  { key: "res", qty: 3 },
  { key: "oaxaca", qty: 2 },
  { key: "tortilla", qty: 2 },
];

export const TARGETS = { generalBps: 4500, riseAlertBps: 1000, byProduct: { Huarache: 5000 } as Record<string, number> };

/** uuid determinista (versión 4 con variante) a partir de un texto: mismo texto, mismo id. */
export function stableUuid(text: string): string {
  const h = createHash("sha1").update(text).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface InventorySeedSummary {
  items: number;
  quotes: number;
  recipes: number;
  options: number;
  targets: boolean;
  /** Se cargaron el conteo inicial y la compra de ejemplo (los niveles y el descuento van aparte). */
  stock: boolean;
}

function need<T>(r: InvResult<T>, what: string): T {
  if (!r.ok) throw new Error(`inventario (ejemplo) ${what}: ${r.error}`);
  return r.data;
}

/**
 * Carga los datos de ejemplo del costeo. `db` es el cliente de servicio; `branchId` la sucursal
 * cuyos precios se cotizan. Debe correr DESPUÉS del catálogo (busca productos y opciones por nombre).
 */
export async function seedInventarioEjemplo(
  db: SupabaseClient,
  orgId: string,
  branchId: string,
  log: (m: string) => void = () => {},
): Promise<InventorySeedSummary> {
  const ctx: InvCtx = { db, orgId, branchId };

  // 1. Insumos (por nombre) y su historial: primero el precio anterior y luego el de hoy.
  const existing = new Map(need(await listItems(ctx), "insumos").map((i) => [i.name, i]));
  const itemId = new Map<string, string>();
  let quotes = 0;
  for (const it of ITEMS) {
    let row = existing.get(it.name);
    let id = row?.id;
    if (!id) {
      id = need(
        await saveItem(ctx, { name: it.name, baseUnit: it.unit, purchaseLabel: it.label, purchaseFactor: it.factor }),
        `insumo ${it.name}`,
      ).id;
    }
    itemId.set(it.key, id);
    row = existing.get(it.name);
    // Sin costo todavía: se cotiza. Con costo (corridas anteriores o capturas a mano) no se toca.
    if (row && row.lastCostCc !== null) continue;
    const steps = it.oldCents === it.cents ? [it.cents] : [it.oldCents, it.cents];
    for (const [n, cents] of steps.entries()) {
      need(
        await quotePrice(ctx, {
          itemId: id,
          purchaseCostCents: cents,
          purchaseQty: "1",
          source: "quote",
          note: "Precio de ejemplo",
          requestId: stableUuid(`${orgId}|${branchId}|${it.key}|${n}`),
        }),
        `cotización ${it.name}`,
      );
      quotes += 1;
    }
  }
  const iid = (key: string): string => {
    const v = itemId.get(key);
    if (!v) throw new Error(`inventario (ejemplo): falta el insumo ${key}`);
    return v;
  };

  // 2. Catálogo por nombre.
  const q = async <T>(table: string, cols: string): Promise<T[]> => {
    const r = await db.from(table).select(cols).eq("org_id", orgId);
    if (r.error) throw new Error(`inventario (ejemplo) ${table}: ${r.error.code ?? "error"}`);
    return (r.data ?? []) as T[];
  };
  const products = new Map((await q<{ id: string; name: string }>("products", "id, name")).map((p) => [p.name, p.id]));
  const groups = new Map((await q<{ id: string; name: string }>("modifier_groups", "id, name")).map((x) => [x.name, x.id]));
  const mods = new Map(
    (await q<{ id: string; group_id: string; name: string }>("modifiers", "id, group_id, name")).map((m) => [`${m.group_id}|${m.name}`, m.id]),
  );
  const groupOf = (name: string): string => {
    const v = groups.get(name);
    if (!v) throw new Error(`inventario (ejemplo): falta el grupo ${name}`);
    return v;
  };
  const guisadoG = groupOf("Guisado");
  const extraG = groupOf("Guisado extra");
  const compG = groupOf("Complementos extra");

  // 3. Recetas de los 6 platillos (solo si el platillo aún no tiene receta).
  const have = need(await loadRecipes(ctx), "recetas");
  const withRecipe = new Set([...have.lines.map((l) => l.productId), ...have.portions.map((p) => p.productId)]);
  let recipes = 0;
  for (const [name, lines] of Object.entries(RECIPES)) {
    const productId = products.get(name);
    if (!productId || withRecipe.has(productId)) continue;
    const big = (BIG_PRODUCTS as readonly string[]).includes(name);
    need(
      await saveRecipe(ctx, {
        scope: "product",
        productId,
        lines: lines.map(([k, qty, appliesTo]) => ({ itemId: iid(k), qtyMilli: g(qty), appliesTo })),
        portions: big
          ? [
              { groupId: guisadoG, factorBps: BIG_FACTOR_BPS },
              { groupId: extraG, factorBps: BIG_FACTOR_BPS },
            ]
          : undefined,
      }),
      `receta ${name}`,
    );
    recipes += 1;
  }

  // 4. Consumo de las opciones: 15 guisados, 15 extras (media porción) y 5 complementos.
  const withConsumption = new Set(have.consumption.map((c) => c.modifierId));
  let options = 0;
  const setOption = async (groupId: string, name: string, uses: [string, number][], factor: number) => {
    const modifierId = mods.get(`${groupId}|${name}`);
    if (!modifierId || withConsumption.has(modifierId)) return;
    need(
      await saveRecipe(ctx, {
        scope: "option",
        modifierId,
        lines: uses.map(([k, qty]) => ({ itemId: iid(k), qtyMilli: g(qty * factor) })),
      }),
      `consumo ${name}`,
    );
    options += 1;
  };
  for (const [name, uses] of Object.entries(GUISADO_USE)) {
    await setOption(guisadoG, name, uses, 1);
    await setOption(extraG, name, uses, EXTRA_FACTOR);
  }
  for (const [name, uses] of Object.entries(COMPLEMENTO_USE)) await setOption(compG, name, uses, 1);

  // 5. Metas de ejemplo (solo si todavía no hay meta general).
  const settings = need(await loadSettings(ctx), "ajustes");
  let targets = false;
  if (settings.targetCostBps === null) {
    const byProduct: Record<string, number> = {};
    for (const [name, bps] of Object.entries(TARGETS.byProduct)) {
      const id = products.get(name);
      if (id) byProduct[id] = bps;
    }
    need(await saveTargets(ctx, { generalBps: TARGETS.generalBps, riseAlertBps: TARGETS.riseAlertBps, byProduct }), "metas");
    targets = true;
  }

  // 6. Existencias (Etapa 2).
  const stock = await seedStock(ctx, iid);

  log(
    `  inventario (ejemplo): ${ITEMS.length} insumos, ${quotes} cotizaciones nuevas, ${recipes} recetas, ${options} opciones, metas ${targets ? "cargadas" : "ya existían"}, existencias ${stock ? "cargadas" : "ya existían"}`,
  );
  return { items: ITEMS.length, quotes, recipes, options, targets, stock };
}

/**
 * Conteo inicial + compra de ejemplo (solo si la sucursal no tiene existencias ni compras), mínimos
 * y pares (solo a quien no los tiene) y descuento por venta (solo si nunca hubo ajustes de la
 * sucursal). Devuelve si cargó el conteo y la compra.
 */
async function seedStock(ctx: InvCtx, iid: (key: string) => string): Promise<boolean> {
  const before = need(await loadStock(ctx), "existencias");
  const purchases = need(await listPurchases(ctx), "compras");
  const fresh = purchases.length === 0 && before.every((r) => r.qtyMilli === 0);
  const orgId = ctx.orgId;
  const branchId = ctx.branchId ?? "";

  if (fresh) {
    need(
      await recordCount(ctx, {
        lines: Object.entries(STOCK).map(([k, v]) => ({ itemId: iid(k), countedQty: String(v.count) })),
        requestId: stableUuid(`${orgId}|${branchId}|stock|count`),
      }),
      "conteo inicial",
    );
    const price = new Map(ITEMS.map((i) => [i.key, i.cents]));
    need(
      await recordPurchase(ctx, {
        supplier: "Proveedor de ejemplo",
        reference: "Compra de ejemplo",
        lines: PURCHASE_EXAMPLE.map((l) => ({
          itemId: iid(l.key),
          purchaseQty: String(l.qty),
          totalCostCents: (price.get(l.key) ?? 0) * l.qty,
        })),
        requestId: stableUuid(`${orgId}|${branchId}|stock|purchase`),
      }),
      "compra de ejemplo",
    );
  }

  const hasLevels = new Set(before.filter((r) => r.minQtyMilli !== null || r.parQtyMilli !== null).map((r) => r.itemId));
  for (const [k, v] of Object.entries(STOCK)) {
    const id = iid(k);
    if (hasLevels.has(id)) continue;
    need(await setLevels(ctx, { itemId: id, minQty: String(v.min), parQty: String(v.par) }), `niveles ${k}`);
  }

  // Solo si la sucursal nunca tuvo ajustes: si alguien apagó el descuento, no se vuelve a encender.
  const cfg = await ctx.db
    .from("inventory_branch_settings")
    .select("consume_enabled")
    .eq("org_id", orgId)
    .eq("branch_id", branchId)
    .maybeSingle();
  if (cfg.error) throw new Error("inventario (ejemplo) ajustes de sucursal");
  if (!cfg.data) need(await setConsume(ctx, true), "activar descuento por venta");

  return fresh;
}
