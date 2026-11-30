# Impresión por estaciones — Etapa 1 (cola y estación única) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que un mesero, desde un celular o tablet, envíe la comanda y salga sola en la impresora de la caja (estación "Cocina"), y que la cuenta y el recibo solo los imprima quien puede cobrar.

**Architecture:** Migración `0057` (estaciones, cola `print_jobs`, disparador al enviar, RPC de reclamo/estado) + librería y servicio + pantalla `/estacion` que reclama trabajos y los imprime con el marco oculto y las rutas `/imprimir/*` ya existentes + cambios en `AccountScreen` (ya no imprime local la comanda; muestra estado y reintento) + permiso `payment.take` en cuenta/recibo.

**Tech Stack:** Next.js 16 App Router (leer `node_modules/next/dist/docs/`), TS, Supabase/Postgres con RLS, Realtime con respaldo de consulta cada 5 s, next-intl es/en, Vitest (pruebas de base de datos contra Supabase LOCAL).

**Spec:** `docs/superpowers/specs/2026-11-30-impresion-por-estaciones-design.md`. Guía actual: `docs/IMPRESION_CAJA.md`. Etapa 2 (varias estaciones, ruteo por producto/categoría, estaciones de pantalla) tendrá su propio plan.

## Global Constraints

- Rama `impresion-estaciones` (cortada de `main` con 0001–0056). Siguiente migración: `0057_print_stations.sql`. Commits con `-c user.name="Luis Gutiérrez Aguilar" -c user.email="lrgahus@gmail.com"` y línea final `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. No tocar `.claude/` ni `Logo/`; no fusionar a `main`, no subir a GitHub ni tocar producción/Supabase remoto salvo la orden "Fusiona a main".
- **Anti-meta absoluta:** el disparador que crea trabajos NUNCA lanza excepción hacia `send_to_kitchen`/`pay_order`; errores capturados y registrados (`print_failures`). Las pruebas `tests/db/orders_kitchen`, `orders_pay`, `kitchen_rounds` pasan **sin modificar**.
- La impresión nunca cambia ventas, cuentas ni cobros. Sin duplicados: un trabajo por (cuenta, ronda, estación) (índice único) y reclamo atómico.
- Modalidad de cocina existente: si la ronda va a la **pantalla** de cocina (`kitchen_rounds`, `shouldPrintSentRound` en `src/lib/kitchen`), **no** se crea trabajo de impresión (conserva el comportamiento).
- Permisos: enviar/reimprimir comandas `order.manage`; **cuenta y recibo `payment.take`** (cajero, gerente, dueño; el mesero no); administrar estaciones `settings.manage`. La estación (`/estacion`) exige un equipo vinculado a la sucursal y sesión con `payment.take` u `order.manage`; solo reclama trabajos de su sucursal. RPC `security definer`, `set search_path = ''`, `_caller_membership`, `has_permission`, `_assert_branch_in_org`, `revoke ... from public, anon, authenticated; grant execute ... to authenticated`; añadirlas a `AUTHENTICATED_FUNCTIONS` (`tests/db/privileges.test.ts`).
- Toda tabla con `org_id` y `branch_id`, FK compuestas, RLS cerrada por defecto y lectura por `order.manage`/`payment.take`/`settings.manage`; escritura solo por funciones. Pruebas de aislamiento.
- es.json/en.json con las mismas llaves; errores con llaves cerradas; nunca texto de la base al navegador.
- Desde la caja nada se bloquea si la impresora falla: aviso y "Reintentar".

## Review Focus

- Dos estaciones/pestañas reclamando a la vez nunca imprimen el mismo trabajo dos veces; un reclamo vencido se reintenta una sola vez por intento.
- Doble clic en "Enviar a cocina" o reintento de red no crea dos trabajos.
- Estación apagada: el trabajo queda `pending`, el mesero ve "estación sin conexión" y la ronda sigue enviada.
- Una excepción dentro del disparador (p. ej. sucursal sin estación) no cancela el envío ni el cobro.
- Un mesero no puede abrir `/imprimir/cuenta` ni `/imprimir/recibo` ni ver el botón; sigue pudiendo reimprimir comandas.
- Otro negocio u otra sucursal no ve ni reclama trabajos ajenos.
- Reimpresión manual marcada como reimpresión; no repite el encabezado de "nueva ronda" si la ruta ya lo distingue.

---

### Task 1: Migración 0057 — estaciones, cola, disparador y RPC

**Files:**
- Create: `supabase/migrations/0057_print_stations.sql`, `tests/db/print_jobs.test.ts`
- Modify: `tests/db/privileges.test.ts`, `tests/db/isolation.test.ts`, `tests/db/schema.test.ts` si enumera tablas, `docs/diagramas/base-de-datos.mmd`

**Interfaces (Produces):**
- Tablas: `print_stations(id, org_id, branch_id, name, kind 'printer'|'screen' default 'printer', is_default bool, active bool, last_seen_at timestamptz)` con una estación por omisión "Cocina" por sucursal (relleno para las existentes y disparador al crear sucursales); `print_jobs(id, org_id, branch_id, station_id, kind 'comanda', order_id, round int, reprint bool, request_id uuid, status 'pending'|'printing'|'printed'|'failed'|'cancelled', attempts int, claimed_by uuid null, claimed_until timestamptz null, last_error text null, created_by uuid null, created_at, printed_at)` con único `(order_id, round, station_id) where not reprint`; `print_failures(id, org_id, order_id, round, message, created_at)`.
- Disparador `print_enqueue_on_send()` `AFTER UPDATE OF sent_at ON order_items WHEN (old.sent_at is null and new.sent_at is not null)`: inserta (si no existe) un trabajo por (cuenta, ronda) para la estación por omisión de la sucursal de la cuenta, salvo que la ronda vaya a la pantalla de cocina; todo dentro de un sub-bloque que captura `others` y escribe en `print_failures`.
- RPC (jsonb): `print_station_heartbeat(p_org, p_branch, p_station)`, `print_claim(p_org, p_branch, p_station, p_limit int default 5, p_lease_seconds int default 30)` → `[{job_id, kind, order_id, round, reprint}]` (atómico con `for update skip locked`; también recupera `printing` vencidos y suma `attempts`; tras 3 intentos pasa a `failed`), `print_done(p_org, p_job)`, `print_failed(p_org, p_job, p_error text)`, `print_retry(p_org, p_job)` (de `failed` o `pending` a `pending`, intentos 0), `print_reprint_round(p_org, p_order, p_round, p_request_id)` (crea trabajo con `reprint=true`, idempotente por `request_id`), `print_order_status(p_org, p_order)` → `[{round, status, station_name, online bool}]` donde `online` = estación vista en los últimos 45 s, `print_station_save(p_org, p_branch, p_station, p_name, p_active)` (solo `settings.manage`).

- [ ] **Step 1: Pruebas rojas** (`tests/db/print_jobs.test.ts`, helpers de `tests/db/helpers/orders.ts`): (a) enviar una ronda con `consume`-independiente crea exactamente 1 trabajo `pending` para la estación por omisión; reintentar el envío/segundo envío de otra ronda crea otro por su ronda; (b) con la pantalla de cocina activa para esa ronda no se crea; (c) `print_claim` dos veces en paralelo (dos llamadas concurrentes) devuelve el trabajo a una sola; el vencido se re-reclama con `attempts+1` y al 3.º pasa a `failed`; (d) `print_done` → `printed`, `print_failed` → `failed` con error acotado (sin caracteres de control, ≤200), `print_retry` vuelve a `pending`; (e) reimpresión: `print_reprint_round` idempotente por `request_id`, no choca con el índice único; (f) permisos: mesero puede `print_reprint_round`, cajero/mesero pueden `print_claim` (equipo de su sucursal), cocinero `forbidden`, otro negocio/sucursal `forbidden`/vacío; `print_station_save` solo `settings.manage`; (g) **un fallo forzado dentro del disparador** (p. ej. sin estación por omisión) deja el envío y el cobro exitosos y una fila en `print_failures`; (h) `print_order_status` marca `online` según `last_seen_at`; (i) RLS: lectura por permisos, sin escritura directa; (j) `orders_kitchen`, `orders_pay`, `kitchen_rounds` pasan sin cambios.
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/db/print_jobs.test.ts` (Supabase local activo; `npx supabase migration up`). Expected: FAIL.
- [ ] **Step 3: Escribir 0057** con cabecera de reglas en español (patrón 0043/0053/0054), RLS, funciones y relleno. Estilo de errores exactos (`forbidden` 42501, `invalid`, `not_found`, `conflict`).
- [ ] **Step 4: Ver pasar y suite de base.** Run: `npx vitest run tests/db`. Expected: PASS completo.
- [ ] **Step 5: Commit** `feat(impresion): migración 0057 con estaciones, cola de impresión y reclamo atómico`.

