// Tipos del servicio de inventario (Etapa 1: costeo). Sin imports de servidor: los usan el
// servicio, el contexto, las acciones, las pantallas y el seed.
//
// Convenciones (spec §4.7): cantidades en MILÉSIMAS de la unidad base (`*Milli`, 1 g = 1000),
// costos en CENTÉSIMAS DE CENTAVO por unidad base (`*Cc`), factores y metas en puntos base
// (`*Bps`, 10000 = 100 %). Todo en camelCase; las filas de la base se traducen en el servicio.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { WasteReason } from "./stock";
import type { BaseUnit } from "./units";

export type { BaseUnit } from "./units";

/** Contexto de una petición: el cliente de la sesión (el RLS sigue activo), el negocio y la sucursal. */
export type InvCtx = {
  db: SupabaseClient;
  orgId: string;
  /** Sucursal de los costos; null si no hay una elegible (las pantallas muestran estado vacío). */
  branchId: string | null;
};

/** Llaves cerradas: nunca texto de la base. */
export type InvError = "unauthenticated" | "forbidden" | "invalid" | "not_found" | "conflict" | "failed";
export type InvResult<T> = { ok: true; data: T } | { ok: false; error: InvError };

export type ItemKind = "raw" | "prepared";
export type AppliesTo = "all" | "dine_in" | "takeout";
export type PriceSource = "quote" | "purchase";

// -------------------------------------------------------------------- insumos

/**
 * Alta o edición de un insumo. Sin `id`: alta con uuid generado por el servidor. Con `id`: edición
 * si existe en el negocio; si no existe es un alta con ese uuid (el cliente puede mandar el suyo,
 * así reintentar un guardado no duplica).
 */
export type ItemInput = {
  id?: string | null;
  name: string;
  baseUnit: BaseUnit;
  /** Presentación de compra ("kg", "caja de 24", "litro"). */
  purchaseLabel: string;
  /** Unidades base que trae una presentación (kg = 1000 g). */
  purchaseFactor: number;
  kind?: ItemKind;
  /** Rendimiento 1..100000 (8000 = de 1 kg crudo salen 0.8 kg útiles); null = sin merma. */
  yieldBps?: number | null;
};

export type ItemRow = {
  id: string;
  name: string;
  baseUnit: BaseUnit;
  purchaseLabel: string;
  purchaseFactor: number;
  kind: ItemKind;
  yieldBps: number | null;
  active: boolean;
  /** Último costo por unidad base en la sucursal del contexto; null = sin cotizar ("costo incompleto"). */
  lastCostCc: number | null;
  /** Costo de la cotización anterior a la última (null si es la primera). */
  prevCostCc: number | null;
  /** Variación de la última cotización contra la anterior, en bps (half-up); null sin anterior. */
  changedBps: number | null;
  /** Cuándo se cotizó por última vez (ISO); null sin cotización. */
  quotedAt: string | null;
};

export type QuoteInput = {
  itemId: string;
  /** Lo que costó la compra o cotización, en centavos totales (entero > 0). */
  purchaseCostCents: number;
  /** Cuántas presentaciones se compraron, como texto: "1", "1.5" (hasta 3 decimales). */
  purchaseQty: string;
  source: PriceSource;
  note?: string | null;
  /** Idempotencia: reintentar con el mismo id devuelve lo mismo sin escribir otra vez. */
  requestId: string;
};

export type QuoteResult = { costCc: number; prevCostCc: number | null; changedBps: number | null };

export type PriceLogRow = {
  id: string;
  costCc: number;
  prevCostCc: number | null;
  changedBps: number | null;
  source: PriceSource;
  note: string | null;
  createdAt: string;
  /** Nombre de quien capturó el precio; null si no se pudo leer. */
  createdByName: string | null;
};

// -------------------------------------------------------------------- recetas

export type RecipeLineRow = { productId: string; itemId: string; qtyMilli: number; appliesTo: AppliesTo };
export type ConsumptionRow = { modifierId: string; itemId: string; qtyMilli: number };
export type PortionRow = { productId: string; groupId: string; factorBps: number };
export type OverrideRow = { productId: string; modifierId: string; itemId: string; qtyMilli: number };

export type RecipeData = {
  /** Receta base de cada producto (`recipe_lines`). */
  lines: RecipeLineRow[];
  /** Consumo de cada opción elegida (`modifier_consumption`). */
  consumption: ConsumptionRow[];
  /** Factor de porción por (producto, grupo); sin fila = 10000. */
  portions: PortionRow[];
  /** Para ese producto, el consumo de esa opción REEMPLAZA al de `consumption` (sin factor). */
  overrides: OverrideRow[];
};

export type RecipeLineInput = { itemId: string; qtyMilli: number; appliesTo: AppliesTo };
export type ConsumptionLineInput = { itemId: string; qtyMilli: number };
export type PortionInput = { groupId: string; factorBps: number };

