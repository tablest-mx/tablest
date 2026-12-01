# Clientes y sellos — Etapa 2 (canje real de sellos) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que el cajero canjee en la cuenta una pieza gratis para el cliente ligado (fila `reward` en `order_adjustments`, calculada por `_recalc_order` ANTES de las promociones), que el cobro descuente los sellos con falla cerrada, que el reembolso total los devuelva y que reportes, recibo y vista previa del descuento manual cuadren.

**Architecture:** Una sola migración `0059_loyalty_redeem.sql` en cinco secciones (esquema; `_recalc_order` con el paso 1b; `redeem_reward`/`remove_reward` y estado de canje; cierre/reembolso/reconciliación/recibo; reportes). `_recalc_order` no lee tablas de lealtad: solo filas `reward` (`item_id`, `cap_cents`); elegibilidad, saldo y programa se validan al canjear (bajo candado del cliente) y al cerrar. No se reescriben `pay_order`, `refund_order`, `orders_guard` ni `set_order_customer_link`: todo entra por disparadores nuevos o por `create or replace` de funciones de 0058. TS: tipo `OrderAdjustment` con `reward`, `discountBase`, recibo, panel de ajustes, servicio/acciones de canje y botón **Canjear premio** por línea elegible.

**Tech Stack:** Next.js 16 App Router (leer `node_modules/next/dist/docs/` antes de tocar páginas, componentes cliente o acciones), TypeScript, Supabase/Postgres con RLS, next-intl es/en, Vitest (pruebas de base contra Supabase LOCAL en Docker, cliente `pg` superusuario con `loadLocalEnv()`).

**Spec:** `docs/superpowers/specs/2026-11-30-clientes-recompensas-design.md` (sección 5, E2). Insumo técnico: `diseno-tecnico-recompensas.md` (notas de sesión), secciones 1.3–1.10 y 2.2. Este plan **corrige** al insumo donde el código real de la Etapa 1 (0058) ya decidió otra cosa; ver "Hallazgos de la verificación".

## Global Constraints

