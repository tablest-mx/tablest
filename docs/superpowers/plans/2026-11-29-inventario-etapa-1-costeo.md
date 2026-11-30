# Inventario — Etapa 1 (Costeo) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que dueño y gerente (con correo) capturen insumos y sus precios cambiantes, definan recetas y vean costo y margen de cada platillo y de cada combinación producto × guisado, sin tocar ventas ni descontar existencias.

**Architecture:** Migración `0053` (permisos solo-correo, tablas con RLS, una RPC de cotización de precio) + librería pura de costeo en `src/lib/inventory/` (probada) + servicio/acciones de servidor + sección `/inventario` con tres pestañas (Insumos y precios, Recetas, Costos y márgenes) copiando los patrones de `/equipo` y `/catalog`.

**Tech Stack:** Next.js 16 App Router (leer `node_modules/next/dist/docs/` antes de usar APIs de Next), TS, Supabase/Postgres con RLS, next-intl (es/en con las mismas llaves), Vitest (pruebas de base de datos contra Supabase LOCAL).

**Spec:** `docs/superpowers/specs/2026-11-29-inventario-design.md` (incluye §4.7 que prevalece sobre §4.1–4.6). Reconocimiento: carpeta de notas de la sesión, `recon-inventario.md`.

## Global Constraints