/**
 * Reemplazo completo de las filas de UN producto, UNA opción o UN reemplazo (producto × opción).
 * Lo que no viene en `lines` se borra; `portions` ausente deja los factores de porción como están
 * (con `[]` se borran todos).
 */
export type RecipeInput =
  | { scope: "product"; productId: string; lines: RecipeLineInput[]; portions?: PortionInput[] }
  | { scope: "option"; modifierId: string; lines: ConsumptionLineInput[] }
  | { scope: "override"; productId: string; modifierId: string; lines: ConsumptionLineInput[] };

// ---------------------------------------------------------------------- metas

export type InventorySettings = {
  /** Meta general: costo máximo % del precio sin IVA; null = sin meta (sin semáforo). */
  targetCostBps: number | null;
  /** Umbral de alerta de alza de un insumo (por omisión 1000 = 10 %). */
  riseAlertBps: number;
};

export type TargetsInput = {
  generalBps: number | null;
  riseAlertBps: number;
  /** Meta por producto: número la fija, null la quita; los productos que no aparecen quedan igual. */
  byProduct: Record<string, number | null>;
};

// ------------------------------------------------------------ datos del costeo

export type CostingProduct = {
  id: string;
  name: string;
  categoryId: string;
  active: boolean;
  /** Precio base IVA incluido; 0 en los platillos cuyo precio sale de la sección del guisado. */
  basePriceCents: number;
  /** IVA del producto en bps (exento = 0). */
  taxBps: number;
};
export type CostingGroup = {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  sortOrder: number;
  active: boolean;
};
export type CostingSection = { id: string; groupId: string; name: string; sortOrder: number };
export type CostingModifier = {
  id: string;
  groupId: string;
  /** Sin sección (complementos) el precio es `priceCents`; con sección sale de `sectionPrices`. */
  sectionId: string | null;
  name: string;
  priceCents: number;
  sortOrder: number;
  active: boolean;
};
export type ProductGroupLink = { productId: string; groupId: string; sortOrder: number };
export type SectionPriceRow = { productId: string; groupId: string; sectionId: string; priceCents: number };
export type ProductTargetRow = { productId: string; targetCostBps: number };

/** Todo lo que necesita la pantalla de costos y márgenes, en una sola lectura. */
export type CostingData = {
  products: CostingProduct[];
  groups: CostingGroup[];
  sections: CostingSection[];
  modifiers: CostingModifier[];
  productGroups: ProductGroupLink[];
  sectionPrices: SectionPriceRow[];
  /** Insumos con su último costo en la sucursal del contexto (null = sin costo). */
  items: ItemRow[];
  recipes: RecipeData;
  settings: InventorySettings;
  productTargets: ProductTargetRow[];
};

// ------------------------------------------------------------ existencias (Etapa 2)

export type { WasteReason };

/** Existencia de un insumo en la sucursal del contexto (de la RPC `inventory_stock` + el insumo). */
export type StockRow = {
  itemId: string;
  name: string;
  baseUnit: BaseUnit;
  /** Existencia = último conteo + movimientos posteriores; puede ser negativa. */
  qtyMilli: number;
  avgCostCc: number | null;
  lastCostCc: number | null;
  minQtyMilli: number | null;
  parQtyMilli: number | null;
  /** Valor en cc (existencia × promedio); null sin costo. */
  valueCc: number | null;
  negative: boolean;
  low: boolean;
};

export type PurchaseLineInput = {
  itemId: string;
  /** Presentaciones compradas, como texto ("2", "1.5"); se convierte a unidad base con el factor del insumo. */
  purchaseQty: string;
  /** Lo que costó el renglón, en centavos totales (entero > 0). */
  totalCostCents: number;
};

export type PurchaseInput = {
  supplier?: string | null;
  reference?: string | null;
  lines: PurchaseLineInput[];
  requestId: string;
};

/** Una compra registrada (cabecera) para el historial de la pantalla "Compras". */
export type PurchaseRow = {
  id: string;
  supplier: string | null;
  reference: string | null;
  totalCents: number;
  /** Cuándo se registró (ISO). */
  createdAt: string;
};

export type WasteInput = {
  itemId: string;
  /** Cantidad en unidad base como texto ("250", "0.5"). */
  qty: string;
  reason: WasteReason;
  note?: string | null;
  requestId: string;
};

export type CountInput = {
  /** Cantidad contada en unidad base como texto; "0" vale (se acabó). */
  lines: { itemId: string; countedQty: string }[];
  requestId: string;
};

export type LevelsInput = { itemId: string; minQty: string | null; parQty: string | null };

export type ReverseInput = { orderItemId: string; reason: string; requestId: string };

export type ShoppingRow = { itemId: string; name: string; buyMilli: number; unitLabel: string };