- Rama `clientes-recompensas` (0001–0058 ya en la rama). Migración única: `supabase/migrations/0059_loyalty_redeem.sql`. La Tarea 1 la crea con las cinco cabeceras de sección (`-- === Sección N: … ===`) y cada tarea escribe **solo dentro de su sección**, para que las tareas paralelas fusionen sin choque. Si otra rama toma 0059 antes de fusionar, se renumera justo antes de fusionar.
- Commits con `git -c user.name="Luis Gutiérrez Aguilar" -c user.email="lrgahus@gmail.com" commit`, última línea `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. No tocar `.claude/`, `Logo/` ni `docs/produccion/`. No fusionar a `main`, no subir a GitHub, no tocar Supabase remoto ni producción. La migración a staging/producción solo con autorización explícita de Luis, fuera de horario y con respaldo (spec §6).
- **No se reescriben** `pay_order` (0031), `refund_order` (0032), `orders_guard` (0027), `apply_discount`/`remove_promotion` (0026) ni `set_order_customer_link` (0058). `create or replace` permitido SOLO de: `order_adjustments_guard` (copia de `0026:100-155`), `_recalc_order` (copia de `0026:268-477`), `_loyalty_earned_stamps`, `loyalty_on_close`, `loyalty_on_refund`, `loyalty_reconcile`, `loyalty_sale_stamps`, `loyalty_order_state` (copias de 0058), `sales_report` (copia **literal** de `0051:10-364`) y `sales_orders_page` (copia **literal** de `0048:533-647`). Cada copia lleva un comentario `-- Copia de <archivo>:<líneas>; cambios: …` que enumera exactamente lo añadido.
- **Sin filas `reward` el dinero es idéntico al de hoy** (prueba diferencial de la Tarea 2). Las suites `tests/db/orders_*.test.ts`, `kitchen_rounds`, `print_jobs`, `inventory_stock`, `loyalty_accrual`, `customers_*` pasan **sin modificar**. Única excepción: `tests/db/sales_reports.test.ts` y `reports_*` solo pueden **añadir** las llaves nuevas (`rewards_cents`, `rewards_count`) en sus `toEqual` exactos.
- Reglas de negocio (decididas; todo sale de `loyalty_programs`, ningún número fijo en código): canje **antes** de promociones; pieza gratis = base + opciones de grupos obligatorios (`min_select >= 1`), extras se cobran; con `reward_cap_cents` se cobra la diferencia (`least(unit, cap)`); los sellos de la venta en curso no canjean en ella; reembolso total devuelve los sellos canjeados; máximo `max_rewards_per_order` canjes por cuenta (por omisión 1); el cajero elige la pieza entre las líneas cuyo producto (o su categoría) es objetivo `reward`; permiso `reward.redeem` o PIN de gerente; la pieza regalada no suma sello salvo `reward_items_earn = true`; el premio queda como la pieza a precio normal con 100 % (o hasta el tope) de descuento en `order_items.discount_cents`.
- Orden de candados: turno (`for share`) → cuenta (`for update`) → folio (solo cobro) → cliente (`for update`). Nada que tenga el candado del cliente pide después una cuenta. Las lecturas de saldo y reservas van en sentencias **posteriores** al `for update` del cliente (READ COMMITTED ve lo confirmado por otros).
- **Falla cerrada** solo para el débito del canje en el cierre; acumulación y reversas siguen en falla abierta (`loyalty_failures`, patrón `0058:738-807`). Todo insert del libro desde disparador lleva `on conflict do nothing`.
- Funciones: `security definer`, `set search_path = ''`, `_caller_membership`, `has_permission`, `_assert_branch_in_org`, errores exactos `forbidden` (42501), `invalid`, `not_found`, `conflict`, `stale`, `no_open_shift` (P0001); públicas con `revoke all … from public, anon, authenticated; grant execute … to authenticated, service_role;` y en `AUTHENTICATED_FUNCTIONS` (`tests/db/privileges.test.ts`); internas sin `grant` a `authenticated`.
- `access_log` nunca lleva teléfono: eventos `reward_redeemed` / `reward_removed` con `detail` = id de la fila `reward`.
- Textos solo en `src/i18n/messages/es.json` y `en.json` con las mismas llaves (`tests/i18n/messages.test.ts`), salvo etiquetas del ticket (`src/lib/print/types.ts`) y del CSV (`t("es","en")` en `src/lib/reports/export.ts`). Estilos con `src/components/ui/classes.ts`.
- Base de pruebas: `npx supabase start`; tras editar 0059, `npx supabase db reset` (solo local).

## Hallazgos de la verificación (insumo técnico contra el código real)

1. `orders_loyalty_on_close` (0058:767-771) solo se dispara con `new.customer_id is not null`: la defensa "filas `reward` sin cliente → `conflict`" exige recrear el disparador sin esa condición (Tarea 4).
2. `loyalty_sale_stamps` (0058:931-937) corta el saldo en el `earn` de la venta o en `closed_at`; `closed_at` es el `clock_timestamp()` tomado **antes** del cierre (0031:225), así que en una venta sin `earn` (solo la pieza gratis) el `redeem` quedaría fuera y el recibo mostraría los sellos sin descontar. Se corrige el corte (Tarea 4).
3. `_loyalty_earned_stamps` (0058:643-676) no conoce los canjes: hay que restar las piezas regaladas cuando `reward_items_earn = false` (Tarea 4). Esto elimina el ajuste manual **−(N+1)** del piloto (`docs/CLIENTES.md:66`).
4. `_loyalty_insert_reversal` (0058:703-735) sale si la venta no tuvo `earn`: la devolución del canje necesita su propia función (`_loyalty_insert_redeem_reversal`) llamada por `loyalty_on_refund` y `loyalty_reconcile` (Tarea 4).
5. El desglose de descuentos vive también en `sales_orders_page` (0048:533-647, nunca reemplazada; alimenta el CSV de órdenes), no solo en `sales_report` (Tarea 5).
6. `set_order_customer_link` no necesita reescribirse: el disparador nuevo `orders_reward_customer_lock` rechaza el cambio de cliente con canjes (Tarea 1).
7. `loyalty_ledger.adjustment_id` ya existe sin FK y el índice único `(org_id, adjustment_id) where kind='redeem'` ya existe (0058:204, 240-241); la FK la pone la Tarea 1. Solo cabe **una** fila `redeem_reversal` por venta (`loyalty_ledger_reversal_uq`): con varios canjes se devuelve la suma en una fila.
8. `_consume_subject_authorization` (0030:70-80) exige motivo no vacío: el canje con PIN pide motivo.
9. `pay_order` ya cierra cuentas de total 0 sin pagos (`tests/db/orders_pay.test.ts:444`) y la caja ya arma un borrador vacío con total 0 (`newDraft`, `src/lib/orders/checkout-state.ts:47`).
10. `same_sale_redeem` ya existe en el programa y en `/clientes/programa` (0058:171; `ProgramForm.tsx:211`) pero honrarlo permitiría saldos negativos fuera de reversas (spec §3). Este plan **no** lo honra y deshabilita el interruptor (decisión a confirmar).

## Review Focus

- Dos cajas canjean al mismo cliente a la vez con saldo para un solo premio: exactamente una gana, la otra recibe `conflict`, y el saldo nunca se reserva dos veces. (Tarea 3, prueba de concurrencia.)
- El cajero cambia la línea canjeada después del canje (otro guisado, extras, baja `qty`, la anula o la borra): el importe del canje sigue a la pieza o queda en 0, nunca supera el precio de una pieza y el cobro nunca falla por `orders_guard`. (Tarea 2, pruebas por caso y propiedades 2, 5 y 8.)
- Cuenta que solo trae la pieza gratis (total $0): se cobra sin pagos, con folio, descuenta los sellos y el recibo muestra los sellos ya descontados. (Tarea 4, "total 0"; Tarea 6, recibo.)
- Cambiar o quitar el cliente de una cuenta con canje reservado (por la función, por `service_role` o por la pantalla): `conflict`, y la pantalla no ofrece **Quitar cliente** mientras haya canjes. (Tarea 1 y Tarea 8.)
- Cambiar el programa entre el canje y el cobro (sellos requeridos, tope, apagarlo, quitar el producto de los canjeables): se cobra con lo copiado al canjear (`stamps_cost`, `cap_cents`) y el canje reservado no desaparece. (Tarea 2 tope; Tarea 4 `stamps_cost`.)

## Dependencias y paralelismo

| Ola | Tareas | Paralelo en worktrees (archivos disjuntos) |
|---|---|---|
| 1 | T1 esquema y esqueleto de 0059 | No (crea el archivo con las secciones). |
| 2 | T2 `_recalc_order`, T5 reportes, T6 TS núcleo | **Sí, las tres.** T2 y T5 escriben secciones distintas de 0059 (2 y 5) y pruebas propias; T5 es la única que toca `tests/db/sales_reports.test.ts` y `src/lib/reports/*`; T6 es la única que toca `es.json`/`en.json`, `src/lib/orders/*`, `src/lib/print/*`. Todas dependen de T1. |
| 3 | T3 canje y estado de canje | No. Depende de T2 (sección 3 de 0059, `privileges.test.ts`). |
| 4 | T4 cierre, reembolso, recibo; T7 servicio y acciones TS | **Sí, T4 ∥ T7.** T4: sección 4 de 0059 + `tests/db/loyalty_redeem_close.test.ts` + `tests/db/loyalty_ledger_property.test.ts`. T7: `src/lib/customers/*`, `src/app/caja/customer-actions.ts`, sus pruebas. Ambas dependen de T3; T7 además de T6. |
| 5 | T8 UI de canje | No. Depende de T5, T6 y T7 (JSON fusionado). |
| 6 | T9 verificación completa y documentación | No. Depende de todas. |
| 7 | T10 revisión independiente obligatoria | No. Depende de T9. |

---

### Task 1: 0059 sección 1 — columnas de canje, checks, guardia y bloqueo del cliente

**Files:**
- Create: `supabase/migrations/0059_loyalty_redeem.sql` (cabecera de reglas en español como 0058; cabeceras vacías de las secciones 2–5), `tests/db/loyalty_reward_schema.test.ts`
- Modify: `docs/diagramas/base-de-datos.mmd`

**Interfaces (Produces):**
- `order_adjustments`: `item_id uuid null`, `customer_id uuid null`, `stamps_cost integer null check (stamps_cost between 1 and 100)`; `order_adjustments_item_fk (org_id, item_id) references order_items (org_id, id) on delete cascade`; `order_adjustments_customer_fk (org_id, customer_id) references customers (org_id, id)`.
- Checks: antes de escribir, leer los nombres reales con `select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.order_adjustments'::regclass` (el check en línea de `kind` de `0025:80` se llama por omisión `order_adjustments_kind_check`). Borrar `order_adjustments_kind_check` y `order_adjustments_kind_ck` y crear `order_adjustments_kind_ck` con: las tres ramas de `0025:97-113` cada una con `and item_id is null and customer_id is null and stamps_cost is null`, más la rama `kind = 'reward' and item_id is not null and customer_id is not null and stamps_cost is not null and name_snapshot is not null and created_by is not null and promotion_id is null and percent_bps is null and value_cents is null` (motivo opcional). Reemplazar `order_adjustments_cap_ck` (`0026:90-96`) por `case when kind = 'discount' then (cap_cents is null) = (authorized_by is null) when kind = 'reward' then true else cap_cents is null end`.
- Índices: `order_adjustments_reward_customer_idx on (org_id, customer_id) where kind = 'reward'`, `order_adjustments_reward_item_idx on (order_id, item_id) where kind = 'reward'`.
- `order_adjustments_guard`: copia de `0026:100-155` + `item_id`, `customer_id`, `stamps_cost` en la lista de columnas inmutables.
- `loyalty_ledger_adjustment_fk foreign key (org_id, adjustment_id) references order_adjustments (org_id, id)` (acción por omisión).
- Función de disparador `orders_reward_customer_lock()` + `create trigger orders_reward_customer_lock before update of customer_id on public.orders for each row when (old.customer_id is distinct from new.customer_id)`: `conflict` (P0001) si existe fila `reward` de esa cuenta. Sin desactivar guardias ni rellenar filas (columnas nuevas nulas cumplen las ramas viejas).

- [ ] **Step 1: Pruebas rojas** en `tests/db/loyalty_reward_schema.test.ts` (inserciones con `service_role`/`pg`; cuenta abierta con `freshOrder`/`addOk`, cliente insertado con `service_role`): (a) fila `reward` válida (`item_id`, `customer_id`, `stamps_cost 10`, `name_snapshot`, `created_by`, `cap_cents 5000` sin `authorized_by`) se inserta; (b) sin `item_id`, con `percent_bps`, o `stamps_cost 101` → `23514`; fila `promotion`/`discount` con `item_id` → `23514`; (c) con la cuenta abierta: `update amount_cents` se permite; cambiar `item_id`, `customer_id` o `stamps_cost` → `conflict`; (d) `remove_item` de la línea → la fila `reward` desaparece (cascada); (e) `set_order_customer_link` a otro cliente o a `null` con canje → `conflict` y la versión no cambia; religar al **mismo** cliente → OK; `update orders set customer_id = …` con `service_role` → `conflict`; sin canjes, cambiar cliente sigue funcionando; (f) `loyalty_ledger` `redeem` con `adjustment_id` inexistente → `23503`; (g) tras cobrar, `update`/`delete` de la fila `reward` → `conflict`.
- [ ] **Step 2: Ver fallar.** Run: `npx supabase db reset && npx vitest run tests/db/loyalty_reward_schema.test.ts` → FAIL.
- [ ] **Step 3: Escribir la sección 1** y el diagrama (columnas y FK nuevas).
- [ ] **Step 4: Ver pasar.** Run: `npx supabase db reset && npx vitest run tests/db` → PASS completo, con `orders_*`, `loyalty_accrual`, `customers_*`, `isolation`, `rls_por_permiso` sin cambios.
- [ ] **Step 5: Commit** `feat(clientes): 0059 columnas de canje en order_adjustments, guardia y bloqueo de cliente`.

### Task 2: 0059 sección 2 — `_recalc_order` con el paso 1b, prueba diferencial y propiedades del dinero  *(ola 2, paralela con T5 y T6)*

**Files:**
- Modify: `supabase/migrations/0059_loyalty_redeem.sql` (sección 2)
- Create: `tests/db/helpers/prng.ts`, `tests/db/helpers/recalc-ref.ts`, `tests/db/loyalty_recalc.test.ts`, `tests/db/loyalty_recalc_property.test.ts`

**Interfaces:**
- Consumes: columnas de T1.
- Produces: `_recalc_order(p_org uuid, p_order uuid, p_version integer) returns jsonb` (misma firma, mismo retorno, mismos grants que `0026:479-482`). `tests/db/helpers/prng.ts`: `export function mulberry32(seed: number): () => number; export function propertySeed(): number /* PROPERTY_SEED o 0x5e11 */; export function propertyRuns(def: number): number /* PROPERTY_RUNS o def */`. `tests/db/helpers/recalc-ref.ts`: `export async function installRecalc0026(pg: Client): Promise<void>` (lee `supabase/migrations/0026_automatic_promotions.sql`, extrae desde `create or replace function public._recalc_order(` hasta el primer `$$;` siguiente, lo renombra a `test_ref._recalc_order_0026` y lo crea en el esquema `test_ref`) y `export async function moneySnapshot(pg: Client, org: string, order: string): Promise<unknown>` (orden: dinero y versión de `orders`; `order_items` `(id, discount_cents, tax_cents)` por id; `order_adjustments` de tipo `promotion`/`discount` `(kind, promotion_id, amount_cents)` ordenadas).
- Cambio exacto (todo lo demás, byte a byte el cuerpo de 0026): variables `v_reward_parts bigint[]`, `v_rewards bigint := 0`, `r record`, `k integer`, `v_amt bigint`; paso **1b** entre el chequeo de `v_gross` (`0026:327-329`) y el paso 2 (`:331`), que corre también con `v_n = 0`:

  ```
  v_reward_parts := case when v_n = 0 then '{}'::bigint[] else array_fill(0::bigint, array[v_n]) end;
  for r in select j.id, j.item_id, j.cap_cents, j.amount_cents from public.order_adjustments j
            where j.org_id = p_org and j.order_id = p_order and j.kind = 'reward'
            order by j.created_at, j.id loop
    k := array_position(v_ids, r.item_id);          -- null: línea anulada o inexistente
    if k is not null and v_avail[k] >= 1 then
      v_amt := least(v_units[k], coalesce(r.cap_cents::bigint, v_units[k]));
      v_avail[k] := v_avail[k] - 1; v_reward_parts[k] := v_reward_parts[k] + v_amt; v_rewards := v_rewards + v_amt;
    else v_amt := 0; end if;
    if v_amt <> r.amount_cents then update public.order_adjustments j set amount_cents = v_amt::integer
                                     where j.org_id = p_org and j.id = r.id; end if;   -- nunca delete
  end loop;
  ```
  Y tres cambios mecánicos: pesos del manual `u.t - u.p - u.r` sobre `unnest(v_totals, v_promo_parts, v_reward_parts)` y `v_base := v_gross - v_promos - v_rewards` (`:416-418`); descuento por línea `u.p + u.r + u.m` sobre `unnest(v_ids, v_promo_parts, v_reward_parts, v_manual_parts)` (`:447-449`); `v_discount := v_promos + v_rewards + v_manual` (`:459`). Comentario de cabecera: paso 1b y "canje antes de promociones".

- [ ] **Step 1: Pruebas por caso rojas** (`loyalty_recalc.test.ts`, catálogo `seedMaryKekasPromos`, filas `reward` insertadas con `service_role` y `recalcOrder`): (a) 3 pambazos tinga en una línea (pieza 7000) con 3x2 y un canje → canje 7000, sin fila `promotion`, `total_cents 14000`; (b) 4 pambazos tinga + canje → canje 7000 y 3x2 7000, total 14000; (c) pambazo tinga + extra rajas (1500) + crema (800), qty 1, canje → canje 7000, total 2300; (d) mismo con `cap_cents 5000` → canje 5000, total 4300; (e) canje y descuento manual 10 % → base del manual = bruto − canje, Σ `order_items.discount_cents` = `orders.discount_cents` = canje + manual; (f) anular la línea → fila con `amount_cents 0`, no se borra; (g) dos canjes en una línea de qty 1 → el segundo (por `created_at, id`) queda en 0; (h) cambiar el guisado de la línea a verde (5000) con `update_item` → canje 5000; (i) refresco (3500, sin grupos) → canje 3500 y su IVA por línea sobre el neto 0; (j) el cobro con `payCash` por el total funciona en (a)–(i).
- [ ] **Step 2: Prueba diferencial roja** (`loyalty_recalc.test.ts`, `describe("diferencial contra 0026")`): `installRecalc0026` en `beforeAll` (y `drop schema test_ref cascade` en `afterAll`); para ≥ 200 cuentas aleatorias **sin** filas `reward` (generador de la propiedad, semilla fija), dentro de `begin … rollback` con `pg`: `moneySnapshot` tras `public._recalc_order` igual a `moneySnapshot` tras `test_ref._recalc_order_0026` con los mismos argumentos.
- [ ] **Step 3: Propiedades rojas** (`loyalty_recalc_property.test.ts`, `mulberry32(propertySeed())`, `propertyRuns(150)` cuentas; imprimir semilla y número de caso al fallar): cuentas con 1–8 líneas, `qty` 1–6, opciones obligatorias y opcionales, 0–3 promociones de ambos tipos con prioridades, descuento manual % o monto con/sin tope, 0–3 canjes con/sin `cap_cents`; operaciones aleatorias (agregar, cambiar qty, anular, quitar línea sin enviar, insertar canje, borrar canje, quitar promoción). Tras **cada** operación: **P1** Σ `discount_cents` de líneas activas = `orders.discount_cents` = Σ `amount_cents` de `promotion` + `reward` + `discount`; **P2** `0 ≤ discount_cents ≤ line_total_cents` y `tax_cents = _line_tax(neto)`; **P3** `total = gross − discount`, `subtotal = total − tax`, `tax ≤ total`; **P4** por línea, nº de canjes con importe > 0 ≤ `qty`, y los que exceden `qty` (por `created_at, id`) valen 0; **P5** cada canje con importe > 0 vale `least(unit, cap)` con `unit` recalculado en TS desde `base_price_cents` + opciones de grupos con `min_select ≥ 1`; **P6** insertar un canje nunca sube el total y borrarlo devuelve exactamente el total anterior; **P7** sin filas `reward` el resultado es idéntico al de `_recalc_order_0026` (comparación por `moneySnapshot`); **P8** toda cuenta con líneas activas se cobra con `pay_order` por su total (con `[]` si es 0).
- [ ] **Step 4: Ver fallar.** Run: `npx supabase db reset && npx vitest run tests/db/loyalty_recalc.test.ts tests/db/loyalty_recalc_property.test.ts` → FAIL.
- [ ] **Step 5: Escribir la sección 2** y los dos ayudantes.
- [ ] **Step 6: Ver pasar.** Run: `npx supabase db reset && npx vitest run tests/db` → PASS completo; además `PROPERTY_RUNS=1000 npx vitest run tests/db/loyalty_recalc_property.test.ts` → PASS.
- [ ] **Step 7: Commit** `feat(clientes): _recalc_order calcula el canje antes de las promociones, con prueba diferencial y propiedades`.

### Task 3: 0059 sección 3 — `redeem_reward`, `remove_reward` y estado de canje de la cuenta

**Files:**
- Modify: `supabase/migrations/0059_loyalty_redeem.sql` (sección 3), `tests/db/privileges.test.ts`
- Test: `tests/db/loyalty_redeem.test.ts` (helpers `freshOrder`, `addOk`, `receipt`, `seedMaryKekasPromos`; saldo con `loyalty_adjust` del dueño)

**Interfaces (Produces):**
- Internas (sin `grant`): `_loyalty_reward_unit(p_org uuid, p_item uuid) returns bigint` (misma expresión que `0026:317-323`); `_loyalty_is_reward_target(p_org uuid, p_program uuid, p_product uuid) returns boolean` (rol `reward` por `product_id` o por `products.category_id` vigente); `_loyalty_reserved(p_org uuid, p_customer uuid) returns integer` = Σ `stamps_cost` de filas `reward` del cliente en cuentas `open`.
- `redeem_reward(p_org uuid, p_branch uuid, p_order uuid, p_expected_version integer, p_item uuid, p_reason text default null, p_authorization uuid default null) returns jsonb` → `{version, subtotal_cents, tax_cents, total_cents, discount_cents, reward_id, amount_cents}`. Orden: `_caller_membership`; `order.manage` o `forbidden`; `v_can := has_permission('reward.redeem')`; sin permiso ni comprobante → `forbidden`; `_assert_branch_in_org`; forma (`p_item`/versión nulos, motivo con control o > 200, comprobante sin motivo → `invalid`); `_lock_open_order`; cuenta sin cliente → `conflict`; cliente `for update` (anonimizado → `conflict`); programa activo; línea de la cuenta (`not_found` si no) y activa; producto canjeable; canjes en la línea < `qty`; canjes en la cuenta < `max_rewards_per_order`; `_loyalty_balance − _loyalty_reserved ≥ stamps_required` (todos `conflict`); inserta `reward` (`amount_cents 0`, `item_id`, `customer_id`, `stamps_cost = stamps_required`, `cap_cents = reward_cap_cents`, `name_snapshot` = nombre de la línea recortado a 120, `reason`, `created_by`); `_recalc_order(…, p_expected_version + 1)`; importe 0 → `invalid`; sin permiso: `_consume_subject_authorization(p_org, v_member, p_authorization, 'reward.redeem', p_order, p_expected_version, true, v_reason, v_amount)` (nulo → `forbidden`) y borrar/reinsertar la fila con `authorized_by` e importe (patrón `0026:562-580`); `access_log` `reward_redeemed`.
- `remove_reward(p_org uuid, p_branch uuid, p_order uuid, p_expected_version integer, p_reward uuid) returns jsonb` → `{version, subtotal_cents, tax_cents, total_cents, discount_cents}`: `order.manage`; `_lock_open_order`; borra la fila `reward` de esa cuenta o `conflict`; recalcula; `access_log` `reward_removed`.
- `loyalty_order_state`: copia de `0058:573-612` + llave `redeem`: `null` si no hay cliente vigente o el programa está apagado; si no `{available, reserved, rewards_in_order, max_rewards_per_order, can_redeem, options: [{item_id, amount_cents}]}` con `available = balance − reserved`, `can_redeem = available ≥ stamps_required and rewards_in_order < max_rewards_per_order`, y `options` = líneas activas de la cuenta, canjeables, con canjes < `qty`, importe `least(_loyalty_reward_unit, coalesce(reward_cap_cents, unit))` > 0, en orden `created_at, id`.

- [ ] **Step 1: Pruebas rojas** (`loyalty_redeem.test.ts`, programa activo: suma y regala la categoría Mary Kekas, 10 sellos, tope nulo; cliente con saldo 10 por ajuste): (a) cajero con `reward.redeem` canjea un pambazo tinga → importe 7000, `created_by` = cajero, `stamps_cost 10`, `access_log` `reward_redeemed` con el id de la fila; (b) `loyalty_order_state` antes: `available 10, can_redeem true, options` con la línea e importe 7000; después: `reserved 10, available 0, rewards_in_order 1, can_redeem false`; (c) cuenta sin cliente, cliente con saldo 9, refresco no canjeable, programa apagado, segundo canje con `max_rewards_per_order 1`, otro canje del mismo cliente reservado en otra cuenta abierta → `conflict` cada uno, sin filas nuevas ni versión nueva; línea de otra cuenta → `not_found`; versión vieja → `stale`; (d) producto de precio 0 sin opciones obligatorias → `invalid`; (e) con `reward_cap_cents 5000` el importe es 5000 y `cap_cents 5000`; (f) mesero (sin `reward.redeem`) sin comprobante → `forbidden`; con comprobante del dueño para la cuenta, versión, motivo "Cumpleaños" e importe 7000 → OK con `authorized_by`; comprobante con importe 6999 o versión vieja → `forbidden` y el comprobante sigue sin usar; comprobante sin motivo → `invalid`; (g) `remove_reward` → fila borrada, total vuelve al anterior, `reserved 0`; fila inexistente o de otra cuenta → `conflict`; el mesero puede quitar; (h) cancelar la cuenta con canje → `reserved 0` (las filas quedan en la cuenta cancelada); (i) **concurrencia**: saldo 10, dos cuentas abiertas del mismo cliente, `Promise.all` de dos `redeem_reward` con clientes Supabase distintos → exactamente uno `ok` y otro `conflict`; (j) cocinero → `forbidden`.
- [ ] **Step 2: Ver fallar.** Run: `npx supabase db reset && npx vitest run tests/db/loyalty_redeem.test.ts` → FAIL.
- [ ] **Step 3: Escribir la sección 3** y añadir `redeem_reward`, `remove_reward` a `AUTHENTICATED_FUNCTIONS`.
- [ ] **Step 4: Ver pasar.** Run: `npx supabase db reset && npx vitest run tests/db` → PASS completo.
- [ ] **Step 5: Commit** `feat(clientes): canjear y quitar canje en la cuenta con reserva de sellos bajo candado del cliente`.

### Task 4: 0059 sección 4 — débito al cobrar (falla cerrada), devolución en reembolso total, reconciliación, recibo y propiedades del libro  *(ola 4, paralela con T7)*

**Files:**
- Modify: `supabase/migrations/0059_loyalty_redeem.sql` (sección 4)
- Test: `tests/db/loyalty_redeem_close.test.ts`, `tests/db/loyalty_ledger_property.test.ts` (usa `tests/db/helpers/prng.ts`)

**Interfaces (Produces):**
- `_loyalty_earned_stamps`: copia de `0058:643-676`; la suma pasa a `Σ case when v_program.reward_items_earn then i.qty else greatest(0, i.qty − nº de filas reward de esa línea con amount_cents > 0) end`.
- `_loyalty_insert_redeem_reversal(p_org uuid, p_order uuid, p_refund uuid) returns integer`: misma condición de reembolso total que `0058:716-721`; si Σ `delta` de los `redeem` de la venta < 0, inserta un `redeem_reversal` con `delta = −Σ`, `refund_id`, `created_by`/`authorized_by` del reembolso, `on conflict do nothing`.
- `loyalty_on_close()`: `drop trigger orders_loyalty_on_close` y recrearlo `after update of status … when (old.status = 'open' and new.status = 'closed')`. Cuerpo: sin cliente y con filas `reward` → `conflict`; sin cliente ni filas → salir; cliente `for update` **fuera** del sub-bloque; **débito (falla cerrada, fuera del sub-bloque)**: cualquier fila `reward` con `customer_id ≠ new.customer_id` → `conflict`; por cada `reward` con `amount_cents > 0`: `loyalty_ledger(kind 'redeem', delta −stamps_cost, order_id, adjustment_id, created_by, authorized_by de la fila)` `on conflict do nothing`; después el sub-bloque de falla abierta de `0058:745-762` (earn + `last_visit_at` si no está anonimizado).
- `loyalty_on_refund()`: copia de `0058:774-802` llamando además `_loyalty_insert_redeem_reversal` dentro del mismo sub-bloque.
- `loyalty_reconcile`: copia de `0058:951-1011` que también llama `_loyalty_insert_redeem_reversal` y suma a `reversed`.
- `loyalty_sale_stamps`: copia de `0058:903-945` con corte = `max(created_at)` de los movimientos `earn`/`redeem` de esa venta, o `closed_at` si no hay.

- [ ] **Step 1: Pruebas rojas** (`loyalty_redeem_close.test.ts`, mismo programa que T3, cliente con saldo 10): (a) 3 pambazos + canje, cobrar → `redeem` −10 con `adjustment_id` = fila, `created_by` del canje; `earn` 2; con `reward_items_earn true` → `earn` 3; (b) canje con PIN → el `redeem` copia `authorized_by`; (c) **total 0**: solo un pambazo tinga canjeado, `pay_order` con `[]` → `closed`, folio, `redeem` −10, sin `earn`, `loyalty_sale_stamps` = `{customer: true, stamps: 0, required: 10}`; (d) canje con línea anulada (importe 0) y otra línea pagada → sin `redeem`; (e) `stamps_required` cambia de 10 a 8 entre canje y cobro → débito −10; apagar el programa entre canje y cobro → débito −10 igual; (f) **falla cerrada**: con `pg`, `alter table public.loyalty_ledger add constraint t_fail check (kind <> 'redeem') not valid` → `pay_order` de la cuenta con canje falla, la cuenta sigue `open` y sin pagos; una cuenta sin canje del mismo cliente se cobra y gana su `earn`; quitar la restricción; (g) defensa: con `pg` en una transacción, `alter table public.orders disable trigger orders_reward_customer_lock`, cambiar `customer_id`, reactivar → `pay_order` → `conflict`; (h) reembolso parcial → sin reversas; completar el total → `earn_reversal` −2 y `redeem_reversal` +10 (saldo como antes de la venta); reintento con el mismo `request_id` → sin duplicados; dos canjes en la venta (`max_rewards_per_order 2`) → un solo `redeem_reversal` +20; (i) falla forzada en el reembolso (`check (kind <> 'redeem_reversal')`) → reembolso hecho, `loyalty_failures(stage 'reversal')`, y tras quitarla `loyalty_reconcile` → `{earned: 0, reversed: 2}`, repetir → `{0, 0}`; (j) **concurrencia**: `Promise.all` de `redeem_reward` en la cuenta A y `pay_order` de la cuenta B (con canje previo) del mismo cliente → ambos terminan sin interbloqueo y el saldo final es el esperado; (k) `loyalty_accrual.test.ts` sigue pasando sin cambios.
- [ ] **Step 2: Propiedades rojas** (`loyalty_ledger_property.test.ts`, semilla fija, `propertyRuns(60)` secuencias sobre 2–3 clientes: abrir cuentas, ligar, agregar líneas, canjear cuando `can_redeem`, quitar canje, cobrar, reembolsar total o parcial, ajustar): **P9** saldo de cada cliente = Σ `earn` − Σ `stamps_cost` de canjes con importe > 0 en ventas cobradas + reversas + ajustes, recomputado en TS desde `orders`, `order_adjustments`, `refunds` y ajustes; `loyalty_reconcile` sobre esa base no inserta nada; **P10** en secuencias sin reembolsos ni ajustes negativos ningún saldo baja de 0 y `reserved ≤ balance` en todo momento; **P11** repetir `pay_order`, `refund_order` y `loyalty_adjust` con el mismo identificador no cambia el libro.
- [ ] **Step 3: Ver fallar.** Run: `npx supabase db reset && npx vitest run tests/db/loyalty_redeem_close.test.ts tests/db/loyalty_ledger_property.test.ts` → FAIL.
- [ ] **Step 4: Escribir la sección 4.**
- [ ] **Step 5: Ver pasar.** Run: `npx supabase db reset && npx vitest run tests/db` → PASS completo; `PROPERTY_RUNS=300 npx vitest run tests/db/loyalty_ledger_property.test.ts` → PASS.
- [ ] **Step 6: Commit** `feat(clientes): el cobro descuenta los sellos canjeados con falla cerrada y el reembolso total los devuelve`.

### Task 5: 0059 sección 5 — canjes en reportes y CSV  *(ola 2, paralela con T2 y T6)*

**Files:**
- Modify: `supabase/migrations/0059_loyalty_redeem.sql` (sección 5), `src/lib/reports/service.ts`, `src/lib/reports/export.ts`, `tests/db/sales_reports.test.ts` (solo llaves nuevas), `tests/lib/reports-export.test.ts`, `tests/lib/reports-load.test.ts`
- Test: `tests/db/sales_reports_rewards.test.ts`

**Interfaces (Produces):**
- `sales_report`: copia literal de `0051:10-364` con: en `summary`, `adj` añade `rewards` (Σ `amount_cents` de `reward`) y `rewards_n` (cuántas filas `reward` con importe > 0) y el objeto añade `'rewards_cents'`, `'rewards_count'`; en `staff`, CTE `rw` (por `created_by` de filas `reward` con importe > 0 de las ventas del periodo: `n`, `amount`), `ids` une `rw.m`, y cada fila añade `'rewards_count'`, `'rewards_cents'`. Mismos grants.
- `sales_orders_page`: copia literal de `0048:533-647` con `rewards` en el `lateral adj` y `'rewards_cents'` en cada fila. Mismos grants.
- TS: `SummaryReport.rewardsCents`, `SummaryReport.rewardsCount`, `StaffRow.rewardsCount`, `StaffRow.rewardsCents`, `OrderSaleRow.rewardsCents` (leídos con `int(...)`); CSV de órdenes con columna `t("Recompensas", "Rewards")` entre "Promociones" y "Descuento manual".

- [ ] **Step 1: Pruebas rojas:** (DB) venta con canje (fila `reward` insertada con `service_role`, `created_by` = cajero) + promoción + manual, cobrada → `summary`: `promotions_cents + manual_discount_cents + rewards_cents = discount_cents` y `rewards_count 1`; `staff`: fila del cajero con `rewards_count 1`, `rewards_cents 7000` aunque no haya cobrado; `sales_orders_page`: la fila trae `rewards_cents 7000`; reporte por producto: el pambazo tiene `discount_cents` con el canje; (TS) el CSV en es y en trae la columna nueva en su lugar; `loadReports` mapea las llaves nuevas.
- [ ] **Step 2: Ver fallar.** Run: `npx supabase db reset && npx vitest run tests/db/sales_reports_rewards.test.ts tests/lib/reports-export.test.ts tests/lib/reports-load.test.ts` → FAIL.
- [ ] **Step 3: Escribir la sección 5**, los tipos/CSV y añadir `rewards_cents: 0`, `rewards_count: 0` a los `toEqual` exactos de `sales_reports.test.ts` (nada más).
- [ ] **Step 4: Ver pasar.** Run: `npx supabase db reset && npx vitest run tests/db/sales_reports*.test.ts tests/db/reports_*.test.ts tests/lib && npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(clientes): canjes en el resumen, por empleado y en el CSV de órdenes`.

### Task 6: TS núcleo — tipo `reward`, `discountBase`, recibo y panel de ajustes  *(ola 2, paralela con T2 y T5)*

**Files:**
- Modify: `src/lib/orders/service.ts` (`OrderAdjustment`, columnas de `getOrder` `:764`), `src/lib/orders/account-state.ts` (`discountBase` `:329`, nueva `visibleRewards`), `src/lib/print/types.ts` (etiqueta `reward`), `src/lib/print/receipt.ts` (`body`), `src/app/caja/venta/[id]/_components/SaleReceipt.tsx`, `src/app/caja/cuenta/[id]/_components/AdjustmentsPanel.tsx`, `src/i18n/messages/es.json`, `en.json`, fixtures con `adjustments` (`tests/lib/print/fixtures.ts`, `tests/lib/orders-account-state.test.ts`, `tests/db/orders_checkout_service.test.ts`: añadir `item_id: null, stamps_cost: null`)
- Test: `tests/lib/orders-account-state.test.ts`, `tests/lib/print/receipt.test.ts`, `tests/components/adjustments-panel.test.ts` (patrón `tests/components/account-print.test.ts`)

**Interfaces (Produces):**
- `OrderAdjustment.kind: "promotion" | "discount" | "promotion_removed" | "reward"`; campos nuevos `item_id: string | null`, `stamps_cost: number | null`.
- `discountBase(order) = gross − Σ promotion − Σ reward`.
- `visibleRewards(order: Pick<OrderDetail, "adjustments">): OrderAdjustment[]` (filas `reward` en el orden de `getOrder`, también las de importe 0).
- Etiquetas de ticket `reward: "Recompensa"` / `"Reward"`; recibo y cuenta imprimen `"<reward>: <name>"  -$X` por canje con importe > 0, después de las promociones.
- `AdjustmentsPanel` prop opcional `onRemoveReward?: ActionHandler<[rewardId: string]>`; muestra cada canje ("Recompensa: Pambazo −$70.00"; importe 0 → "Canje sin efecto"); botón "Quitar canje" solo si la prop existe y la cuenta está abierta. Llaves `caja.account.adjustments.reward` ("Recompensa: {name}" / "Reward: {name}"), `rewardNoEffect` ("Canje sin efecto: la pieza ya no está en la cuenta" / "Reward without effect: the item is no longer on the account"), `removeReward` ("Quitar canje" / "Remove reward"), `removingReward` ("Quitando…" / "Removing…"); `title` pasa a "Promociones, recompensas y descuento" / inglés equivalente.

- [ ] **Step 1: Pruebas rojas:** `discountBase({gross_cents: 30000, adjustments: [promoción 7000, reward 7000]}) === 16000`; `discountScope` usa esa base; `visibleRewards` conserva el orden y excluye otros tipos; recibo con un canje de 7000 trae `"Recompensa: Pambazo"` y `-$70.00` y el total sin cambios de formato; canje de importe 0 no se imprime; sin canjes el texto del recibo es idéntico al de hoy (fixture actual); en en `"Reward: Pambazo"`; el panel en es muestra "Recompensa: Pambazo" y "Canje sin efecto", y sin `onRemoveReward` no muestra el botón.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/orders-account-state.test.ts tests/lib/print tests/components/adjustments-panel.test.ts` → FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib tests/components tests/i18n && npx supabase db reset && npx vitest run tests/db/orders_service.test.ts tests/db/orders_checkout_service.test.ts && npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(clientes): el canje en la cuenta, el recibo y la base del descuento manual`.

### Task 7: Servicio y acciones de canje  *(ola 4, paralela con T4)*

**Files:**
- Modify: `src/lib/customers/types.ts`, `src/lib/customers/service.ts`, `src/app/caja/customer-actions.ts`
- Test: `tests/lib/customers-actions.test.ts`, `tests/db/customers_service.test.ts`

**Interfaces:**
- Consumes: RPC de T3; `TotalsChange` (`src/lib/orders/service.ts`); `reasonOf` (`src/lib/customers/validate.ts`).
- Produces:
  ```ts
  // types.ts
  export type RedeemOption = { itemId: string; amountCents: number };
  export type RedeemState = { available: number; reserved: number; rewardsInOrder: number; maxRewardsPerOrder: number; canRedeem: boolean; options: RedeemOption[] };
  export type OrderLoyaltyState = { programActive: boolean; stampsRequired: number; customer: CustomerSummary | null; redeem: RedeemState | null };
  export type RewardChange = TotalsChange & { rewardId: string; amountCents: number };
  // service.ts (ctx: OrderCtx)
  export function redeemReward(ctx, input: { orderId: string; expectedVersion: number; itemId: string; reason: string | null; authorizationId: string | null }): Promise<CustomerResult<RewardChange>>;
  export function removeReward(ctx, input: { orderId: string; expectedVersion: number; rewardId: string }): Promise<CustomerResult<TotalsChange>>;
  // customer-actions.ts — validan forma ANTES de pedir contexto
  export async function redeemRewardAction(raw: unknown): Promise<CustomerResult<RewardChange>>; // {orderId, version, itemId, reason|null, authorizationId|null}; order.manage
  export async function removeRewardAction(raw: unknown): Promise<CustomerResult<TotalsChange>>; // {orderId, version, rewardId}; order.manage
  ```
- `getOrderLoyalty` mapea `redeem` (camelCase; `null` tal cual).
- [ ] **Step 1: Pruebas rojas:** acciones: `orderId`/`itemId` no UUID, versión 0 o 1.5, motivo con tabulador, `authorizationId` sin motivo → `invalid` sin pedir contexto; envían `p_reason null` cuando no hay motivo; contra la base: `getOrderLoyalty` trae `redeem.options[0].amountCents 7000`; `redeemReward` devuelve `rewardId` y `amountCents`; `removeReward` devuelve los totales; `conflict` llega como `"conflict"`.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/customers-actions.test.ts tests/db/customers_service.test.ts` → FAIL.
- [ ] **Step 3: Implementar** (envoltorio `run(label, permission, fn)` existente en `customer-actions.ts`).
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib tests/db/customers_service.test.ts && npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(clientes): servicio y acciones de canje en caja`.

### Task 8: UI de canje en la cuenta, programa y reportes

**Files:**
- Create: `src/lib/customers/redeem-view.ts` (puro)
- Modify: `src/lib/orders/account-state.ts` (`AuthIntent`/`AuthSnapshot`/`snapshotScope` con `reward`, nueva `rewardScope`), `src/app/caja/cuenta/[id]/page.tsx` (`"reward.redeem"` en `ACCOUNT_PERMISSIONS`), `src/app/caja/cuenta/[id]/_components/AccountScreen.tsx`, `OrderLines.tsx` (botón por línea), `CustomerPanel.tsx`, `src/app/clientes/_components/ProgramForm.tsx`, `src/app/reportes/_components/Breakdown.tsx` (`StaffBlock`), `src/i18n/messages/es.json`, `en.json`
- Test: `tests/lib/customers-redeem-view.test.ts`, `tests/lib/orders-account-state.test.ts`, `tests/components/customer-panel.test.ts`, `tests/components/clientes.test.ts`, `tests/components/reports-interactive.test.ts`

**Interfaces:**
- Consumes: T6 (`visibleRewards`, `onRemoveReward`), T7 (acciones, `RedeemState`), `ManagerAuthDialog` con `permissionKey "reward.redeem"`, `subjectId` = id de la cuenta, `subjectVersion`, `subjectReason`, `subjectAmountCents` = importe de la opción.
- Produces:
  ```ts
  // redeem-view.ts
  export function redeemOptionFor(s: OrderLoyaltyState | null, lineId: string): RedeemOption | null; // solo con redeem.canRedeem
  export function unlinkBlocked(s: OrderLoyaltyState | null): boolean;                             // redeem.rewardsInOrder > 0
  // account-state.ts
  AuthIntent |= { kind: "reward"; itemId: string; amountCents: number; reason: string; openedVersion: number };
  AuthSnapshot |= { kind: "reward"; line: OrderLine; amountCents: number; scope: ReceiptScope };
  export function rewardScope(order: OrderDetail, itemId: string, reason: string, amountCents: number): ReceiptScope | null; // null si la cuenta no está abierta, motivo vacío o la línea no está activa; seen = JSON [order.id, itemId, qty, line_total_cents, amountCents]
  ```
- Comportamiento: botón **Canjear premio** ("Redeem reward") en cada línea con opción, con el importe ("Gratis −$70.00"); con `reward.redeem` confirma ("¿Regalar 1 Pambazo? Usa 10 sellos") y canjea; sin el permiso pide motivo y abre `ManagerAuthDialog` (mismo flujo de comprobante retenido que el descuento: `planReceiptUse`, `planAuthorized`). Tras canjear o quitar se vuelven a leer la cuenta y el estado de lealtad. `AdjustmentsPanel` recibe `onRemoveReward`. `CustomerPanel`: "Disponibles para canjear: N" (= `available`, nunca negativo) y, con canjes en la cuenta, **Quitar cliente** deshabilitado con "Quita el canje para cambiar de cliente". `ProgramForm`: el texto `clientes.program.stage2` se reemplaza por `redeemHelp` ("El cajero canjea desde la cuenta, eligiendo la pieza entre las que se regalan.") y el interruptor `sameSaleRedeem` queda deshabilitado con `sameSaleSoon` ("Por ahora los sellos de la venta en curso no sirven para canjear en ella."). `StaffBlock`: "Canjes: {count} · {amount}" cuando `rewardsCount > 0`.
- [ ] **Step 1: Pruebas rojas:** `redeemOptionFor` con `canRedeem false` → null, con la línea en `options` → la opción, otra línea → null; `unlinkBlocked`; `rewardScope` con línea anulada → null y con motivo vacío → null; `authSnapshot` de una intención `reward` con la línea vigente; `snapshotScope` cambia si cambia `qty`; el panel muestra "Disponibles para canjear: 0" con saldo −3; con canje el botón Quitar cliente está deshabilitado; `ProgramForm` con `sameSaleRedeem` deshabilitado; `StaffBlock` en es y en; textos en es y en.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/customers-redeem-view.test.ts tests/lib/orders-account-state.test.ts tests/components/customer-panel.test.ts tests/components/clientes.test.ts tests/components/reports-interactive.test.ts` → FAIL.
- [ ] **Step 3: Implementar** (leer antes la guía de componentes cliente y acciones en `node_modules/next/dist/docs/`).
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib tests/components tests/i18n && npx tsc --noEmit && npx eslint --ignore-pattern ".claude/**" src/app/caja src/app/clientes src/app/reportes src/lib tests` → PASS.
- [ ] **Step 5: Commit** `feat(clientes): canjear premio desde la cuenta, con PIN de gerente si falta permiso`.

### Task 9: Verificación completa, recorrido local y documentación

**Files:**
- Modify: `docs/CLIENTES.md` (canje real; quitar el ajuste −(N+1) del flujo normal y dejarlo como corrección), `docs/RECORRIDO_CLIENTES.md`, `docs/REPORTES.md` (columnas nuevas), `docs/PILOTO.md`, `docs/PRE_PRODUCCION.md` (aplicar 0059 fuera de horario con respaldo; ventas de total $0 no se reembolsan por monto → ajuste manual; `same_sale_redeem` deshabilitado), `docs/HISTORIAL.md`, `PROJECT_CONTEXT.md`, `docs/diagramas/base-de-datos.mmd` si quedó pendiente

- [ ] **Step 1: Verificación automática.** Run: `npx tsc --noEmit && npx eslint --ignore-pattern ".claude/**" . && npx supabase db reset && npx vitest run && npm run build` → todo PASS. Además `PROPERTY_RUNS=1000 npx vitest run tests/db/loyalty_recalc_property.test.ts` y `PROPERTY_RUNS=300 npx vitest run tests/db/loyalty_ledger_property.test.ts` → PASS. `git diff 78e0af6 --stat -- tests/db/orders_* tests/db/loyalty_accrual.test.ts tests/db/customers_*` → sin cambios.
- [ ] **Step 2: Recorrido SOLO local** (`npm run dev`, caja vinculada, cajero con PIN): programa con kekas que suman y se regalan, 10 sellos, tope $60; cliente con 10 sellos; 3 pambazos en 3x2 + **Canjear premio** → paga 2, tope cobra la diferencia; cobrar; recibo muestra la recompensa y "Sellos: 0/10" (más lo ganado); mesero canjea con PIN de gerente; canje en una cuenta y el mismo cliente en otra → la segunda no ofrece el botón; **Quitar cliente** deshabilitado con canje; reembolso total devuelve los sellos (ficha); cuenta solo con la pieza gratis se cobra con $0; reporte por empleado muestra el canje; CSV de órdenes trae la columna. Capturas a 375 px y escritorio; consola sin errores. Bugs pequeños: corregir con prueba; grandes: reportar.
- [ ] **Step 3:** Escribir la documentación con lo comprobado y lo **no** verificado (impresión física, staging, producción).
- [ ] **Step 4: Commit** `docs(clientes): guía, recorrido y verificación de la Etapa 2`.

### Task 10: Revisión independiente obligatoria

**Files:**
- Modify: los que señale la revisión (cada arreglo con su prueba); `docs/PRE_PRODUCCION.md` (hallazgos diferidos)

- [ ] **Step 1:** Despachar un revisor nuevo (superpowers:requesting-code-review, modelo más capaz, sin contexto de la implementación) sobre `git diff 78e0af6..HEAD`, con la spec, este plan y esta lista: (1) el cuerpo de `_recalc_order` difiere de `0026:268-477` solo en el paso 1b y los tres cambios mecánicos (`diff` textual); (2) orden de candados y ausencia de ciclos (`redeem_reward`, `pay_order`+`loyalty_on_close`, `refund_order`+`loyalty_on_refund`, `loyalty_reconcile`, `loyalty_adjust`); (3) el débito del canje no está dentro de ningún `exception when others` y todo insert de disparador lleva `on conflict do nothing`; (4) las copias de `sales_report`, `sales_orders_page` y funciones de 0058 son literales salvo lo enumerado; (5) el comprobante se canjea al final y no se gasta en ningún rechazo; (6) teléfono fuera de `access_log`, respuestas y reportes; (7) huecos de prueba frente al Review Focus.
- [ ] **Step 2:** Corregir críticos e importantes con prueba roja primero; volver a correr la verificación completa de la Tarea 9, Step 1.
- [ ] **Step 3:** Si hubo críticos, segunda pasada del revisor sobre los arreglos. Registrar lo diferido en `docs/PRE_PRODUCCION.md`.
- [ ] **Step 4: Commit** `fix(clientes): hallazgos de la revisión independiente de la Etapa 2` (o `docs(clientes): revisión independiente de la Etapa 2 sin hallazgos`).

## Self-review

- **Cobertura de la spec (E2):** fila `reward` (T1); paso en `_recalc_order` antes de promociones y no-op sin filas, prueba diferencial contra copia literal de 0026 (T2); pruebas de propiedad con semilla fija P1–P8 (T2) y P9–P11 (T4); `redeem_reward`/`remove_reward`, reserva bajo candado del cliente, permiso `reward.redeem` o PIN, registro de quién canjeó (T3); `orders_reward_customer_lock` (T1); `loyalty_on_close` con débito de falla cerrada y la pieza gratis sin sello (T4); reversa del canje en reembolso total (T4); reportes con categoría de canje, copia literal de `sales_report` 0051 (T5); `discountBase` y recibo (T6); UI de canje (T7, T8); revisión independiente obligatoria (T10). Fuera: tarjeta QR (E3), ARCO/retención/vencimiento (E4).
- **Nombres consistentes:** `redeem_reward`, `remove_reward`, `_loyalty_reward_unit`, `_loyalty_is_reward_target`, `_loyalty_reserved`, `_loyalty_insert_redeem_reversal`, `orders_reward_customer_lock`; TS `RedeemOption`, `RedeemState`, `RewardChange`, `redeemReward`, `removeReward`, `redeemRewardAction`, `removeRewardAction`, `visibleRewards`, `redeemOptionFor`, `unlinkBlocked`, `rewardScope`.
- **Decisiones que fija este plan y Luis debe confirmar:** ver la lista del informe de entrega (también en `docs/PRE_PRODUCCION.md` tras la Tarea 9).
