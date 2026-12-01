# Clientes y sellos — Etapa 1 (sin tocar el dinero) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que la caja identifique al cliente por teléfono, lo ligue a la cuenta abierta y le acredite sellos al cobrar según el programa que configura el dueño, con lista y ficha de clientes, línea "Sellos X/N" en el recibo y reversa en reembolso total; el canje real queda para la Etapa 2.

**Architecture:** Una sola migración `0058_customers_loyalty.sql` (tablas, permisos, funciones `security definer` y dos disparadores de falla abierta, sin tocar `_recalc_order`, `pay_order`, `refund_order`, `orders_guard` ni `order_adjustments`) + normalizador puro de teléfono + servicio TS en `src/lib/customers/` (caja con `OrderCtx`, administración con contexto propio) + panel de cliente en la cuenta y el cobro + pantallas `/clientes`, `/clientes/[id]`, `/clientes/programa` + línea en el recibo.

**Tech Stack:** Next.js 16 App Router (leer `node_modules/next/dist/docs/` antes de escribir páginas o acciones; `PageProps<"/ruta">`, acciones de servidor), TypeScript, Supabase/Postgres con RLS, next-intl es/en, Vitest (pruebas de base contra Supabase LOCAL en Docker).

**Spec:** `docs/superpowers/specs/2026-11-30-clientes-recompensas-design.md` (sección 5, E1). Insumos técnicos: notas de sesión `recon-clientes.md` y `diseno-tecnico-recompensas.md` (la segunda corrige a la primera: la migración es **0058**, `sales_report` vigente es 0051, RLS de ventas por permiso es 0055).

## Global Constraints