- Rama `inventario`. Commits con `-c user.name="Luis Gutiérrez Aguilar" -c user.email="lrgahus@gmail.com"` y la línea final `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. No tocar `.claude/` ni `Logo/`. No fusionar a `main` ni subir a GitHub (solo con la orden "Fusiona a main").
- Siguiente migración: `0053_inventory_costing.sql` (la última existente es 0052). Una sola migración para esta etapa.
- Dinero: costo unitario en **centésimas de centavo por unidad base** (`bigint`, `*_cc`); cantidades en **milésimas de la unidad base** (`bigint`, `*_milli`; 1 g = 1000); unidades `g | ml | pza`. Importes mostrados en centavos enteros con mitades hacia arriba, **un solo redondeo al final**. IVA incluido en precios del menú (el margen usa precio sin IVA).
- Sin DELETE en `inventory_items` (solo `active`). Las tablas de receta/consumo/porción/override sí permiten reemplazo (borrar+insertar).
- Permisos nuevos `inventory.view` y `inventory.manage`: **solo con correo** (dueño y gerente), igual que `reports.view`. Cajero, mesero y cocina no ven costos.
- Escritura de datos maestros por RLS directo con `inventory.manage`; la cotización de precio por RPC `security definer` (`set search_path = ''`, `_caller_membership`, `has_permission`, `_assert_branch_in_org`, `revoke ... from public, anon, authenticated; grant execute ... to authenticated`).
- Toda tabla nueva lleva `org_id` (y `branch_id` las de costos/cotizaciones) con FK compuestas; lectura RLS con `has_permission(org_id,'inventory.view')`, **no** con `auth_org_ids()`.
- es.json y en.json con exactamente las mismas llaves (`tests/i18n/messages.test.ts`). Textos de interfaz en español de México, vocabulario de fondita ("insumos", "cotizar").
- Errores de servicio: llaves cerradas (`unauthenticated|forbidden|invalid|not_found|conflict|failed`); nunca texto de la base al navegador. Argumentos de acciones no confiables: validar forma antes del contexto.
- Nada de estas pantallas debe fallar la app si no hay sucursal elegible: mostrar estado vacío.

## Review Focus

- Un insumo sin costo (o producto con insumo sin costo) → "costo incompleto", nunca costo 0 ni semáforo falso.
- Insumos baratos (sal 2 g a 80 cc/g): redondeo único, no se pierde el costo por redondear por renglón.
- Rendimiento (`yield_bps`) ≤ 0 o > 100000 inválido; división por cero imposible.
- Cotización con costo ≤ 0, no entera o repetida (mismo `request_id`) → rechazada/idempotente.
- Un cajero o un gerente con PIN no puede leer costos por RLS ni por RPC; otro negocio tampoco.
- Producto de precio base 0 con precios por sección: el margen se calcula por (sección × guisado), no con precio 0.
- Promociones no entran al margen de hoy (se anota en pantalla).

---

### Task 1: Migración 0053 — permisos, tablas, RLS y cotización

**Files:**
- Create: `supabase/migrations/0053_inventory_costing.sql`
- Create: `tests/db/inventory_costing.test.ts`
- Modify: `tests/db/schema.test.ts` (`SEEDED_PERMISSIONS`), `tests/db/register_org.test.ts`, `tests/db/permissions.test.ts`, `tests/db/privileges.test.ts` (`AUTHENTICATED_FUNCTIONS`, `GLOBAL_TABLES` si aplica), `tests/db/isolation.test.ts` (`seedOrgData`)
- Modify: `docs/diagramas/base-de-datos.mmd`

**Interfaces:**
- Produces (SQL): permisos `inventory.view`, `inventory.manage`; tablas `inventory_items(id, org_id, name, base_unit, purchase_label, purchase_factor, kind, yield_bps, active, created_at)`, `inventory_costs(org_id, branch_id, item_id, last_cost_cc, updated_at)` PK `(branch_id, item_id)`, `inventory_price_log(id, org_id, branch_id, item_id, cost_cc, prev_cost_cc, source, note, request_id, created_by, created_at)` solo-inserción, `recipe_lines(org_id, product_id, item_id, qty_milli, applies_to)`, `modifier_consumption(org_id, modifier_id, item_id, qty_milli)`, `product_portion(org_id, product_id, group_id, factor_bps)`, `modifier_product_override(org_id, product_id, modifier_id, item_id, qty_milli)`, `inventory_settings(org_id PK, target_cost_bps, rise_alert_bps)`, `inventory_product_targets(org_id, product_id, target_cost_bps)`; RPC `inventory_quote_price(p_org uuid, p_branch uuid, p_item uuid, p_cost_cc bigint, p_source text, p_note text, p_request_id uuid) returns jsonb` → `{ "cost_cc": n, "prev_cost_cc": n|null, "changed_bps": n|null }`.
- Consumes: `has_permission`, `_caller_membership`, `_assert_branch_in_org`, `seed_role_permissions` (patrón 0042/0048/0049).

- [ ] **Step 1: Escribir `tests/db/inventory_costing.test.ts` (rojo).** Casos: (a) dueño con `inventory.view` lee `inventory_items`; cajero y otro negocio ven 0 filas; (b) `inventory_quote_price` registra costo, devuelve `prev_cost_cc` y `changed_bps` (p. ej. 320→378 ⇒ +1812 bps), dos cotizaciones con el mismo `p_request_id` dejan una sola fila y devuelven lo mismo; (c) rechaza `p_cost_cc <= 0`, `p_source` fuera de `purchase|quote`, insumo de otro negocio (`not_found`), sucursal ajena, y cajero/mesero/cuenta interna (`forbidden` 42501); (d) `inventory_price_log` no se puede UPDATE/DELETE (guard solo-inserción, con la excepción de cascada de `orgs` como 0028:186-190); (e) asignar `inventory.view` a `cashier` en `role_permissions` falla (`forbidden`), a `manager` funciona; (f) un gerente y el dueño existentes reciben ambos permisos con el bloque de relleno; (g) `yield_bps` fuera de 1..100000 rechazado por CHECK.
- [ ] **Step 2: Ejecutar y ver fallar.** Run: `npx vitest run tests/db/inventory_costing.test.ts` (requiere Supabase local levantado; si no, `supabase start`). Expected: FAIL (tablas/funciones inexistentes).
- [ ] **Step 3: Escribir `0053_inventory_costing.sql`.** Cabecera de comentarios en español (reglas, quién escribe, errores exactos) como 0028/0043/0048. Contenido: insertar permisos + bloque `-- relleno:inicio ... -- relleno:fin` para dueño/gerente existentes (copiar 0048:109-122); ampliar `_role_permissions_email_only` para incluir los tres permisos solo-correo (`reports.view`, `inventory.view`, `inventory.manage`) y borrar filas indebidas existentes (patrón 0049:59-80); crear tablas con `org_id` y FK compuestas, `revoke all ... from public, anon, authenticated; grant all ... to service_role; grant select ... to authenticated`; políticas SELECT con `has_permission(org_id,'inventory.view')`; políticas INSERT/UPDATE (y DELETE solo en receta/consumo/porción/override/metas) con `has_permission(org_id,'inventory.manage')` y rechazo de cuentas internas (`not public.is_staff_email`-equivalente usado en 0049); guard solo-inserción en `inventory_price_log`; CHECKs (`base_unit in ('g','ml','pza')`, `kind in ('raw','prepared')`, `yield_bps between 1 and 100000`, cantidades > 0, `factor_bps between 1000 and 100000`); `inventory_quote_price` como RPC idempotente por `(org_id, request_id)` que valida rol/permiso/sucursal, ignora duplicados, calcula `changed_bps = round((new-prev)*10000/prev)` (mitades hacia arriba) y hace upsert en `inventory_costs`.
- [ ] **Step 4: Aplicar y verificar.** Run: `supabase db reset` (o el comando de migraciones local del proyecto) y `npx vitest run tests/db/inventory_costing.test.ts`. Expected: PASS.
- [ ] **Step 5: Actualizar las pruebas que enumeran permisos/funciones/tablas** (`schema`, `register_org`, `permissions`, `privileges` con `inventory_quote_price` en `AUTHENTICATED_FUNCTIONS`, `isolation`) y el diagrama Mermaid. Run: `npx vitest run tests/db`. Expected: PASS completo (incluidas `orders_kitchen`, `orders_pay`, `kitchen_rounds` sin cambios).
- [ ] **Step 6: Commit** `feat(inventario): migración 0053 con permisos solo-correo, tablas de costeo y cotización de precio`.

### Task 2: Permisos en la aplicación

**Files:**
- Modify: `src/lib/auth/permission-rules.ts` (`EMAIL_ONLY_PERMISSIONS`), `src/lib/nav/shell.ts` (`NAV_PERMISSION_KEYS`), `src/lib/auth/nav-links.ts` si aplica, `src/i18n/messages/es.json` y `en.json` (`settings.permissions.names.inventory.view|manage`)
- Test: `tests/lib/permission-rules.test.ts` (o el existente que cubra `isGrantable`), `tests/i18n/messages.test.ts`

**Interfaces:**
- Produces: `EMAIL_ONLY_PERMISSIONS` incluye `"inventory.view"` y `"inventory.manage"`; `isGrantable(role, key)` devuelve `false` para cajero/mesero/cocina con esas llaves.
- Consumes: Task 1 (permisos existen en la base).

- [ ] **Step 1: Prueba roja** que afirme `isGrantable("cashier","inventory.view") === false`, `isGrantable("manager","inventory.manage") === true` y que la pantalla de permisos tiene nombre legible para ambas llaves en es y en.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib tests/i18n`. Expected: FAIL.
- [ ] **Step 3: Implementar** los cambios de la lista de archivos.
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib tests/i18n tests/components`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(inventario): permisos inventory.* solo con correo en la aplicación`.

