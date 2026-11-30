# Inventario — Etapa 2 (Existencias) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que el inventario sepa cuánto hay de cada insumo: descuenta lo vendido al enviar a cocina, registra compras, mermas y conteos, avisa de existencias bajas y propone la lista de compras, sin poder frenar jamás una venta.

**Architecture:** Migración `0054` (libro mayor inmutable `inventory_movements`, compras, ajustes de configuración, disparador de consumo en `order_items`, RPCs de compra/merma/conteo/reverso/existencias) + extensión de la librería pura y del servicio + pestañas nuevas "Existencias", "Compras" y "Conteos y mermas" en `/inventario`, y tarjeta de existencias bajas en el tablero.

**Tech Stack:** igual que la Etapa 1 (Next.js 16 App Router —leer `node_modules/next/dist/docs/`—, TS, Supabase/Postgres con RLS, next-intl es/en, Vitest con Supabase LOCAL).

**Spec:** `docs/superpowers/specs/2026-11-29-inventario-design.md` (§3, §4.2–4.5, §4.7; Etapa 2). Etapa 1 hecha: `supabase/migrations/0053_inventory_costing.sql`, `src/lib/inventory/*`, `src/app/inventario/*`, `docs/INVENTARIO.md`.

## Global Constraints

- Rama `inventario` (o una nueva `inventario-existencias` cortada de ella). Commits con `-c user.name="Luis Gutiérrez Aguilar" -c user.email="lrgahus@gmail.com"` y línea final `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. No tocar `.claude/` ni `Logo/`. No fusionar a `main` ni subir a GitHub ni tocar producción/Supabase remoto (solo con la orden "Fusiona a main"; la migración remota la aplica Luis).
- Siguiente migración: `0054_inventory_stock.sql` (la última existente es 0053). Una sola migración.
- Cantidades en **milésimas** (`*_milli`, `bigint`), costos en **centésimas de centavo por unidad base** (`*_cc`); cada movimiento guarda `cost_cc` exacto, redondeo solo al mostrar/reportar. Costo promedio ponderado solo lo actualizan las compras; las ventas lo leen y lo congelan.
- **Anti-meta absoluta:** el disparador de consumo NUNCA lanza excepción hacia `send_to_kitchen`/`pay_order`. Sin stock o sin receta no bloquea; existencia negativa permitida y visible. Las pruebas existentes `tests/db/orders_kitchen`, `orders_pay` y `kitchen_rounds` deben pasar **sin modificar**.
- El descuento por venta no corre en una sucursal hasta que se **active** (interruptor por sucursal) tras conteo inicial y recetas.
- Solo dueño y gerente con correo (permisos `inventory.view`/`inventory.manage` de 0053; helper `inventory_access`). Escritura de movimientos solo por RPC `security definer` con `_caller_membership`, `has_permission`, `_assert_branch_in_org`, `revoke ... from public, anon, authenticated; grant execute ... to authenticated`, y `request_id` idempotente (mismo id+mismos datos ⇒ mismo resultado; distintos ⇒ `conflict`).
- Libro mayor solo-inserción con guard (excepción de cascada de `orgs`, patrón 0028:186-190); FK de `order_item_id` sin RESTRICT. Existencia = último conteo + movimientos posteriores en orden de inserción (`recorded_at`/id), no por `occurred_at`.
- es.json/en.json con las mismas llaves; cada tarea de pantalla llena SOLO su propio objeto de textos. Errores con llaves cerradas; nunca texto de la base al navegador.
- Funciones públicas nuevas se agregan a `AUTHENTICATED_FUNCTIONS` en `tests/db/privileges.test.ts`; tablas con `org_id` entran a las pruebas de aislamiento.

## Review Focus

- Una excepción dentro del disparador (receta corrupta, insumo desactivado, costo nulo) no cancela el envío ni el cobro; queda en `inventory_failures`.
- Anulación o cancelación después de enviar NO devuelve stock (cuenta como merma por anulación); solo `inventory_reverse_item` manual, una vez por línea.
- Línea borrada antes de enviar o cuenta con líneas sin enviar canceladas: sin movimientos.
- Dos envíos simultáneos de cuentas con los mismos insumos no se bloquean entre sí ni producen deadlock (solo inserts).
- Compra con existencia ≤ 0 o sin compras previas: el promedio usa el costo de la compra; costo promedio nunca negativo ni nulo en movimientos.
- Conteo posterior a movimientos: la existencia = conteo + movimientos posteriores; un conteo "viejo" repetido (mismo `request_id`) no duplica.
- Cajero, mesero, cocina y cuentas PIN no leen existencias ni costos por RLS ni por RPC.
- Sucursal sin activar: ninguna venta genera movimientos.

---

### Task 1: Migración 0054 — libro mayor, compras, disparador y RPCs

**Files:**
- Create: `supabase/migrations/0054_inventory_stock.sql`, `tests/db/inventory_stock.test.ts`
- Modify: `tests/db/privileges.test.ts`, `tests/db/isolation.test.ts`, `tests/db/schema.test.ts` si enumera tablas, `docs/diagramas/base-de-datos.mmd`

**Interfaces (Produces):**
- Tablas: `inventory_movements(id, org_id, branch_id, item_id, kind, qty_delta_milli, unit_cost_cc, cost_cc, order_item_id, purchase_id, counted_qty_milli, reason, note, request_id, created_by, authorized_by, occurred_at, recorded_at)` con `kind in ('purchase','sale','waste','adjustment','count','reversal')`; `inventory_purchases(id, org_id, branch_id, supplier, reference, total_cents, request_id, created_by, created_at)`; `inventory_branch_settings(org_id, branch_id, consume_enabled bool default false, started_at)`; `inventory_failures(id, org_id, branch_id, order_item_id, message, created_at)`. Columnas nuevas en `inventory_costs`: `avg_cost_cc bigint`, `min_qty_milli bigint`, `par_qty_milli bigint`.
- RPC (todas `security definer`, devuelven `jsonb`): `inventory_record_purchase(p_org, p_branch, p_supplier, p_reference, p_lines jsonb /* [{item_id, qty_milli, cost_cents}] */, p_request_id)`, `inventory_record_waste(p_org, p_branch, p_item, p_qty_milli, p_reason /* se_quemo|se_cayo|caduco|sobro_guisado|error */, p_note, p_request_id)`, `inventory_record_count(p_org, p_branch, p_lines jsonb /* [{item_id, counted_qty_milli}] */, p_request_id)`, `inventory_reverse_item(p_org, p_order_item, p_reason, p_request_id)`, `inventory_set_consume(p_org, p_branch, p_enabled bool)`, `inventory_stock(p_org, p_branch)` → `[{item_id, qty_milli, avg_cost_cc, last_cost_cc, min_qty_milli, par_qty_milli, value_cc, negative, low}]`, `inventory_low_stock(p_org, p_branch)`, `inventory_set_levels(p_org, p_branch, p_item, p_min_milli, p_par_milli)`.
- Disparador `inventory_consume_on_send()` `AFTER UPDATE OF sent_at ON order_items ... WHEN (old.sent_at is null and new.sent_at is not null)`; por línea calcula consumo = `qty × (Σ recipe_lines aplicables [applies_to según orders.kind] + Σ opciones elegidas × factor de porción por grupo, con override reemplazando)`, insertando movimientos `sale` con `unit_cost_cc` = `avg_cost_cc` (o `last_cost_cc` si no hay promedio) y `cost_cc` exacto; solo si `consume_enabled`; sub-bloque con captura de `others` que escribe en `inventory_failures` (su propio sub-bloque, `raise warning` si también falla) y solo abre savepoint si el producto tiene receta.

- [ ] **Step 1: Pruebas rojas** (`tests/db/inventory_stock.test.ts`, con los helpers de `tests/db/helpers/orders.ts` `seedKitchenCatalog`): (a) con `consume_enabled=false` enviar una línea no crea movimientos; (b) activado: quesarina con guisado Nopales y extra Chorizo genera movimientos `sale` con cantidades de la fórmula (factor de porción solo a guisado/extra, override reemplaza, `applies_to` takeout/dine_in) y `cost_cc` exacto congelado; (c) `pay_order` con líneas sin enviar también consume, una sola vez por línea (reintento idempotente); (d) receta ausente ⇒ sin movimientos y el envío tiene éxito; (e) insumo con costo nulo / receta corrupta provoca falla capturada: el envío OK y fila en `inventory_failures`; (f) `void_item` y `cancel_order` posteriores no crean ni revierten movimientos; `remove_item` antes de enviar nada; (g) compra: promedio ponderado `(exist×prom + total_cc)/(exist+qty)` half-up, con existencia ≤0 usa el costo de la compra, actualiza `last_cost_cc` y `inventory_price_log`; (h) existencia = conteo + movimientos posteriores; merma y reverso (una vez por línea, 2º intento `conflict`); (i) idempotencia por `request_id` y `conflict` con datos distintos; (j) permisos: cajero/mesero/PIN `forbidden`, otro negocio `not_found`/vacío, guard solo-inserción (UPDATE/DELETE rechazados); (k) `inventory_low_stock` marca bajo mínimo; (l) las suites `orders_kitchen`, `orders_pay`, `kitchen_rounds` pasan sin cambios.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/db/inventory_stock.test.ts` (Supabase local activo; `npx supabase migration up` aplica 0054). Expected: FAIL.
- [ ] **Step 3: Escribir 0054** con cabecera de reglas en español (como 0053/0028/0043), RLS `inventory_access(org,'inventory.view')` para lectura, escritura solo por RPC, guards, y cubrir el costo exacto (`cost_cc = qty_milli × unit_cost_cc / 1000`, sin redondear) y el orden estable de bloqueos (solo inserts en ventas; la compra bloquea solo la fila de `inventory_costs`).
- [ ] **Step 4: Ver pasar y suite de base.** Run: `npx vitest run tests/db`. Expected: PASS completo.
- [ ] **Step 5: Commit** `feat(inventario): migración 0054 con libro mayor, compras, disparador de consumo y RPC de existencias`.