- Rama `clientes-recompensas` (cortada de `main` con 0001–0057). Migración única de la etapa: `supabase/migrations/0058_customers_loyalty.sql`; las Tareas 2–5 la escriben por secciones, en orden. Si otra rama toma 0058 antes de fusionar, se renumera justo antes de fusionar.
- Commits con `git -c user.name="Luis Gutiérrez Aguilar" -c user.email="lrgahus@gmail.com" commit`, última línea del mensaje `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. No tocar `.claude/` ni `Logo/`. No fusionar a `main`, no subir a GitHub, no tocar Supabase remoto ni producción.
- **Sin dinero:** no se reescriben `_recalc_order`, `pay_order`, `refund_order`, `orders_guard`, `order_adjustments_guard` ni `sales_report`. Las suites `tests/db/orders_*.test.ts`, `sales_reports*.test.ts` y `kitchen_rounds.test.ts` pasan **sin modificar** (salvo listas exactas de permisos por puesto, Tarea 2).
- **Falla abierta:** los disparadores de acumulación y reversa nunca lanzan hacia el cobro ni el reembolso: sub-bloque `exception when others` que escribe en `loyalty_failures` y, si eso también falla, `raise warning` (patrón exacto de `inventory_consume_on_send`, `0054:518-579`). Todo insert del libro desde disparador lleva `on conflict do nothing` (corren dentro de los sub-bloques `exception when unique_violation` de `0031:254-273` y `0032:240-249`).
- Orden de candados: turno (`for share`) → cuenta (`for update`) → folio → cliente (`for update`). Nada que tenga el candado del cliente pide después una cuenta.
- Funciones: `security definer`, `set search_path = ''`, `_caller_membership(p_org)` (`0015:200`), `has_permission`, `_assert_branch_in_org` (`0015:223`) cuando reciben sucursal; errores exactos `forbidden` (42501), `invalid`, `not_found`, `conflict`, `stale`, y el nuevo `rate_limited` (P0001). `revoke all ... from public, anon, authenticated; grant execute ... to authenticated, service_role;` y cada una en `AUTHENTICATED_FUNCTIONS` (`tests/db/privileges.test.ts:18`).
- Tablas con `org_id`, FK compuestas `(org_id, x)`, `unique (org_id, id)`; RLS de solo lectura con `customer_access(org_id)`; sin escritura directa para `authenticated`.
- Permisos: `customer.manage` (dueño/gerente, **solo cuentas con correo**, como `reports.view`), `reward.redeem` (cajero sí, mesero no; se usa en E2), `loyalty.adjust` (dueño/gerente; desde caja con PIN de gerente).
- Privacidad: el cliente es teléfono E.164 + nombre de pila opcional + constancia de consentimiento. El teléfono **nunca** va a `access_log`, reportes, CSV, recibo ni respuestas de caja (solo `phone_last4`, mostrado `••••1234`). Cajero y mesero no listan clientes.
- Todo parametrizable por el dueño: ningún producto, categoría ni número fijo en el código fuera de los valores por omisión de la tabla (10 sellos, 1 premio por cuenta, 10 sellos por venta, sin vencimiento, promociones sí suman, pieza gratis no suma, sellos de la venta en curso no canjean).
- Textos solo en `src/i18n/messages/es.json` y `en.json` con las mismas llaves (`tests/i18n/messages.test.ts`), salvo las etiquetas del ticket, que viven en `src/lib/print/types.ts`. Estilo con `src/components/ui/classes.ts` (guardias `tests/lib/design/*`).
- Base de datos de pruebas: `npx supabase start` y, tras editar 0058, `npx supabase db reset` (solo local).

## Review Focus

- Un error dentro de `loyalty_on_close` o `loyalty_on_refund` (programa roto, cliente bloqueado, lo que sea) deja la venta cobrada o el reembolso hecho y una fila en `loyalty_failures`; `loyalty_reconcile` la recupera sin duplicar. (Tarea 4, pruebas "falla forzada".)
- El mismo teléfono tecleado como `998 123 4567`, `+52 1 998 123 4567`, `044 998 123 4567` o `52 998 123 4567` encuentra al mismo cliente y nunca crea un duplicado. (Tarea 1 valores exactos; Tarea 3 prueba de alta duplicada.)
- Un cajero o mesero no puede volcar clientes: `select` directo a `customers` devuelve 0 filas, `customer_list`/`customer_detail` dan `forbidden`, y la búsqueda se corta con `rate_limited` tras 20 fallos en 10 minutos. (Tareas 2, 3, 5.)
- Cambiar el programa (productos que suman, apagarlo) después de una venta no cambia los sellos ya ganados; reembolso parcial no toca sellos; venta sin cliente o programa apagado no acumula. (Tarea 4.)
- Ligar cliente a una cuenta cerrada, cancelada, de otra sucursal o con versión vieja falla (`conflict`/`not_found`/`stale`) y no cambia la cuenta. (Tarea 3.)

## Dependencias y paralelismo

| Ola | Tareas | Puede correr en paralelo (worktrees, archivos disjuntos) |
|---|---|---|
| 1 | T1 teléfono, T2 esquema, T11 menú, T12 aviso | **Sí, las cuatro.** T11 es la única que toca `es.json`/`en.json` en esta ola. |
| 2 | T3 funciones de caja | No (misma migración que T2). Depende de T2. |
| 3 | T4 acumulación y reversa | No (misma migración). Depende de T3. |
| 4 | T5 funciones de administración, T6 servicio y acciones de caja | **Sí, T5 ∥ T6.** T5: solo migración + `tests/db/loyalty_admin.test.ts` + `privileges.test.ts`. T6 no toca la migración ni `privileges.test.ts`. Ambas dependen de T4; T6 además de T1. |
| 5 | T7 servicio admin, T8 panel de caja, T9 recibo | **Sí, las tres.** T8 es la única que toca `es.json`/`en.json`. T7 depende de T5 y T6; T8 y T9 de T6. |
| 6 | T10 pantallas `/clientes` | No. Depende de T7, T8 (JSON fusionado) y T11. |
| 7 | T13 verificación y documentación final | No. Depende de todas. |

---

### Task 1: Normalizador de teléfono E.164

**Files:**
- Create: `src/lib/customers/phone.ts`
- Test: `tests/lib/customers-phone.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type PhoneResult = { ok: true; e164: string } | { ok: false };
  export function normalizePhone(raw: unknown): PhoneResult;
  export function phoneLast4(e164: string): string;          // últimos 4 dígitos
  export function maskPhone(last4: string | null): string;    // "••••1234"; null → "••••"
  export const E164 = /^\+[1-9][0-9]{7,14}$/;                 // mismo patrón que el check de la base
  ```
- Reglas: recortar; solo se aceptan dígitos, espacios, `-`, `.`, `(`, `)` y un `+` inicial (cualquier otra cosa → inválido). Con `+`: los dígitos deben cumplir `E164`; si empiezan con `52`, aplica la regla mexicana a lo que sigue (10 dígitos, o `1` + 10). Sin `+`: 10 dígitos → `+52`; 12 que empiezan con `52` → `+52` + resto; 13 que empiezan con `521` → `+52` + últimos 10; 13 que empiezan con `044`/`045` → quitar 3; 12 que empiezan con `01` → quitar 2. El número nacional mexicano resultante debe cumplir `^[2-9][0-9]{9}$`. Sin libphonenumber.

- [ ] **Step 1: Escribir las pruebas rojas** con estos valores exactos:
  - `→ "+529981234567"`: `"998 123 4567"`, `"(998) 123-4567"`, `"998.123.4567"`, `"529981234567"`, `"5219981234567"`, `"+52 1 998 123 4567"`, `"+52 998 123 4567"`, `"0449981234567"`, `"0459981234567"`, `"019981234567"`, `"  9981234567  "`.
  - `→ "+14155552671"`: `"+1 415 555 2671"`; `→ "+442079460958"`: `"+44 20 7946 0958"`.
  - `{ ok: false }`: `""`, `"   "`, `null`, `42`, `"12345"`, `"99812345678"` (11), `"0981234567"`, `"1981234567"`, `"+0123456789"`, `"+1234567"` (7), `"+1234567890123456"` (16), `"998-123-456a"`, `"+52 998 123 456"`, `"+52 0 998 123 4567"`, `"1234567890123456"` (16 dígitos: futuro código de tarjeta, no es teléfono), `"++529981234567"`.
  - Todo resultado `ok` cumple `E164`. `phoneLast4("+529981234567") === "4567"`; `maskPhone("4567") === "••••4567"`; `maskPhone(null) === "••••"`.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/customers-phone.test.ts` → FAIL (módulo inexistente).
- [ ] **Step 3: Implementar** `src/lib/customers/phone.ts` (puro, sin imports de servidor).
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib/customers-phone.test.ts && npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(clientes): normalizador de teléfono E.164 con pruebas`.

### Task 2: Migración 0058, sección 1 — tablas, permisos, RLS y guardias

**Files:**
- Create: `supabase/migrations/0058_customers_loyalty.sql` (cabecera de reglas en español como 0053/0054/0057, y sección "Tablas y permisos"), `tests/db/customers_schema.test.ts`
- Modify: `tests/db/schema.test.ts` (`SEEDED_PERMISSIONS`, `:18`), `tests/db/privileges.test.ts` (`AUTHENTICATED_FUNCTIONS` + `customer_access`), `tests/db/isolation.test.ts` (`seedOrgData` y `PROBE_ROWS` para las 5 tablas), listas exactas por puesto donde existan (`tests/db/register_org.test.ts`, `tests/db/permissions.test.ts`: correr y ajustar solo lo que enumere el cajero o "todos los permisos"), `src/lib/auth/permission-rules.ts` (`EMAIL_ONLY_PERMISSIONS` + `"customer.manage"`), `tests/lib/permission-rules.test.ts`, `docs/diagramas/base-de-datos.mmd`

**Interfaces (Produces):**
- `customers(id, org_id, phone_e164 text null check '^\+[1-9][0-9]{7,14}$', display_name text null (recortado, 1..60, sin caracteres de control), is_staff bool not null default false, consent_at timestamptz not null, consent_notice_version text not null check '^[0-9]{4}-[0-9]{2}-[0-9]{2}$', consent_by uuid not null, created_by uuid not null, created_at default clock_timestamp(), last_visit_at null, anonymized_at null)`; `unique (org_id, id)`, `unique (org_id, phone_e164)`; FK compuestas de `consent_by`/`created_by` a `memberships` como `refunds.created_by` (`0028:48-77`); check `(anonymized_at is null) = (phone_e164 is not null)` y `anonymized_at is null or display_name is null`.
- `orders_customer_fk foreign key (org_id, customer_id) references customers (org_id, id) on delete restrict not valid;` y luego `alter table public.orders validate constraint orders_customer_fk;`. Índice `orders_customer_closed_idx on orders (org_id, customer_id, closed_at desc) where customer_id is not null`.
- `loyalty_programs(id, org_id unique, active bool default false, stamps_required int default 10 check 1..100, reward_cap_cents int null check 1..10000000, max_rewards_per_order int default 1 check 1..10, max_stamps_per_order int default 10 check 1..100, stamps_expire_days int null check 1..3650, promo_items_earn bool default true, reward_items_earn bool default false, same_sale_redeem bool default false, updated_by uuid null, updated_at timestamptz)`, todos `not null` salvo los marcados null. Sin fila = programa apagado con valores por omisión.
- `loyalty_targets(id, org_id, program_id, role text check in ('earn','reward'), product_id null, category_id null)`, check `num_nonnulls(product_id, category_id) = 1`, `unique nulls not distinct (program_id, role, product_id, category_id)`, FK compuestas a `loyalty_programs` (cascade), `products`, `categories`.
- `loyalty_ledger(id, org_id, customer_id, kind text check in ('earn','redeem','earn_reversal','redeem_reversal','adjust'), delta int check (delta <> 0 and delta between -1000 and 1000), order_id null, refund_id null, adjustment_id uuid null (sin FK: la pone E2), reason text null (1..200, sin control), request_id uuid null, created_by null, authorized_by null, created_at default clock_timestamp())`. Checks por tipo: `earn` delta>0 + order_id, sin refund/request; `earn_reversal` delta<0 + order_id + refund_id; `redeem` delta<0 + order_id + adjustment_id; `redeem_reversal` delta>0 + order_id + refund_id; `adjust` reason + created_by + request_id, sin order_id. Únicos parciales: `(org_id, order_id) where kind='earn'`, `(org_id, adjustment_id) where kind='redeem'`, `(org_id, order_id, kind) where kind in ('earn_reversal','redeem_reversal')`, `(org_id, request_id) where kind='adjust'`; índice `(org_id, customer_id, created_at)`. FK del cliente `on delete restrict`.
- `loyalty_failures(id, org_id, stage text check in ('earn','reversal'), order_id null, refund_id null, message text 1..500, created_at)`; índice `(org_id, created_at desc)`.
- Índice `access_log_member_recent_idx on access_log (org_id, membership_id, created_at desc)` (lo usa el límite de búsquedas).
- `customer_access(p_org uuid) returns boolean` = copia de `inventory_access` (`0053:85-106`) con `'customer.manage'`; `grant execute ... to authenticated, service_role`.
- Guardias: `loyalty_ledger_guard` (UPDATE/DELETE → `conflict`, salvo cascada de `orgs`; copia de `inventory_ledger_guard`, `0054:218-238`); `customers_guard` (BEFORE UPDATE: `org_id`, `id`, `created_by`, `created_at`, `consent_*` inmutables; `anonymized_at` no vuelve a nulo; BEFORE DELETE solo en cascada de `orgs`).
- RLS: `select` con `customer_access(org_id)` en las 5 tablas; `grant select` a `authenticated`; nada más.
- Permisos: `insert into public.permissions (key) values ('customer.manage'), ('reward.redeem'), ('loyalty.adjust');` `seed_role_permissions` = copia literal de `0042:23-45` + `cashier → 'reward.redeem'`; bloque `-- relleno:inicio`/`-- relleno:fin` (dueño y gerente las tres; cajero `reward.redeem`; `on conflict do nothing`); `_role_permissions_email_only` = copia de `0053:58-70` con `'customer.manage'` en la lista, más el `delete` de concesiones a puestos con PIN.

- [ ] **Step 1: Pruebas rojas** en `tests/db/customers_schema.test.ts`: (a) negocio nuevo: dueño tiene las 3, gerente las 3, cajero solo `reward.redeem` de las nuevas, mesero y cocina ninguna; (b) ejecutar el bloque `relleno` (leído del archivo entre las marcas, como `inventory_costing.test.ts`) dos veces no falla ni duplica; (c) dar `customer.manage` a `cashier` → `forbidden` (42501); (d) checks: teléfono `"9981234567"` sin `+` → rechazo; `display_name` de 61 → rechazo; ledger `earn` con delta −1 → rechazo; `adjust` sin `request_id` → rechazo; segundo `earn` de la misma cuenta → `unique_violation`; (e) UPDATE y DELETE del libro con `service_role` → `conflict`; borrar el negocio borra todo en cascada; (f) `customers`: cambiar `created_at` → `conflict`; anonimizar (phone y nombre a nulo + `anonymized_at`) se permite y volver `anonymized_at` a nulo → `conflict`; (g) FK `orders_customer_fk` existe y está validada (`pg_constraint.convalidated = true`); (h) cajero con sesión propia: `select` de `customers`, `loyalty_ledger`, `loyalty_programs` → 0 filas aunque existan; dueño con correo → las ve; cuenta interna `@staff.invalid` con el permiso → 0 filas; (i) INSERT directo con `authenticated` → rechazado.
- [ ] **Step 2: Ver fallar.** Run: `npx supabase db reset && npx vitest run tests/db/customers_schema.test.ts` → FAIL.
- [ ] **Step 3: Escribir la sección 1 de 0058** y actualizar `SEEDED_PERMISSIONS` (`"customer.manage"`, `"loyalty.adjust"`, `"reward.redeem"` en orden alfabético), `AUTHENTICATED_FUNCTIONS` (`customer_access`), `seedOrgData`/`PROBE_ROWS` (siguiendo los comentarios de `isolation.test.ts`: dejar libre la llave única de `loyalty_programs` para la fila de ataque), `EMAIL_ONLY_PERMISSIONS` y su prueba (`isGrantable("cashier", "customer.manage") === false`, `isGrantable("cashier", "reward.redeem") === true`), diagrama.
- [ ] **Step 4: Ver pasar.** Run: `npx supabase db reset && npx vitest run tests/db tests/lib/permission-rules.test.ts` → PASS completo (incluye `orders_*` sin cambios).
- [ ] **Step 5: Commit** `feat(clientes): migración 0058 con tablas de clientes y sellos, permisos y RLS`.

### Task 3: Migración 0058, sección 2 — funciones de caja (búsqueda, alta, vínculo, estado)

**Files:**
- Modify: `supabase/migrations/0058_customers_loyalty.sql` (sección "Caja"), `tests/db/privileges.test.ts`
- Test: `tests/db/customers_caja.test.ts` (helpers `freshOrder`, `addOk`, `payCash` de `tests/db/helpers/orders.ts`; `createOrgMember` de `tests/db/helpers.ts`)

**Interfaces (Produces), todas `jsonb`:**
- Interna `_loyalty_balance(p_org uuid, p_customer uuid) returns integer` = `coalesce(sum(delta), 0)`.
- Interna `_loyalty_customer_json(p_org uuid, p_customer uuid) returns jsonb` → `{id, display_name, phone_last4, is_staff, balance, stamps, stamps_required, program_active}` con `stamps = greatest(0, balance)` y valores del programa (o los de omisión si no hay fila). **Nunca** el teléfono completo.
- Interna `_customer_rate_check(p_org uuid, p_member uuid)`: `rate_limited` si la membresía tiene ≥ 20 eventos `customer_lookup_miss` o `customer_register_duplicate` en los últimos 10 minutos, o ≥ 120 `customer_lookup` + fallos en 10 minutos.
- `customer_lookup(p_org uuid, p_branch uuid, p_phone text)` — `order.manage`; `p_phone` debe cumplir el patrón E.164 (`invalid`); primero `_customer_rate_check`; cliente no anonimizado → `{found: true, customer: <json>}` y `access_log` `customer_lookup` con `detail` = id del cliente; si no → `{found: false}` y `customer_lookup_miss` con `detail` nulo.
- `customer_register(p_org uuid, p_branch uuid, p_phone text, p_display_name text, p_notice_version text)` — `order.manage`; valida teléfono, nombre (nulo o 1..60 recortado, sin control) y versión (`invalid`); `_customer_rate_check`; inserta con `consent_at = now()`, `consent_by = created_by = membresía`; teléfono ya registrado (se comprueba **antes** de insertar) → anota `customer_register_duplicate` y devuelve `{created: false}` sin `customer` (sin `raise`, para que el evento no se deshaga y cuente para el límite); si no existe → `{created: true, customer: <json>}` + `customer_registered`. Choque concurrente de la llave única → `conflict`.
- `set_order_customer_link(p_org uuid, p_branch uuid, p_order uuid, p_expected_version integer, p_customer uuid)` — `order.manage`; `p_customer` nulo = desligar; `_lock_open_order` (`0025:368-407`); cliente del negocio y no anonimizado o `not_found`; fija `customer_id`; si `customer_name` es nulo y el cliente tiene nombre, lo copia; `version + 1`. → `{version, customer_id, customer_name}`. (La E2 añadirá aquí el `conflict` por canjes reservados.)
- `loyalty_order_state(p_org uuid, p_branch uuid, p_order uuid)` — `order.manage` o `payment.take`; cuenta de esa sucursal o `not_found` → `{program_active, stamps_required, customer: <json> | null}`.

- [ ] **Step 1: Pruebas rojas** (`customers_caja.test.ts`): (a) mesero registra `+529981234567` con nombre "Ana" → `created: true`, `phone_last4 "4567"`, sin campo con el teléfono completo en ninguna respuesta (buscar `"+52"` en el JSON serializado); `consent_by` = su membresía; (b) segundo registro del mismo teléfono → `created: false` y ninguna fila nueva; (c) lookup encuentra/no encuentra; `access_log` tiene `customer_lookup` con id y `customer_lookup_miss` sin detalle; ningún `detail` del negocio contiene `"998"`; (d) 20 búsquedas fallidas seguidas → la 21.ª `rate_limited`; otra membresía sigue pudiendo; (e) cocinero → `forbidden`; sucursal ajena → `forbidden`; teléfono `"9981234567"` → `invalid`; (f) vínculo: versión vieja → `stale`; cuenta cobrada → `conflict`; cliente de otro negocio → `not_found`; vínculo correcto sube la versión en 1, copia "Ana" a `customer_name` solo si estaba nulo; desligar con `null` deja `customer_id` nulo y conserva el nombre; (g) `loyalty_order_state` sin programa → `program_active false, stamps_required 10, customer null`; ligada → trae el cliente con `stamps 0`.
- [ ] **Step 2: Ver fallar.** Run: `npx supabase db reset && npx vitest run tests/db/customers_caja.test.ts` → FAIL.
- [ ] **Step 3: Escribir la sección 2** y añadir `customer_lookup`, `customer_register`, `set_order_customer_link`, `loyalty_order_state` a `AUTHENTICATED_FUNCTIONS` (las internas con `revoke all` y sin `grant`).
- [ ] **Step 4: Ver pasar.** Run: `npx supabase db reset && npx vitest run tests/db` → PASS.
- [ ] **Step 5: Commit** `feat(clientes): búsqueda, alta y vínculo de cliente a la cuenta abierta`.

### Task 4: Migración 0058, sección 3 — acumulación al cobrar, reversa, ajuste y reconciliación

**Files:**
- Modify: `supabase/migrations/0058_customers_loyalty.sql` (sección "Sellos"), `tests/db/privileges.test.ts`
- Test: `tests/db/loyalty_accrual.test.ts` (helpers `seedMaryKekasPromos` para el 3x2, `payCash`, `freshOrder`; reembolsos con `refund_order` como en `orders_refund.test.ts`)

**Interfaces (Produces):**
- Interna `_loyalty_earned_stamps(p_org uuid, p_order uuid) returns integer`: 0 si no hay programa activo; si no, Σ `qty` de líneas **activas** cuyo producto está en `loyalty_targets` rol `earn` (por `product_id`, o por `products.category_id` vigente); si `promo_items_earn = false`, excluye las líneas cuyo producto es objetivo (`promotion_targets.product_id`) de una promoción con fila `promotion` en `order_adjustments` de esa cuenta; resultado `least(·, max_stamps_per_order)`.
- Disparador `orders_loyalty_on_close` `AFTER UPDATE OF status ON orders FOR EACH ROW WHEN (old.status = 'open' AND new.status = 'closed' AND new.customer_id IS NOT NULL)` → `loyalty_on_close()`: en sub-bloque de falla abierta, bloquea el cliente `for update`, calcula sellos, si > 0 inserta `earn` (`created_by = new.closed_by`) `on conflict do nothing`, y fija `customers.last_visit_at = new.closed_at`. Falla → `loyalty_failures(stage 'earn', order_id)`.
- Disparador `refunds_loyalty_on_refund` `AFTER INSERT ON refunds` → `loyalty_on_refund()`: falla abierta; actúa solo si la venta tiene cliente, `total_cents > 0` y Σ `refunds.amount_cents` de la venta ≥ `total_cents`; bloquea el cliente; si hay `earn` de la venta, inserta `earn_reversal` con `delta = −earn.delta`, `refund_id = new.id` `on conflict do nothing`. Falla → `loyalty_failures(stage 'reversal', order_id, refund_id)`. (La rama `redeem_reversal` es de E2.)
- `loyalty_adjust(p_org uuid, p_customer uuid, p_delta integer, p_reason text, p_request_id uuid, p_authorization uuid default null)` → `{ledger_id, balance, stamps}`: requiere `order.manage` o `customer_access`; y `loyalty.adjust`, o un comprobante canjeado con `_consume_subject_authorization(p_org, member, p_authorization, 'loyalty.adjust', p_customer, 0, false, reason, abs(p_delta))` (firma `0030:70-80`; versión 0 y no requerida porque el sujeto es el cliente); `delta` −100..100 y ≠ 0, motivo 1..200 sin control, `request_id` no nulo (`invalid`); cliente del negocio no anonimizado (`not_found`/`conflict`) bloqueado `for update`; repetir el `request_id` con los mismos datos devuelve la misma fila, con otros → `conflict`; `access_log` `loyalty_adjusted` con detalle = id de la fila. El comprobante se canjea al final.
- `loyalty_sale_stamps(p_org uuid, p_branch uuid, p_order uuid)` — `payment.take`; venta cobrada de esa sucursal o `not_found` → `{customer: false}` o `{customer: true, stamps, required}` con `stamps = greatest(0, Σ delta del cliente con created_at ≤ el created_at del earn de esa venta, o ≤ closed_at si no hubo earn)` (reimprimir da el mismo número).
- `loyalty_reconcile(p_org uuid)` — `customer_access`; recorre las cuentas citadas en `loyalty_failures` del negocio: inserta `earn` faltante (stage earn) y `earn_reversal` faltante (stage reversal, venta con reembolso total) con los mismos índices únicos → `{earned: n, reversed: n}`. Idempotente.

- [ ] **Step 1: Pruebas rojas** (`loyalty_accrual.test.ts`), con programa activo que hace sumar la categoría de kekas, 10 sellos:
  - 3 kekas + 1 refresco ligadas a cliente y cobradas → `earn` delta 3, `last_visit_at` = `closed_at`; sin cliente → ningún movimiento; programa apagado → ninguno.
  - Línea anulada no suma; 3x2 (`seedMaryKekasPromos`) suma 3 con `promo_items_earn true` y 0 de esas líneas con `false`.
  - 15 kekas con `max_stamps_per_order 10` → 10.
  - Repetir `pay_order` con el mismo `request_id` → sigue habiendo un solo `earn`.
  - Cambiar los objetivos o apagar el programa después del cobro → el saldo no cambia.
  - **Falla forzada:** con `pg` (superusuario local) `alter table public.loyalty_ledger add constraint t_fail check (false) not valid` antes de cobrar → el cobro devuelve folio y la cuenta queda `closed`; hay 1 fila en `loyalty_failures(stage 'earn')`; quitar la restricción y `loyalty_reconcile` → `{earned: 1, reversed: 0}`; repetir → `{earned: 0, reversed: 0}`.
  - Reembolso parcial → sin reversa; completar el total con un segundo reembolso → `earn_reversal` −3, saldo 0; reintentar `refund_order` con el mismo `request_id` → sin duplicado. Falla forzada igual en el reembolso → reembolso hecho + `loyalty_failures(stage 'reversal')` + reconciliación.
  - Saldo negativo: saldo 3, ajuste −3 "canje manual", luego reembolso total → saldo −3 y `stamps` 0 en `loyalty_order_state`.
  - `loyalty_adjust`: cajero sin permiso y sin comprobante → `forbidden`; con comprobante de gerente para `|delta| = 10` y motivo exacto → OK con `authorized_by`; comprobante con otro importe → `forbidden` y no se gasta; delta 0 o 101 → `invalid`; mismo `request_id` → misma fila; dueño con `customer_access` lo hace sin comprobante.
  - `loyalty_sale_stamps` → `{customer: true, stamps: 3, required: 10}` y el mismo número tras un ajuste posterior; venta sin cliente → `{customer: false}`; mesero → `forbidden`.
  - `tests/db/orders_pay.test.ts`, `orders_refund.test.ts` pasan sin cambios.
- [ ] **Step 2: Ver fallar.** Run: `npx supabase db reset && npx vitest run tests/db/loyalty_accrual.test.ts` → FAIL.
- [ ] **Step 3: Escribir la sección 3** y añadir `loyalty_adjust`, `loyalty_sale_stamps`, `loyalty_reconcile` a `AUTHENTICATED_FUNCTIONS`.
- [ ] **Step 4: Ver pasar.** Run: `npx supabase db reset && npx vitest run tests/db` → PASS completo.
- [ ] **Step 5: Commit** `feat(clientes): sellos al cobrar con falla abierta, reversa por reembolso total, ajuste y reconciliación`.

### Task 5: Migración 0058, sección 4 — funciones de administración  *(paralela con T6)*

**Files:**
- Modify: `supabase/migrations/0058_customers_loyalty.sql` (sección "Administración"), `tests/db/privileges.test.ts`
- Test: `tests/db/loyalty_admin.test.ts`

**Interfaces (Produces), todas con `customer_access(p_org)` o `forbidden`:**
- `loyalty_program_save(p_org uuid, p_config jsonb)` con `p_config = {active, stamps_required, reward_cap_cents|null, max_rewards_per_order, max_stamps_per_order, stamps_expire_days|null, promo_items_earn, reward_items_earn, same_sale_redeem, earn: {products: uuid[], categories: uuid[]}, reward: {products: uuid[], categories: uuid[]}}`: mismos rangos que los checks; ≤ 500 ids por lista, sin repetidos; ids de otro negocio → `invalid`; `active = true` sin ningún objetivo `earn` → `invalid`. Inserta o actualiza el programa (`updated_by`, `updated_at`), reemplaza los objetivos de ambos roles, `access_log` `loyalty_program_saved`. Devuelve el mismo objeto normalizado.
- `customer_list(p_org uuid, p_query text, p_limit integer, p_offset integer)` → `{total, rows: [{id, display_name, phone_e164, is_staff, balance, stamps, last_visit_at, created_at}]}`; `p_query` nulo, o solo dígitos (≥ 4) → `phone_e164 like '%' || dígitos || '%'`, o texto → `display_name ilike` con `%`/`_` escapados; excluye anonimizados; orden `last_visit_at desc nulls last, created_at desc, id`; `p_limit` 1..100.
- `customer_detail(p_org uuid, p_customer uuid)` → `{customer: {id, display_name, phone_e164, is_staff, consent_at, consent_notice_version, created_at, last_visit_at, balance, stamps}, ledger: [{id, kind, delta, order_id, folio, reason, created_at, created_by_name, authorized_by_name}] (últimos 200), sales: [{order_id, folio, closed_at, total_cents}] (últimas 100 cobradas)}`; `not_found` si no es del negocio o está anonimizado; `access_log` `customer_viewed`.
- `customer_update(p_org uuid, p_customer uuid, p_display_name text, p_is_staff boolean)` → `{id, display_name, is_staff}`; bloquea el cliente; anonimizado → `conflict`.

- [ ] **Step 1: Pruebas rojas:** (a) guardar configuración válida y leerla por RLS (`loyalty_programs`, `loyalty_targets`) idéntica; guardar otra vez reemplaza objetivos sin duplicar; (b) `stamps_required` 0 o 101, `max_rewards_per_order` 11, producto de otro negocio, `active` sin `earn` → `invalid` y nada cambia; (c) gerente con correo puede; cajero, mesero y cuenta `@staff.invalid` con el permiso → `forbidden` en las cuatro funciones; (d) lista: búsqueda `"4567"` y `"an"` encuentran a "Ana"; `"a%"` no comodín; paginación `total` correcto; (e) ficha: libro con `folio` de la venta y nombre de quien autorizó; ventas solo cobradas del cliente; otro negocio → `not_found`; (f) `customer_update` marca `is_staff` y cambia nombre; nombre de 61 → `invalid`.
- [ ] **Step 2: Ver fallar.** Run: `npx supabase db reset && npx vitest run tests/db/loyalty_admin.test.ts` → FAIL.
- [ ] **Step 3: Escribir la sección 4** y añadir las 4 funciones a `AUTHENTICATED_FUNCTIONS`.
- [ ] **Step 4: Ver pasar.** Run: `npx supabase db reset && npx vitest run tests/db` → PASS.
- [ ] **Step 5: Commit** `feat(clientes): configuración del programa, lista y ficha de clientes en la base`.

### Task 6: Servicio TS de clientes y acciones de caja  *(paralela con T5)*

**Files:**
- Create: `src/lib/customers/types.ts`, `src/lib/customers/errors.ts`, `src/lib/customers/validate.ts`, `src/lib/customers/notice.ts`, `src/lib/customers/service.ts` (sin `server-only`), `src/app/caja/customer-actions.ts` (`"use server"`)
- Modify: `src/lib/orders/service.ts` (`OrderDetail.customer_id: string | null` y `customer_id` en la lista de columnas de `getOrder`, `:708`), fixtures que construyen `OrderDetail`/`SaleDetail` (p. ej. `tests/lib/print/fixtures.ts`) con `customer_id: null`
- Test: `tests/lib/customers-validate.test.ts`, `tests/lib/customers-actions.test.ts` (patrón de `tests/lib/inventory-stock-actions.test.ts`), `tests/db/customers_service.test.ts` (servicio contra la base real, patrón `tests/db/print_stations_service.test.ts`)

**Interfaces:**
- Consumes: `normalizePhone`, `phoneLast4` (T1); RPC de T3/T4; `OrderCtx`, `mapRpcError` (`src/lib/orders/errors.ts`), `requireOrderCtx` (`src/lib/orders/context.ts`).
- Produces:
  ```ts
  // types.ts
  export type CustomerSummary = { id: string; displayName: string | null; phoneLast4: string | null; isStaff: boolean; balance: number; stamps: number; stampsRequired: number; programActive: boolean };
  export type OrderLoyaltyState = { programActive: boolean; stampsRequired: number; customer: CustomerSummary | null };
  export type SaleStamps = { stamps: number; required: number };
  // errors.ts
  export type CustomerErrorKey = OrderErrorKey | "rate_limited";
  export type CustomerResult<T> = { ok: true; data: T } | { ok: false; error: CustomerErrorKey };
  export function mapCustomerRpcError(e: { code?: string; message?: string } | null | undefined): CustomerErrorKey; // "rate_limited" por mensaje; lo demás, mapRpcError
  // notice.ts
  export const CUSTOMER_NOTICE_VERSION = "2026-11-30";
  // validate.ts
  export function displayNameOf(v: unknown): string | null | undefined; // undefined = inválido; "" → null; recorta; 1..60 sin control
  export function stampDeltaOf(v: unknown): number | null;             // entero −100..100, ≠ 0
  export function reasonOf(v: unknown): string | null;                 // 1..200 sin control
  // service.ts (ctx: OrderCtx)
  export function lookupCustomer(ctx, phoneE164: string): Promise<CustomerResult<CustomerSummary | null>>;
  export function registerCustomer(ctx, input: { phoneE164: string; displayName: string | null }): Promise<CustomerResult<{ created: boolean; customer: CustomerSummary | null }>>;
  export function linkCustomer(ctx, orderId: string, expectedVersion: number, customerId: string | null): Promise<CustomerResult<{ version: number; customerId: string | null; customerName: string | null }>>;
  export function getOrderLoyalty(ctx, orderId: string): Promise<CustomerResult<OrderLoyaltyState>>;
  export function adjustStamps(ctx: { db: SupabaseClient; orgId: string }, input: { customerId: string; delta: number; reason: string; requestId: string; authorizationId: string | null }): Promise<CustomerResult<{ ledgerId: string; balance: number; stamps: number }>>;
  export function getSaleStamps(ctx, orderId: string): Promise<CustomerResult<SaleStamps | null>>;
  // customer-actions.ts — validan forma ANTES de pedir contexto; ninguna recibe orgId
  export async function lookupCustomerAction(rawPhone: unknown): Promise<CustomerResult<CustomerSummary | null>>;          // order.manage
  export async function registerCustomerAction(raw: unknown): Promise<CustomerResult<{ created: boolean; customer: CustomerSummary | null }>>; // {phone, displayName, consent: true}
  export async function linkCustomerAction(raw: unknown): Promise<CustomerResult<{ version: number; customerId: string | null; customerName: string | null }>>; // {orderId, version, customerId|null}
  export async function orderLoyaltyAction(rawOrderId: unknown): Promise<CustomerResult<OrderLoyaltyState>>;
  export async function adjustStampsAction(raw: unknown): Promise<CustomerResult<{ ledgerId: string; balance: number; stamps: number }>>; // {customerId, delta, reason, requestId, authorizationId|null}
  ```
- [ ] **Step 1: Pruebas rojas:** `mapCustomerRpcError({code:"P0001", message:"rate_limited"}) === "rate_limited"` y `{code:"42501"}` → `"forbidden"`; `displayNameOf("  Ana ")==="Ana"`, `("")===null`, `("a".repeat(61))===undefined`, `("A\tna")===undefined`; `stampDeltaOf(0|101|1.5|"3")===null`, `(-100)===-100`; acciones: teléfono `"123"` → `invalid` sin llamar al contexto; `registerCustomerAction` sin `consent: true` → `invalid`; `linkCustomerAction` con versión 0 → `invalid`; el registro envía `p_notice_version "2026-11-30"` y el teléfono normalizado; contra la base: el servicio mapea las respuestas a `CustomerSummary` en camelCase y `getOrder` trae `customer_id`.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/customers-validate.test.ts tests/lib/customers-actions.test.ts tests/db/customers_service.test.ts` → FAIL.
- [ ] **Step 3: Implementar** los archivos (mismo envoltorio `run(label, permission, fn)` que `src/app/caja/checkout-actions.ts:42-55`, con `CustomerResult`).
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib tests/db/customers_service.test.ts tests/db/orders_service.test.ts && npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(clientes): servicio de clientes y acciones de caja`.

### Task 7: Contexto, servicio y acciones de administración  *(paralela con T8 y T9)*

**Files:**
- Create: `src/lib/customers/program.ts` (puro), `src/lib/customers/admin-context.ts` (`server-only`), `src/lib/customers/admin-service.ts` (sin `server-only`), `src/app/clientes/actions.ts` (`"use server"`)
- Test: `tests/lib/customers-program.test.ts`, `tests/lib/customers-admin-context.test.ts` (patrón `tests/lib/inventory-context.test.ts`), `tests/lib/customers-admin-actions.test.ts`, `tests/db/customers_admin_service.test.ts`

**Interfaces:**
- Consumes: T5 (RPC), T6 (`CustomerResult`, `mapCustomerRpcError`, `adjustStamps`, `displayNameOf`, `stampDeltaOf`, `reasonOf`).
- Produces:
  ```ts
  // program.ts
  export type TargetSet = { products: string[]; categories: string[] };
  export type ProgramConfig = { active: boolean; stampsRequired: number; rewardCapCents: number | null; maxRewardsPerOrder: number; maxStampsPerOrder: number; stampsExpireDays: number | null; promoItemsEarn: boolean; rewardItemsEarn: boolean; sameSaleRedeem: boolean; earn: TargetSet; reward: TargetSet };
  export const DEFAULT_PROGRAM: ProgramConfig; // false, 10, null, 1, 10, null, true, false, false, vacíos
  export function parseProgramInput(raw: unknown): ProgramConfig | null; // mismos rangos que la base; dedup; ≤500; active sin earn → null
  export function toRpcConfig(c: ProgramConfig): Record<string, unknown>;   // snake_case de loyalty_program_save
  // admin-context.ts
  export type CustomersCtx = { db: SupabaseClient; orgId: string };
  export function customersCtxFrom(session, device, orgId?: string | null): Promise<CustomerResult<CustomersCtx>>; // sesión, rechaza ctx.staff, has_permission customer.manage
  export function requireCustomersCtx(orgId?: string | null): Promise<CustomerResult<CustomersCtx>>;
  // admin-service.ts (ctx: CustomersCtx)
  export type CustomerRow = { id: string; displayName: string | null; phoneE164: string; isStaff: boolean; stamps: number; lastVisitAt: string | null; createdAt: string };
  export function listCustomers(ctx, q: { query: string | null; page: number }): Promise<CustomerResult<{ total: number; rows: CustomerRow[]; pageSize: 50 }>>;
  export function getCustomerDetail(ctx, id: string): Promise<CustomerResult<CustomerDetail>>; // forma de customer_detail en camelCase
  export function getProgram(ctx): Promise<CustomerResult<{ config: ProgramConfig; failures: number }>>; // RLS; sin fila → DEFAULT_PROGRAM; failures = filas de loyalty_failures
  export function loadProgramChoices(ctx): Promise<CustomerResult<{ products: { id: string; name: string; categoryId: string; active: boolean }[]; categories: { id: string; name: string }[] }>>;
  export function saveProgram(ctx, c: ProgramConfig): Promise<CustomerResult<ProgramConfig>>;
  export function updateCustomer(ctx, id: string, input: { displayName: string | null; isStaff: boolean }): Promise<CustomerResult<null>>;
  export function reconcile(ctx): Promise<CustomerResult<{ earned: number; reversed: number }>>;
  // actions.ts: saveProgramAction(orgId?, raw), updateCustomerAction(orgId?, raw), adjustCustomerStampsAction(orgId?, raw), reconcileAction(orgId?) — orgId solo elige entre negocios propios
  ```
- [ ] **Step 1: Pruebas rojas:** `parseProgramInput` acepta `DEFAULT_PROGRAM`, rechaza `stampsRequired` 0/101, `maxRewardsPerOrder` 11, `rewardCapCents` 0, `stampsExpireDays` 3651, ids no UUID, 501 productos, `active` sin `earn`; deduplica ids; `toRpcConfig` produce las llaves exactas de T5. Contexto: sin sesión → `unauthenticated`; cuenta de PIN → `forbidden`; sin permiso → `forbidden`. Acciones: entrada inválida → `invalid` sin contexto. Contra la base: guardar y leer da lo mismo; lista y ficha mapean bien; `reconcile` devuelve conteos.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/customers-program.test.ts tests/lib/customers-admin-context.test.ts tests/lib/customers-admin-actions.test.ts tests/db/customers_admin_service.test.ts` → FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Ver pasar.** Run: los mismos + `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(clientes): servicio y acciones de administración de clientes y programa`.

### Task 8: Panel de cliente en la cuenta y en el cobro  *(paralela con T7 y T9)*

**Files:**
- Create: `src/lib/customers/panel-view.ts` (puro), `src/app/caja/cuenta/[id]/_components/CustomerPanel.tsx`, `src/app/caja/cuenta/[id]/_components/StampsAdjustForm.tsx`
- Modify: `src/app/caja/cuenta/[id]/page.tsx` (carga `getOrderLoyalty`; añade `"loyalty.adjust"` a `ACCOUNT_PERMISSIONS`), `src/app/caja/cuenta/[id]/_components/AccountScreen.tsx` (renderiza `CustomerPanel` junto a `CustomerField`, `:834`), `src/app/caja/cuenta/[id]/cobrar/page.tsx` y `cobrar/_components/CheckoutScreen.tsx` (resumen de solo lectura), `src/i18n/messages/es.json` y `en.json` (`caja.customerPanel.*`, `caja.errors.rate_limited`)
- Test: `tests/lib/customers-panel-view.test.ts`, `tests/components/customer-panel.test.ts` (patrón `tests/components/account-print.test.ts`: `renderToString` con `NextIntlClientProvider`)

**Interfaces:**
- Consumes: acciones de T6 (`lookupCustomerAction`, `registerCustomerAction`, `linkCustomerAction`, `orderLoyaltyAction`, `adjustStampsAction`), `maskPhone` (T1), `ManagerAuthDialog` (`src/components/ManagerAuthDialog.tsx`) con sujeto = id del cliente, motivo y `subjectAmountCents = |delta|`, sin versión.
- Produces:
  ```ts
  export type PanelMode = "hidden" | "search" | "linked";
  export function panelMode(s: OrderLoyaltyState): PanelMode; // apagado y sin cliente → hidden; con cliente → linked; si no → search
  export function stampsText(c: { stamps: number; stampsRequired: number }): { text: string; ready: boolean }; // {stamps:7,stampsRequired:10} → {"7/10", false}; 12/10 → {"12/10", true}
  ```
- Comportamiento: búsqueda en `<form>` con un solo campo `inputMode="tel"` y `autoFocus` (Enter envía; sirve al lector USB de E3); encontrado → nombre, `••••1234`, "Sellos 7/10", insignia "Premio disponible" si `ready`, insignia "Personal" si `isStaff`, botón **Ligar**; no encontrado → **Registrar** con nombre de pila opcional y casilla obligatoria "El cliente conoce el aviso de privacidad" (al registrarse se liga solo); `created: false` → "Ese teléfono ya está registrado: búscalo"; ligado → resumen, **Quitar** y **Ajustar sellos** (motivo y ± sellos; sin `loyalty.adjust` abre `ManagerAuthDialog`; `requestId` por intento, reutilizado al reintentar); programa apagado con cliente ligado → resumen con "Programa apagado". Tras ligar/quitar, `AccountScreen` toma la versión devuelta por el mismo camino que `saveCustomer`. `rate_limited` → "Demasiadas búsquedas; espera unos minutos". El cobro muestra "Cliente: Ana ••••4567 · Sellos 7/10" sin acciones. Panel oculto si la cuenta no está abierta.
- [ ] **Step 1: Pruebas rojas:** `panelMode` y `stampsText` con los valores de arriba; el componente en es muestra "Sellos 7/10", "Premio disponible" (12/10), "••••4567", nunca el teléfono completo; sin cliente muestra el campo y el botón Buscar; el formulario de registro no habilita **Registrar** sin la casilla; en en: "Stamps 7/10", "Reward available".
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/customers-panel-view.test.ts tests/components/customer-panel.test.ts` → FAIL.
- [ ] **Step 3: Implementar** (leer antes la guía de componentes cliente y acciones en `node_modules/next/dist/docs/`).
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib tests/components tests/i18n && npx tsc --noEmit && npx eslint --ignore-pattern ".claude/**" src/app/caja src/lib/customers tests` → PASS.
- [ ] **Step 5: Commit** `feat(clientes): panel de cliente en la cuenta y el cobro`.

### Task 9: Línea "Sellos X/N" en el recibo  *(paralela con T7 y T8)*

**Files:**
- Modify: `src/lib/print/types.ts` (`TicketCtx.stamps?: { count: number; required: number } | null`; etiquetas `stamps: (c, n) => "Sellos: c/n"` / `"Stamps: c/n"`, `rewardReady: "Premio disponible"` / `"Reward available"`), `src/lib/print/receipt.ts` (`buildReceipt`), `src/lib/print/ticket.ts` (variante `recibo` con `stamps: SaleStamps | null` y paso a `ctx`), `src/lib/print/load.ts` (`loadTicket` recibo llama `getSaleStamps`; si falla, `stamps: null` y el recibo sale igual)
- Test: `tests/lib/print/receipt.test.ts`, `tests/lib/print/ticket.test.ts`

**Interfaces:** consume `getSaleStamps`, `SaleStamps` (T6).
- [ ] **Step 1: Pruebas rojas:** con `stamps {count: 7, required: 10}` el recibo trae una línea centrada `"Sellos: 7/10"` antes del pie y no trae "Premio disponible"; con `12/10` trae ambas; con `null` o sin campo el texto es idéntico al de hoy (comparar con la salida actual del fixture); en en `"Stamps: 7/10"`; la cuenta (`buildAccount`) y la comanda no cambian.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/print` → FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib/print tests/db/orders_receipt.test.ts && npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(clientes): sellos del cliente en el recibo`.

### Task 10: Pantallas `/clientes`, `/clientes/[id]` y `/clientes/programa`

**Files:**
- Create: `src/app/clientes/layout.tsx` (solo `<AdminFrame>`, copia de `src/app/reportes/layout.tsx`), `src/app/clientes/loading.tsx`, `src/app/clientes/page.tsx`, `src/app/clientes/[id]/page.tsx`, `src/app/clientes/programa/page.tsx`, `src/app/clientes/_components/{CustomersList,CustomerDetail,CustomerEditForm,AdminStampsForm,ProgramForm,TargetPicker}.tsx`
- Modify: `src/i18n/messages/es.json`, `en.json` (`clientes.*`)
- Test: `tests/components/clientes.test.ts`, `tests/lib/nav-integration.test.ts` si enumera rutas

**Interfaces:** consume T7 (`requireCustomersCtx`, servicio y acciones), T11 (menú), `maskPhone` no (el dueño ve el teléfono completo).
- Páginas con `main` propio, `DeviceIdleLock`, `h1` y selector de negocio por `?org=` solo entre los propios (copiar de `src/app/reportes/page.tsx:31-100`); sin permiso → mensaje `clientes.noAccess`. Lista: buscador `?q=`, paginación `?page=` de 50, columnas nombre, teléfono, sellos, última visita, insignia "Personal"; enlace a la ficha. Ficha: datos, constancia (fecha y versión del aviso), sellos, editar nombre / marcar personal, **Ajustar sellos** (motivo y ±; dueño/gerente sin PIN), historial del libro (tipo traducido: Ganados, Revertidos, Ajuste, Canje, Canje devuelto; folio enlazado a `/caja/venta/[id]` si el usuario tiene `payment.take`) y compras. Programa: interruptor, sellos requeridos, "Qué suma sellos" y "Qué se regala" con `TargetPicker` (productos y categorías, buscador, igual en uso al de `PromotionForm.tsx`), tope en pesos (vacío = sin tope), máximos por cuenta y por venta, vigencia en días (vacío = sin vencimiento; nota "se anuncia en el aviso; el vencimiento automático llega con la Etapa 4"), las tres reglas editables, aviso "El canje en caja llega en la Etapa 2; mientras tanto: descuento con PIN de gerente y ajuste de sellos", y si `failures > 0` un aviso con botón **Reconciliar**.
- [ ] **Step 1: Pruebas rojas:** `ProgramForm` con `DEFAULT_PROGRAM` muestra "10" y el interruptor apagado; al activar sin objetivos de "suma" muestra error y no envía; `CustomersList` muestra "Personal" y no muestra cajas vacías rotas con 0 filas (texto `clientes.empty`); `CustomerDetail` traduce los 5 tipos del libro; en en las mismas piezas.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/components/clientes.test.ts` → FAIL.
- [ ] **Step 3: Implementar** (leer antes la guía de páginas, `PageProps` y acciones en `node_modules/next/dist/docs/`).
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib tests/components tests/i18n tests/auth && npx tsc --noEmit && npx eslint --ignore-pattern ".claude/**" src/app/clientes src/lib/customers tests` → PASS.
- [ ] **Step 5: Commit** `feat(clientes): lista, ficha y configuración del programa`.

### Task 11: Menú, rutas y nombres de permisos  *(ola 1, paralela con T1, T2 y T12)*

**Files:**
- Modify: `src/lib/auth/nav-links.ts` (`export const CUSTOMERS_PERMISSION = "customer.manage"`), `src/lib/nav/menu.ts` (`GroupId` + `"clientes"`; `GROUPS` con `{ id: "clientes", icon: "coins" }` después de `"ventas"`; `NAV_DEFS` `{ id: "clientes", href: "/clientes", icon: "users", group: "clientes", show: c.admin && c.email && c.has(CUSTOMERS_PERMISSION) }` y `{ id: "clientes_programa", href: "/clientes/programa", icon: "tag", ... }` con la misma condición; ambos ids en `ORG_SCOPED`), `src/lib/nav/active.ts` (`["/clientes", "clientes"]`), `src/lib/nav/breadcrumbs.ts`, `src/lib/nav/shell.ts` (`NAV_PERMISSION_KEYS` + `CUSTOMERS_PERMISSION`), `src/i18n/messages/es.json`/`en.json` (`nav.groups.clientes` "Clientes"/"Customers", `nav.items.clientes` "Clientes"/"Customers", `nav.items.clientes_programa` "Programa de sellos"/"Stamp program", `settings.permissions.names.customer.manage` "Administrar clientes y el programa de sellos", `reward.redeem` "Canjear premios", `loyalty.adjust` "Ajustar sellos"; inglés equivalente)
- Test: `tests/lib/nav-menu.test.ts`, `tests/lib/nav-active.test.ts`, `tests/lib/nav-links.test.ts`, `tests/lib/nav-integration.test.ts`

- [ ] **Step 1: Pruebas rojas:** dueño con correo y `customer.manage` ve el grupo "clientes" con `clientes` y `clientes_programa` en ese orden, con `?org=` en el enlace; cajero/mesero (sin correo) no lo ven aunque se les fuerce el permiso en la entrada; `activeGroupId("/clientes/abc") === "clientes"`; `/clientes/programa` activa `clientes_programa` y `/clientes/<uuid>` activa `clientes`; `NAV_PERMISSION_KEYS` incluye `"customer.manage"`.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/nav-menu.test.ts tests/lib/nav-active.test.ts tests/lib/nav-links.test.ts tests/lib/nav-integration.test.ts` → FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib tests/components tests/i18n && npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(clientes): menú Clientes y nombres de los permisos nuevos`.

### Task 12: Aviso de privacidad de clientes (borrador) y pendientes de producción  *(ola 1, paralela)*

**Files:**
- Create: `docs/AVISO_PRIVACIDAD_CLIENTES.md` (mismo tono y advertencia que `docs/AVISO_PRIVACIDAD_CHECADOR.md`: "borrador; lo revisa su abogado o contador")
- Modify: `docs/PRE_PRODUCCION.md` (entrada: no registrar clientes reales sin el aviso revisado; versión del aviso = `CUSTOMER_NOTICE_VERSION`; cartel/QR en caja)

- [ ] **Step 1:** Escribir el aviso corto (cartel de caja) y el integral: responsable, datos (teléfono y nombre de pila opcional; nada más), finalidad (sellos y premios; sin mensajes de marketing), constancia de consentimiento, derechos ARCO y cómo ejercerlos (en E1, por solicitud al negocio; la herramienta llega en E4), conservación (propuesta: anonimizar tras 24 meses sin visitas, criterio interno, no legal), vigencia de sellos si el dueño la activa, encargados (proveedor del sistema y nube), versión `2026-11-30`. Marcar con "verificar" lo que dependa de la ley vigente.
- [ ] **Step 2:** Comprobar que la versión del documento coincide con la que fijará `src/lib/customers/notice.ts` (`2026-11-30`) y que no hay datos personales reales.
- [ ] **Step 3: Commit** `docs(clientes): borrador del aviso de privacidad de clientes y pendiente de producción`.

### Task 13: Verificación completa, recorrido y documentación

**Files:**
- Create: `docs/RECORRIDO_CLIENTES.md`
- Modify: `docs/HISTORIAL.md`, `PROJECT_CONTEXT.md`, `docs/PILOTO.md` (canje manual del piloto: descuento con PIN de gerente + "Ajustar sellos" con motivo "Canje"), `docs/diagramas/base-de-datos.mmd` si quedó pendiente

- [ ] **Step 1: Verificación automática.** Run: `npx tsc --noEmit && npx eslint --ignore-pattern ".claude/**" . && npx supabase db reset && npx vitest run && npm run build` → todo PASS. Confirmar en particular `tests/db/orders_*`, `sales_reports*`, `kitchen_rounds`, `print_jobs`, `inventory_stock` sin modificaciones (`git diff main --stat -- tests/db/orders_* tests/db/sales_reports*` sin cambios).
- [ ] **Step 2: Recorrido SOLO local** (Supabase local + `npm run dev`): dueño configura el programa (categoría kekas suma, 10 sellos) y lo enciende; desde la caja (equipo vinculado, cajero con PIN) se abre cuenta, se busca `998 123 4567` → no existe → registrar con casilla → ligado; agregar 3 kekas, cobrar; recibo muestra "Sellos: 3/10"; volver a buscar con `+52 1 998 123 4567` encuentra al mismo; mesero liga cliente pero no ve `/clientes`; ajuste de sellos desde caja con PIN de gerente; reembolso total revierte; ficha muestra el historial; apagar el programa oculta el panel en cuentas sin cliente. Capturas a 375 px y escritorio; consola sin errores. Bugs pequeños: corregir con prueba; grandes: reportar.
- [ ] **Step 3:** Escribir `docs/RECORRIDO_CLIENTES.md` con lo comprobado y lo **no** verificado (impresión física del recibo, lector USB, producción), y actualizar `HISTORIAL.md`, `PROJECT_CONTEXT.md`, `PILOTO.md`.
- [ ] **Step 4: Commit** `docs(clientes): recorrido y verificación de la Etapa 1`.

## Self-review

- **Cobertura de la spec (E1):** tablas `customers`/`loyalty_programs`/`loyalty_targets`/`loyalty_ledger`/`loyalty_failures` + FK `NOT VALID`/`VALIDATE` (T2); normalizador E.164 (T1); búsqueda/alta/vínculo con límite y bitácora sin teléfono (T3); acumulación por disparador con falla abierta + `loyalty_reconcile` y reversa en reembolso total, parcial sin cambios, saldo negativo mostrado como 0 (T4); permisos con relleno y `seed_role_permissions` (T2); configuración completa por el dueño: interruptor, sellos requeridos, qué suma, qué se regala, tope, máximos, vigencia, reglas por defecto (T5, T7, T10); `/clientes` lista y ficha con historial (T5, T7, T10); panel en cuenta y cobro (T8); recibo (T9); menú e i18n (T11, T8, T10); pruebas de aislamiento/privilegios/esquema (T2–T5); aviso de privacidad y recorrido (T12, T13); canje manual del piloto con `loyalty_adjust` + descuento con PIN (T4, T8, T13). Fuera: canje real, `reward` en `order_adjustments`, `orders_reward_customer_lock`, `redeem_reversal` (E2); tarjeta QR (E3); anonimizar/exportar y vencimiento automático (E4).
- **Decisiones que esta etapa fija y conviene que Luis confirme:** `customer.manage` solo con correo; la vigencia se guarda y se anuncia pero no se aplica hasta E4; con `promo_items_earn = false` se excluyen las líneas del producto que recibió la promoción en esa cuenta (aproximación sencilla, porque las filas de promoción no guardan piezas); límites de búsqueda 20 fallos / 120 totales en 10 min por membresía.
- **Nombres consistentes:** `customer_lookup`, `customer_register`, `set_order_customer_link`, `loyalty_order_state`, `loyalty_adjust`, `loyalty_sale_stamps`, `loyalty_reconcile`, `loyalty_program_save`, `customer_list`, `customer_detail`, `customer_update`, `customer_access`; TS `CustomerSummary`, `OrderLoyaltyState`, `SaleStamps`, `CustomerResult`, `ProgramConfig`, `CustomersCtx`, `getOrderLoyalty`, `getSaleStamps`, `adjustStamps`.