### Task 3: Librería pura de unidades y costeo

**Files:**
- Create: `src/lib/inventory/units.ts`, `src/lib/inventory/cost.ts`, `src/lib/inventory/margin.ts`, `src/lib/inventory/price-change.ts`
- Test: `tests/lib/inventory-units.test.ts`, `tests/lib/inventory-cost.test.ts`, `tests/lib/inventory-margin.test.ts`, `tests/lib/inventory-price-change.test.ts`

**Interfaces (Produces):**
```ts
// units.ts
export type BaseUnit = "g" | "ml" | "pza";
export const MILLI = 1000;
export function parseQty(text: string): number | null;            // "1.5" → 1500 (milli); null si no es número > 0 o tiene > 3 decimales
export function formatQty(milli: number): string;                 // 1500 → "1.5", 400 → "0.4"
export function costPerBaseCc(purchaseCostCents: number, purchaseQty: number, purchaseFactor: number): number; // costo por unidad base en cc, redondeo half-up; ej. (3200, 1, 1000) → 320
// cost.ts
export type ItemCost = { lastCostCc: number | null; yieldBps: number | null };
export type RecipeLine = { itemId: string; qtyMilli: number };
export function recipeCostCc(lines: readonly RecipeLine[], costs: ReadonlyMap<string, ItemCost>): { totalCc: number; missing: string[] }; // suma exacta, UN redondeo final; missing = itemIds sin costo; cantidad/costo con yield: qty*cost/1000 / (yield/10000)
export type ComboInput = { base: RecipeLine[]; guisado: RecipeLine[]; extras: RecipeLine[][]; complementos: RecipeLine[][]; portion: { guisadoBps: number; extraBps: number } };
export function comboCostCc(c: ComboInput, costs: ReadonlyMap<string, ItemCost>): { totalCc: number; missing: string[] }; // el factor de porción escala SOLO guisado y extras
// margin.ts
export type Light = "green" | "amber" | "red" | "none";
export function netOfPriceCents(priceCents: number, taxBps: number): number;      // precio con IVA incluido → sin IVA, half-up
export function marginOf(priceCents: number, taxBps: number, costCc: number): { netCents: number; costCents: number; marginCents: number; costPctBps: number };
export function trafficLight(costPctBps: number, targetMaxBps: number | null): Light; // none sin meta; green ≤ meta; amber ≤ meta+500; red si no
export function suggestPriceCents(costCc: number, taxBps: number, targetMaxBps: number): number; // precio con IVA que cumple la meta, redondeado hacia ARRIBA al peso (múltiplo de 100)
// price-change.ts
export function changeBps(prevCc: number | null, nextCc: number): number | null; // half-up; null si no hay previo
export function isRise(changeBpsValue: number | null, thresholdBps: number): boolean;
```