### Task 2: Librería pura y servicio de existencias

**Files:**
- Create: `src/lib/inventory/stock.ts`, `src/lib/inventory/stock-view.ts`; Modify: `src/lib/inventory/{service,types,validate}.ts`, `src/app/inventario/actions.ts`
- Test: `tests/lib/inventory-stock.test.ts`, `tests/lib/inventory-stock-service.test.ts`, `tests/lib/inventory-stock-actions.test.ts`

**Interfaces:**
- Consumes: Task 1 (RPC), librería de Etapa 1 (`units`, `cost`, `price-change`).
- Produces:
```ts
// stock.ts (puro)
export function weightedAvgCc(existMilli: number, avgCc: number | null, buyQtyMilli: number, buyTotalCc: number): number; // half-up; existMilli<=0 o avg nulo ⇒ costo de la compra
export function stockStatus(qtyMilli: number, minMilli: number | null): "negative" | "low" | "ok";
export function suggestedBuyMilli(qtyMilli: number, minMilli: number | null, parMilli: number | null): number; // par - existencia si bajo mínimo; 0 si no
export function valueCc(qtyMilli: number, avgCc: number | null): number | null;
export const WASTE_REASONS: readonly ["se_quemo","se_cayo","caduco","sobro_guisado","error"];
// service.ts (todas con InvCtx/InvResult como Etapa 1)
export function loadStock(ctx): Promise<InvResult<StockRow[]>>;
export function recordPurchase(ctx, input: { supplier?: string|null; reference?: string|null; lines: { itemId: string; purchaseQty: string; totalCostCents: number }[]; requestId: string }): Promise<InvResult<{ purchaseId: string }>>;
export function recordWaste(ctx, input: { itemId: string; qty: string; reason: WasteReason; note?: string|null; requestId: string }): Promise<InvResult<null>>;
export function recordCount(ctx, input: { lines: { itemId: string; countedQty: string }[]; requestId: string }): Promise<InvResult<null>>;
export function setLevels(ctx, input: { itemId: string; minQty: string|null; parQty: string|null }): Promise<InvResult<null>>;
export function setConsume(ctx, enabled: boolean): Promise<InvResult<null>>;
export function reverseItem(ctx, input: { orderItemId: string; reason: string; requestId: string }): Promise<InvResult<null>>;
export function loadShoppingList(ctx): Promise<InvResult<{ itemId: string; name: string; buyMilli: number; unitLabel: string }[]>>;
```
- [ ] **Step 1: Pruebas rojas** con valores exactos (promedio: existencia 2000 milli a 300 cc, compra 1000 milli por 400 cc ⇒ `(2000×300+1000×400)/3000` = 333 half-up; existencia ≤0 ⇒ costo de la compra; `suggestedBuyMilli(500,1000,3000)=2500`; `stockStatus(-1,…)="negative"`), validación de cantidades (≤0, formato) y del motivo de merma, mapeo de errores RPC, idempotencia de `requestId`, acciones validan forma antes del contexto.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/inventory-stock.test.ts tests/lib/inventory-stock-service.test.ts tests/lib/inventory-stock-actions.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implementar** (enteros/BigInt como la Etapa 1; sin `server-only` en servicio; acciones con `revalidatePath("/inventario","layout")`).
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib tests/i18n tests/components && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(inventario): librería de existencias, servicio y acciones`.

### Task 3: Pestañas e infraestructura de pantallas

**Files:**
- Modify: `src/lib/inventory/tabs.ts`, `src/lib/nav/menu.ts` (entradas `inventario_existencias`, `inventario_compras`, `inventario_conteos`), `es.json`/`en.json` (`nav.items.*` y namespace `inventario` con tres objetos nuevos `stock`, `purchases`, `counts` cada uno en su línea), `src/components/ui/nav-icons.ts` si hace falta
- Create: páginas base `src/app/inventario/{existencias,compras,conteos}/page.tsx` (stubs con `loadInventoryAccess`/`AccessNotice`)
- Test: `tests/lib/inventory-tabs.test.ts`, `tests/lib/nav-menu.test.ts`, `tests/components/inventory-structure.test.ts`, `tests/i18n/messages.test.ts`

- [ ] **Step 1: Pruebas rojas**: seis pestañas en orden (Insumos y precios, Recetas, Costos y márgenes, Existencias, Compras, Conteos y mermas); el menú las muestra solo con `inventory.view` y correo; los textos existen en es y en.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib tests/components tests/i18n`. Expected: FAIL.
- [ ] **Step 3: Implementar** estructura y stubs (patrón de la Etapa 1, tarea 5B; los objetos `stock|purchases|counts` quedan vacíos, cada uno en su línea, para llenarlos en paralelo).
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib tests/components tests/i18n tests/auth && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(inventario): pestañas de existencias, compras y conteos`.

### Task 4: Pantalla "Existencias"

**Files:** `src/app/inventario/existencias/page.tsx` y `_components/*`; texto solo en `inventario.stock`; pruebas `tests/components/inventory-stock-screen.test.ts`.
**Interfaces:** consume `loadStock`, `setLevels`, `setConsume`, `loadShoppingList`, `stockStatus`, `valueCc`.
- Entrega: lista de insumos con existencia en g/ml/pza, valor, estado (negativo marcado "faltante", bajo mínimo), edición de mínimo y par (solo `manage`), interruptor **Activar descuento por venta** con aviso claro de requisitos (conteo inicial y recetas; confirmación), **lista de compras sugerida** (par − existencia) copiable como texto para WhatsApp, y valuación total.
- [ ] Pasos TDD con la verificación `npx vitest run tests/lib tests/components tests/i18n && npx tsc --noEmit && npx eslint --ignore-pattern ".claude/**" src/app/inventario tests/components` y commit `feat(inventario): pantalla de existencias, niveles y lista de compras`.

### Task 5: Pantalla "Compras"

**Files:** `src/app/inventario/compras/page.tsx` y `_components/*`; texto solo en `inventario.purchases`; pruebas `tests/components/inventory-purchases.test.ts`.
**Interfaces:** consume `recordPurchase`, `listItems`, `parseQty`, `costPerBaseCcFromMilli`, `changeBps`, `isRise`.
- Entrega: **entrada de mercancía en una sola pantalla**: varios renglones (insumo, cantidad en su presentación de compra, costo total), proveedor opcional y referencia (≤60), total calculado; al guardar muestra por renglón el costo por unidad y la variación contra el último costo (↑ en alerta); historial de compras recientes. Reintento seguro con el mismo `requestId`.
- [ ] Pasos TDD + verificación igual y commit `feat(inventario): pantalla de compras`.

### Task 6: Pantalla "Conteos y mermas"

**Files:** `src/app/inventario/conteos/page.tsx` y `_components/*`; texto solo en `inventario.counts`; pruebas `tests/components/inventory-counts.test.ts`.
**Interfaces:** consume `recordCount`, `recordWaste`, `reverseItem`, `WASTE_REASONS`, `loadStock`.
- Entrega: **conteo** (lista corta semanal marcable de ~15 insumos y conteo completo mensual; guardar muestra diferencias contra la existencia calculada), **conteo inicial** guiado (requisito para activar el descuento), **merma** con motivos en lenguaje de cocina + nota, y **reverso manual** de una línea anulada ("no se preparó") con motivo. Confirmación en acciones que cambian existencias.
- [ ] Pasos TDD + verificación y commit `feat(inventario): pantalla de conteos, mermas y reverso`.

### Task 7: Tarjeta de existencias bajas en el tablero, seed, documentación y verificación final

**Files:** `src/app/dashboard/page.tsx` y `src/app/dashboard/_lib/*` (tarjeta con `inventory_low_stock`, visible solo para quien tenga `inventory.view` con correo; falla en silencio con estado vacío), `scripts/seed/inventario.marykekas.ts` (existencias iniciales de ejemplo y activar descuento en desarrollo), `docs/INVENTARIO.md`, `docs/RECORRIDO_INVENTARIO.md`, `docs/HISTORIAL.md`, `PROJECT_CONTEXT.md`, `docs/diagramas/base-de-datos.mmd`.
- [ ] **Verificación completa:** `npx tsc --noEmit`, `npx eslint --ignore-pattern ".claude/**" .`, `npx vitest run` (suite completa con Supabase local), `npm run build`; recorrido en navegador SOLO contra base local con el seed: activar descuento, enviar una cuenta de Mary Kekas desde la caja y ver bajar existencias y subir costo de lo vendido, compra con alza de precio, conteo, merma, reverso, lista de compras, tarjeta del tablero; capturas a 375 px y escritorio; consola sin errores. Reportar bugs y corregir los pequeños con prueba. Commit `docs(inventario): seed, documentación y recorrido de la Etapa 2`.

## Self-review
- Cobertura del spec (Etapa 2): libro mayor y costo congelado (T1), promedio y último costo (T1–T2), disparador sin bloquear ventas e interruptor de inicio (T1), compras en una pantalla con variación de precio (T5), conteos/mermas con motivos y reverso manual (T1,T6), existencias bajas, lista de compras y valuación (T4,T7), solo-correo (T1, restricciones globales). Reportes de CMV/margen real (Etapa 3) quedan fuera por diseño.
- Nombres consistentes: `inventory_record_*`, `inventory_stock`, `consume_enabled`, `*_milli`, `*_cc`, `loadStock`, `recordPurchase/Waste/Count`, `WASTE_REASONS`.