### Task 2: Librería y servicio de impresión

**Files:**
- Create: `src/lib/print/jobs.ts` (puro), `src/lib/print/stations-service.ts` (sin `server-only`), `src/lib/print/stations-context.ts` (con `server-only`), `src/app/estacion/actions.ts`
- Test: `tests/lib/print-jobs.test.ts`, `tests/lib/print-stations-service.test.ts`, `tests/db/print_stations_service.test.ts` (servicio contra la base real, patrón de `tests/db/inventory_stock_service.test.ts`)

**Interfaces:**
```ts
// jobs.ts (puro)
export type PrintJob = { jobId: string; kind: "comanda"; orderId: string; round: number; reprint: boolean };
export function jobUrl(job: PrintJob): string; // comandaUrl(orderId, round, { reprint }) de src/lib/print/frame.ts
export type JobState = "pending" | "printing" | "printed" | "failed" | "cancelled";
export function stationOnline(lastSeenAtMs: number | null, nowMs: number): boolean; // vista en los últimos 45 000 ms
export function statusLabelKey(state: JobState, online: boolean): "queued" | "offline" | "printing" | "printed" | "failed";
// stations-service.ts (con ctx {db, orgId, branchId} y resultado {ok}|{error} de llaves cerradas)
export function heartbeat(ctx, stationId): Promise<R<null>>;
export function claimJobs(ctx, stationId, limit?): Promise<R<PrintJob[]>>;
export function markDone(ctx, jobId): Promise<R<null>>;
export function markFailed(ctx, jobId, error: string): Promise<R<null>>;
export function retryJob(ctx, jobId): Promise<R<null>>;
export function reprintRound(ctx, orderId, round, requestId): Promise<R<null>>;
export function orderPrintStatus(ctx, orderId): Promise<R<{ round: number; state: JobState; stationName: string; online: boolean }[]>>;
export function listStations(ctx): Promise<R<{ id: string; name: string; kind: "printer"|"screen"; active: boolean; isDefault: boolean; lastSeenAt: string|null }[]>>;
```
- [ ] **Step 1: Pruebas rojas** (valores exactos: `stationOnline(1000, 45999)=true`, `(1000,46001)=false`, `null`⇒false; `jobUrl` produce la URL de reimpresión con `?reprint=1` como `comandaUrl`; mapeo de errores de la RPC a llaves cerradas; el error de impresión se recorta a 200 y sin caracteres de control antes de enviarse; `reprintRound` reutiliza el `requestId`).
- [ ] **Step 2: Ver fallar.** Run: `npx vitest run tests/lib/print-jobs.test.ts tests/lib/print-stations-service.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implementar** (sin `server-only` en el servicio; acciones validan forma antes del contexto; `src/app/estacion/actions.ts` con `"use server"`).
- [ ] **Step 4: Ver pasar.** Run: `npx vitest run tests/lib tests/db/print_stations_service.test.ts && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(impresion): librería de trabajos y servicio de estaciones`.

### Task 3: Pantalla de estación `/estacion`

**Files:**
- Create: `src/app/estacion/page.tsx`, `src/app/estacion/_components/StationRunner.tsx`, `StationStatus.tsx`; textos `print.station.*` en es/en
- Modify: `src/lib/nav/menu.ts` (entrada "Estación de impresión" bajo Ventas para quien tenga `payment.take`), `src/lib/auth/routing.ts` si hace falta
- Test: `tests/components/print-station.test.ts`, `tests/lib/print-station-runner.test.ts` (lógica pura del ciclo), nav tests

**Interfaces:** consume Task 2 y `usePrint`/cola local (`src/lib/print/queue.ts`, `frame.ts`, `PrintProvider`): por cada trabajo reclamado, `enqueue(jobUrl(job))`, y al recibir el mensaje de estado del marco (`PrintStatus` "done"/"error") llama `markDone`/`markFailed`.
- Entrega: la página (equipo vinculado + sesión) muestra nombre de la estación (por omisión "Cocina"), semáforo "En línea", pendientes, último impreso, errores con botón **Reintentar**, **Imprimir prueba** (`pruebaUrl`), y aviso claro si Chrome no está en `--kiosk-printing` (guía enlazada). Ciclo: latido cada 15 s; `claim` por Realtime (`print_jobs` de su sucursal) y respaldo cada 5 s, procesando de uno en uno (la cola local ya serializa); manejo de pestaña oculta/reactivada; nunca imprime un trabajo que no reclamó; al cerrar la pestaña los reclamados vencen y se reintentan.
- [ ] Pasos TDD, verificación `npx vitest run tests/lib tests/components tests/i18n tests/auth && npx tsc --noEmit && npx eslint --ignore-pattern ".claude/**" src/app/estacion src/lib/print tests`, commit `feat(impresion): pantalla de estación que reclama e imprime trabajos`.

### Task 4: AccountScreen y permisos de cuenta/recibo

**Files:**
- Modify: `src/app/caja/cuenta/[id]/_components/AccountScreen.tsx` (+ `ReprintMenu`/botones), `src/app/imprimir/cuenta/[orderId]/page.tsx`, `src/app/imprimir/recibo/[orderId]/page.tsx`, `src/lib/print/frame.ts` si hace falta, `src/lib/auth/*` helper de permiso, textos es/en
- Test: `tests/components/account-print.test.ts`, pruebas de las rutas `/imprimir/cuenta|recibo` (rechazo sin `payment.take`), `tests/lib/print-routes-permission.test.ts`

**Interfaces:** consume `orderPrintStatus`, `reprintRound`, `retryJob`.
- Entrega: al enviar a cocina **ya no se imprime local** (se quita `printComandaIfPrinter` salvo el caso pantalla de cocina, que no cambia); en su lugar la cuenta muestra por ronda el estado (`En cola`, `Estación sin conexión`, `Imprimiendo`, `Impreso`, `Falló` con **Reintentar**) con actualización cada 5 s mientras la cuenta está abierta; el botón de **reimprimir** una ronda llama `reprintRound` (con `requestId` por clic reutilizado al reintentar); el botón **Imprimir cuenta** y el de recibo solo se muestran con `payment.take` y las rutas `/imprimir/cuenta/[orderId]` y `/imprimir/recibo/[orderId]` devuelven acceso denegado sin ese permiso (la comanda `/imprimir/comanda` sigue con `order.manage`). Cuenta/recibo siguen imprimiéndose local en el aparato del cajero (marco oculto actual).
- [ ] Pasos TDD con verificación `npx vitest run tests/lib tests/components tests/i18n tests/auth && npx tsc --noEmit`, commit `feat(impresion): estado de comandas en la cuenta y cuenta/recibo solo con permiso de cobro`.

### Task 5: Documentación, seed y verificación final

**Files:** `docs/IMPRESION_CAJA.md` (nueva sección "Estación de impresión": abrir `/estacion` en Chrome `--kiosk-printing`, impresora predeterminada, qué ve el mesero), `docs/HISTORIAL.md`, `PROJECT_CONTEXT.md`, `docs/PILOTO.md`, `docs/RECORRIDO_ESTACION.md`, diagrama, seed de desarrollo (estación "Cocina" visible).
- [ ] **Verificación completa:** `npx tsc --noEmit`, `npx eslint --ignore-pattern ".claude/**" .`, `npx vitest run` (suite completa con Supabase local), `npm run build`. Recorrido en navegador SOLO local: abrir `/estacion` en una pestaña (la impresión real no se puede ver sin kiosk: usar `?vista=1`/registro o la cola local y comprobar que el trabajo pasa a `printed`), enviar una comanda desde otro aparato/perfil de mesero, ver el trabajo llegar y marcarse impreso, apagar la estación y ver "sin conexión", reintentar; confirmar que el mesero no ve "Imprimir cuenta" ni puede abrir `/imprimir/cuenta/...`; capturas a 375 px y escritorio; consola sin errores; reportar bugs y corregir los pequeños con prueba. **Honestidad:** la impresión física con la impresora térmica de 80 mm de Mary Kekas NO se prueba aquí y debe decirse como no verificada.
- [ ] Commit `docs(impresion): guía de estación, recorrido y verificación de la Etapa 1`.

## Self-review
- Cobertura del spec (Etapa 1): cola y estación única con reclamo atómico, reintentos y estados (T1–T3), mesero recibe estado/aviso y reimprime (T4), cuenta/recibo solo con `payment.take` (T4), estación implícita "Cocina" por sucursal (T1), compatibilidad con pantalla de cocina (T1) y guía de hardware sin prueba física (T5). Etapa 2 (varias estaciones, ruteo por producto/categoría, estaciones de pantalla, administración de estaciones en Impresión de tickets) queda fuera por diseño; el esquema ya trae `kind`, `is_default` y `station_id` para no migrar después.
- Nombres consistentes: `print_stations`, `print_jobs`, `print_claim/done/failed/retry`, `print_reprint_round`, `print_order_status`, `stationOnline`, `jobUrl`, `claimJobs`, `markDone`, `markFailed`, `retryJob`, `reprintRound`.