- [ ] **Step 1: Pruebas rojas** con valores exactos: `costPerBaseCc(3200,1,1000)===320`; `parseQty("0.4")===400`, `parseQty("1.0005")===null`, `parseQty("0")===null`; sal 2 g (2000 milli) × 80 cc/g = 160 cc = 1.6 ¢ (no 0 ni 2 por renglón); receta de 3 insumos suma exacta y redondea una sola vez; insumo sin costo ⇒ `missing` y el total excluye ese renglón; `yieldBps 8000` sube el costo 25 %; `comboCostCc` con portion 15000 escala solo guisado/extras y deja crema/aguacate; `marginOf(5000,1600,…)` usa neto 4310 (half-up de 5000/1.16); `trafficLight(3500,3500)==="green"`, `(3999,3500)==="amber"`, `(4001,3500)==="red"`, `(x,null)==="none"`; `suggestPriceCents` siempre ≥ precio que cumple la meta y múltiplo de 100; `changeBps(320,378)===1813`; `isRise(1813,1000)===true`.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/inventory-units.test.ts tests/lib/inventory-cost.test.ts tests/lib/inventory-margin.test.ts tests/lib/inventory-price-change.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implementar** las funciones con enteros (usar `BigInt` solo si el producto intermedio puede pasar de 2^53; documentar el tope).
- [ ] **Step 4: Ver pasar.** Mismo comando. Expected: PASS.
- [ ] **Step 5: Commit** `feat(inventario): librería pura de unidades, costeo, margen y variación de precio`.

### Task 4: Servicio, contexto y acciones de servidor

**Files:**
- Create: `src/lib/inventory/service.ts` (sin `server-only`, lo usa el seed), `src/lib/inventory/context.ts` (con `server-only`), `src/lib/inventory/types.ts`, `src/app/inventario/actions.ts`
- Test: `tests/lib/inventory-service.test.ts` (con `tests/lib/fake-db.ts`), `tests/lib/inventory-context.test.ts`

**Interfaces:**
- Consumes: Task 1 (tablas, RPC), Task 3 (librería).
- Produces:
```ts
export type InvCtx = { db: SupabaseClient; orgId: string; branchId: string | null };
export type InvResult<T> = { ok: true; data: T } | { ok: false; error: "unauthenticated"|"forbidden"|"invalid"|"not_found"|"conflict"|"failed" };
// context.ts — exige inventory.view (lectura) o inventory.manage (escritura) y cuenta con correo; resuelve ?org= y ?branch= como src/lib/reports/context.ts
export function requireInventoryCtx(opts: { orgId?: string|null; branchId?: string|null; write: boolean }): Promise<InvResult<InvCtx>>;
// service.ts
export function listItems(ctx: InvCtx): Promise<InvResult<ItemRow[]>>;                       // con last_cost_cc, variación vs. cotización anterior
export function saveItem(ctx: InvCtx, input: ItemInput): Promise<InvResult<{ id: string }>>;  // alta/edición, valida unidad, factor, yield
export function setItemActive(ctx: InvCtx, id: string, active: boolean): Promise<InvResult<null>>;
export function quotePrice(ctx: InvCtx, input: { itemId: string; purchaseCostCents: number; purchaseQty: string; source: "quote"|"purchase"; note?: string|null; requestId: string }): Promise<InvResult<{ costCc: number; prevCostCc: number|null; changedBps: number|null }>>; // convierte con costPerBaseCc y llama a la RPC
export function priceHistory(ctx: InvCtx, itemId: string): Promise<InvResult<PriceLogRow[]>>;
export function loadRecipes(ctx: InvCtx): Promise<InvResult<RecipeData>>;                    // recipe_lines, modifier_consumption, product_portion, overrides
export function saveRecipe(ctx: InvCtx, input: RecipeInput): Promise<InvResult<null>>;       // reemplazo completo de las filas de un producto u opción, en una operación
export function loadCostingData(ctx: InvCtx): Promise<InvResult<CostingData>>;                // productos, impuestos, precios por sección, grupos/opciones, costos, metas
export function saveTargets(ctx: InvCtx, input: { generalBps: number | null; riseAlertBps: number; byProduct: Record<string, number | null> }): Promise<InvResult<null>>;
```
- [ ] **Step 1: Pruebas rojas** (base falsa): validaciones (`purchaseQty` no numérica o ≤ 0 ⇒ `invalid`; unidad inválida; `yield_bps` fuera de rango), mapeo de errores de la RPC (`42501`→`forbidden`, `not_found`, duplicado idempotente ⇒ ok), `saveRecipe` rechaza cantidades ≤ 0 y `applies_to` inválido, el contexto rechaza cuentas sin correo y sin permiso y resuelve la sucursal.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/inventory-service.test.ts tests/lib/inventory-context.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implementar** servicio y contexto siguiendo `src/lib/catalog/service-core.ts` y `src/lib/reports/context.ts` (mapeo `mapRpcError`, `isUuid`, `fail/ok`), y `actions.ts` con `"use server"`: valida forma antes del contexto, llama al servicio y `revalidatePath("/inventario","layout")` tras escribir.
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(inventario): servicio, contexto y acciones de servidor`.

### Task 5: Menú, layout y estructura de `/inventario`

**Files:**
- Modify: `src/lib/nav/menu.ts` (`IconName`, `GroupId`, `GROUPS`, `NAV_DEFS`, `ORG_SCOPED`), `src/lib/nav/active.ts` (`GROUP_PREFIXES`), `src/components/ui/nav-icons.ts` (y `icons.tsx` si hace falta ícono), `src/lib/nav/shell.ts`, `src/lib/auth/routing.ts` (+ prueba: `/inventario` solo cuentas con correo, como `REPORTS_PATH`), `es.json`/`en.json` (`nav.groups.inventario`, `nav.items.inventario_*`, namespace `inventario`)
- Create: `src/app/inventario/layout.tsx` (`AdminFrame` + pestañas), `src/app/inventario/_components/InventarioNav.tsx`, `src/app/inventario/_lib/access.ts`, `src/app/inventario/page.tsx` (redirige a `/inventario/insumos`), `src/app/inventario/loading.tsx`
- Test: `tests/lib/nav-menu.test.ts`, `tests/lib/nav-active.test.ts`, `tests/lib/nav-integration.test.ts`, `tests/components/shell.test.ts`, `tests/auth/routing.test.ts` (o el existente)

**Interfaces:**
- Produces: grupo de menú `inventario` visible solo si `c.admin && c.has("inventory.view")`; pestañas `insumos`, `recetas`, `costos` (la función pura `inventoryTabs(canManage: boolean)` en `src/lib/inventory/tabs.ts`).
- Consumes: Task 2 y Task 4 (`requireInventoryCtx`).

- [ ] **Step 1: Pruebas rojas**: el menú muestra Inventario a dueño/gerente con el permiso y no a cajero/mesero/cocina; `/inventario/costos` activa el grupo y la miga; el proxy redirige cuentas PIN que intenten `/inventario`.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib tests/components tests/auth`. Expected: FAIL.
- [ ] **Step 3: Implementar** menú, rutas y layout (copiar `src/app/equipo/layout.tsx` y `_lib/access.ts`).
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib tests/components tests/auth tests/i18n && npx tsc --noEmit`. Expected: PASS, sin errores de tipos.
- [ ] **Step 5: Commit** `feat(inventario): menú, rutas y estructura de la sección`.

### Task 6: Pantalla "Insumos y precios"

**Files:**
- Create: `src/app/inventario/insumos/page.tsx`, `src/app/inventario/insumos/_components/ItemsManager.tsx`, `QuoteForm.tsx`, `PriceHistory.tsx`
- Modify: `es.json`/`en.json` (`inventario.items.*`)
- Test: `tests/components/inventory-items.test.ts`

**Interfaces:**
- Consumes: Tasks 3–5 (`listItems`, `saveItem`, `quotePrice`, `priceHistory`, `changeBps`, `isRise`, `formatQty`).
- Produces: lista de insumos con costo por unidad de compra actual, variación (`↑ 18 %` en alerta si supera `rise_alert_bps`, `↓` en neutro), botón **Cotizar** (precio total + cantidad de la presentación, sin crear compra), formulario de alta/edición (nombre, unidad base, presentación y factor, rendimiento), activar/desactivar, historial de precios por insumo. Estados vacío/cargando/error; objetivos táctiles de 44 px; `aria-live` en el resultado de cotizar.

- [ ] **Step 1: Pruebas rojas de componentes**: muestra "costo incompleto" para insumo sin cotización; tras cotizar 3200→3780 muestra "↑ 18 %"; el formulario bloquea cantidad ≤ 0 con `aria-invalid`; no aparece el botón de escribir sin `inventory.manage`.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/components/inventory-items.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implementar** (patrón `TaxesManager.tsx`, clases de `src/components/ui/classes.ts`, `useTransition`, textos por `useTranslations("inventario.items")`).
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/components tests/i18n && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(inventario): pantalla de insumos, cotización rápida e historial de precios`.

### Task 7: Pantalla "Recetas"

**Files:**
- Create: `src/app/inventario/recetas/page.tsx`, `_components/ProductRecipe.tsx`, `OptionConsumption.tsx`, `RecipeGaps.tsx`
- Modify: `es.json`/`en.json` (`inventario.recipes.*`)
- Test: `tests/components/inventory-recipes.test.ts`

**Interfaces:**
- Consumes: Task 4 (`loadRecipes`, `saveRecipe`, `loadCostingData`), Task 3 (`parseQty`, `formatQty`).
- Produces: por producto, insumos base con cantidad (g/ml/pza), `applies_to` (todos/mesa/llevar), factor de porción por grupo (Guisado y Guisado extra) en %, y captura **por olla** (kg de crudo ÷ N porciones = cantidad por porción, calculado en pantalla antes de guardar); por opción (guisados, extras, complementos), su consumo; ayudante **"copiar de guisado a extra al 50 %"**; reemplazo por (producto, opción) opcional; reporte de huecos (productos y opciones activas sin receta/consumo).

- [ ] **Step 1: Pruebas rojas**: cálculo por olla (2 kg ÷ 25 porciones = 80 g, mostrado y guardado como 80000 milli); el ayudante copia con 50 % y no altera el original; los huecos listan un guisado sin consumo; no se guarda cantidad ≤ 0.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/components/inventory-recipes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implementar** (modelo de rejilla de `src/app/catalog/products/_components/PriceGrid.tsx`).
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/components tests/i18n && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(inventario): pantalla de recetas, consumo por opción y huecos`.

### Task 8: Pantalla "Costos y márgenes"

**Files:**
- Create: `src/lib/inventory/costing-view.ts` (puro: arma filas producto × sección × guisado), `src/app/inventario/costos/page.tsx`, `_components/CostTable.tsx`, `TargetsForm.tsx`, `AffectedByRise.tsx`
- Modify: `es.json`/`en.json` (`inventario.costs.*`)
- Test: `tests/lib/inventory-costing-view.test.ts`, `tests/components/inventory-costs.test.ts`

**Interfaces:**
- Consumes: Tasks 3 y 4 (`loadCostingData`, `comboCostCc`, `marginOf`, `trafficLight`, `suggestPriceCents`, `saveTargets`).
- Produces:
```ts
export type CostRow = { productId: string; productName: string; sectionId: string | null; sectionName: string | null; guisadoId: string | null; guisadoName: string | null; priceCents: number; costCc: number | null; incomplete: boolean; marginCents: number | null; costPctBps: number | null; light: Light };
export function buildCostRows(data: CostingData): CostRow[];        // una fila por (producto, guisado) con el precio de su sección; bebidas/productos sin opciones: una fila
export function worstAndWeighted(rows: CostRow[], sales30d: Map<string, number>): { sectionKey: string; worstCostCc: number; weightedCostCc: number; suggestedPriceCents: number }[]; // precio sugerido por (producto, sección): guisado más caro y promedio ponderado (sin ventas ⇒ promedio simple)
```
Pantalla: meta general (% costo máximo del precio sin IVA) y por producto, umbral de alza; tabla con costo, margen $ y %, semáforo; para extras y complementos filas aparte con su costo/precio (puede salir margen negativo); al elegir un insumo que subió, lista de platillos afectados; precio sugerido por (producto, sección) mostrando guisado más caro y ponderado, marca de guisados que ya no caben; nota "no incluye promociones"; solo lectura (nunca cambia precios).

- [ ] **Step 1: Pruebas rojas** (`buildCostRows`): quesarina sección Verde con precio 4000 y guisado Nopales de 90 g × 320 cc/g más receta base ⇒ costo y margen esperados calculados a mano en la prueba; producto con insumo sin costo ⇒ `incomplete: true`, `light: "none"`; sin meta ⇒ `light: "none"`; precio base 0 nunca se usa como precio.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/inventory-costing-view.test.ts tests/components/inventory-costs.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implementar** la función pura y la pantalla.
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib tests/components tests/i18n && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(inventario): costos y márgenes por platillo y combinación con semáforo y precio sugerido`.

### Task 9: Seed de ejemplo, documentación y verificación final

**Files:**
- Create: `scripts/seed/inventario.marykekas.ts` (idempotente; **solo** datos de ejemplo marcados "EJEMPLO" para desarrollo; **nunca** invocado desde `produccion.ts`), `docs/INVENTARIO.md` (qué hace, cómo se captura, qué falta de Mary Kekas), `docs/RECORRIDO_INVENTARIO.md`
- Modify: `scripts/seed/marykekas.ts` (llamar al seed de ejemplo), `package.json` (script `seed:inventario` si hace falta), `docs/HISTORIAL.md`, `PROJECT_CONTEXT.md`, `docs/PILOTO.md` (nota)
- Test: `tests/lib/inventory-seed.test.ts` (el seed es idempotente con base falsa y no tiene ruta desde `produccion.ts`)

- [ ] **Step 1: Prueba roja** de idempotencia del seed y de que `scripts/seed/produccion.ts` no importa `inventario.marykekas`.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/inventory-seed.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implementar** el seed (≈20 insumos de ejemplo con presentación y precio plausible, recetas de los 6 platillos y consumo de 15 guisados, 15 extras y 5 complementos), documentación y recorrido manual.
- [ ] **Step 4: Verificación completa.** Run: `npx tsc --noEmit && npm run lint && npx vitest run && npm run build`. Expected: todo en verde (las suites de base de datos requieren Supabase local; si no está disponible, decirlo explícitamente en el reporte). Recorrido en navegador con el seed de desarrollo: insumos → cotizar → recetas → costos; capturas 375 px y escritorio; sin errores de consola.
- [ ] **Step 5: Commit** `docs(inventario): seed de ejemplo, documentación y recorrido de la Etapa 1`.

## Self-review
- Cobertura del spec: permisos solo-correo (T1–T2), unidades/costo exacto (T3), cotización rápida e historial (T1,T4,T6), recetas con factor por grupo, olla, `applies_to`, huecos y copia al 50 % (T7), costos/márgenes con semáforo, precio sugerido, "costo incompleto" y alza (T3,T8), seed solo de desarrollo (T9). Etapas 2 y 3 (movimientos, disparador, compras, conteos, mermas, alertas, reportes) quedan fuera por diseño.
- Consistencia de nombres: `inventory_quote_price`, `quotePrice`, `recipeCostCc`, `comboCostCc`, `buildCostRows`, `Light`, `*_cc`, `*_milli`, `*_bps` se usan igual en todas las tareas.
