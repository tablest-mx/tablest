# Pantalla de cocina Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cada negocio elige cómo recibe la cocina las comandas: por impresora (como hoy) o en una tablet con una pantalla `/cocina` con estados por ronda (Nueva, En preparación, Lista), visibles también para mesero y caja.

**Architecture:** `kitchen_settings.mode` (`printer` | `screen`) por negocio. Tabla `kitchen_rounds` (una fila por orden y ronda, creada en la misma transacción que `send_to_kitchen`/`pay_order`) con función de cambio de estado versionada. Rol nuevo `cook` y permiso `kitchen.manage`. La pantalla consulta cada pocos segundos (`usePolling`). El disparo de impresión de la comanda (Impresión, ya en `main`) se decide por modalidad.

**Tech Stack:** Next.js 16 App Router, Supabase (Postgres + RLS), next-intl es/en, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-18-pantalla-de-cocina-design.md`

## Global Constraints
- Migraciones siguientes: `0041` (enum `cook`, permiso, `kitchen_settings`) y `0042` (`kitchen_rounds`, funciones y ganchos). `ALTER TYPE ... ADD VALUE` va en su propia migración y no se usa en esa misma transacción.
- `kitchen_mode` por defecto `printer`; en `printer` no hay estados ni pantalla y el comportamiento actual de impresión no cambia; en `screen` la comanda NO se imprime sola al enviar/cobrar (la reimpresión manual sigue).
- Estados válidos: `new → preparing → ready`, y deshacer un paso (`ready → preparing → new`); `p_expected_version` para que dos pantallas no se pisen.
- El cocinero (`cook`) solo accede a `/cocina` (rutas protegidas en `decideRoute`); cajero/mesero no cambian; solo dueño/gerente cambian la modalidad.
- Acceso/seguridad en base: RLS por negocio y sucursal; funciones `security definer` con `search_path = ''` y grants mínimos; pruebas de aislamiento. Las pruebas guardia `tests/db/isolation.test.ts` y `privileges.test.ts` se amplían sin debilitarlas.
- Estilo D (`src/components/ui/classes.ts`), 44 px (botones de cocina más grandes), `tnum` en tiempos, esquinas lg/xl/full, sin sombras, sin `opacity-70/80` en texto (guardias en `tests/lib/design/*`); es/en en `src/i18n/messages/*.json`.
- Modelo de mayor capacidad (Opus) para Tareas 1, 2 y 3 (base, rol, ganchos en `send_to_kitchen`/`pay_order`); Sonnet para 4–6; revisión final Opus de solo lectura.

## Review Focus
- Cocina de un negocio/sucursal ve o cambia rondas de otro: no debe poder.
- `send_to_kitchen` y `pay_order` (dinero) con el gancho nuevo: mismos resultados y errores de antes; una falla de cocina no puede dejar la venta a medias.
- Dos tablets cambian la misma ronda a la vez: una gana, la otra recibe conflicto y recarga.
- Ronda con todas las líneas anuladas o cuenta cancelada/cobrada: no aparece como pendiente eterno.
- Cambio de modalidad con rondas abiertas; turno cerrado con tarjetas "Nueva".

---

### Task 1: Rol `cook`, permiso y modalidad (base)

**Files:** Create `supabase/migrations/0041_kitchen_role_settings.sql`, `tests/db/kitchen_settings.test.ts`; Modify `tests/db/privileges.test.ts`, `tests/db/isolation.test.ts`.

**Interfaces — Produces:** `member_role` incluye `'cook'`; permiso `kitchen.manage` asignado a `cook`, `manager`, `owner` (ver siembra de roles en `0006_pin_roles_sessions.sql`); tabla `public.kitchen_settings(org_id uuid primary key references orgs on delete cascade, mode text not null default 'printer' check (mode in ('printer','screen')), updated_at timestamptz not null default now())` con RLS de lectura para miembros activos y escritura solo por `public.set_kitchen_mode(p_org uuid, p_mode text) returns text` (`security definer`, solo dueño/gerente activo sin cuenta interna, patrón de `set_print_config` en `0039`/`0040`).

- [ ] **Step 1:** Escribir `tests/db/kitchen_settings.test.ts` (patrón de `tests/db/print_settings.test.ts`): sin fila → `printer`; dueño y gerente cambian; cajero y mesero no; cuenta interna de empleado no; otro negocio no lee ni cambia; modo inválido rechazado; `cook` tiene `kitchen.manage` y cajero no. Expected: falla.
- [ ] **Step 2:** Implementar la migración, `supabase db reset`, `npx vitest run tests/db/kitchen_settings.test.ts`. Expected: PASS.
- [ ] **Step 3: Commit** `feat(cocina): rol cook, permiso kitchen.manage y modalidad por negocio`.

### Task 2: Rondas de cocina (base)

**Files:** Create `supabase/migrations/0042_kitchen_rounds.sql`, `tests/db/kitchen_rounds.test.ts`; Modify `tests/db/privileges.test.ts`, `tests/db/isolation.test.ts`.

**Interfaces — Consumes:** `send_to_kitchen`, `pay_order` (leer sus migraciones vigentes `0018`, `0031`). **Produces:** tabla `public.kitchen_rounds(order_id uuid, round integer, org_id uuid, branch_id uuid, status text not null default 'new' check (status in ('new','preparing','ready')), created_at timestamptz not null default now(), preparing_at, ready_at, updated_by uuid, version integer not null default 0, primary key (order_id, round))` con FK compuestas al negocio/sucursal y RLS de lectura por permiso `kitchen.manage` o `order.manage` en ese negocio; ganchos: `send_to_kitchen` y la parte de `pay_order` que envía pendientes insertan la fila (`on conflict do nothing`) SOLO si `kitchen_settings.mode = 'screen'`, sin cambiar sus resultados ni errores; `public.set_kitchen_round_status(p_org uuid, p_order uuid, p_round integer, p_status text, p_expected_version integer) returns jsonb` (`security definer`, `search_path = ''`, exige `kitchen.manage`, transiciones válidas, `stale` si la versión no coincide, devuelve `{status, version}`); `public.kitchen_board(p_org uuid, p_branch uuid) returns jsonb` (rondas del turno abierto de la sucursal con líneas activas/anuladas de esa ronda, `sent_at`, etiqueta de mesa/para llevar, estado y versión, ordenadas por `sent_at` ascendente; las de órdenes canceladas se omiten).

- [ ] **Step 1:** Pruebas (`tests/db/kitchen_rounds.test.ts`): al enviar en modalidad `screen` se crea la fila `new`, en `printer` no; `pay_order` sin enviar crea la ronda en `screen`; transiciones válidas/inválidas y deshacer; `stale` con versión vieja; cocina de A no ve/cambia filas de B; cajero sin `kitchen.manage` no cambia estados; tablero omite turnos cerrados y órdenes canceladas; las suites existentes de `send_to_kitchen`/`pay_order` siguen pasando sin tocarlas. Expected: falla.
- [ ] **Step 2:** Implementar migración (reemplazar las funciones con `create or replace` conservando firmas, grants y comportamiento) y correr `supabase db reset` + suite completa. Expected: PASS.
- [ ] **Step 3: Commit** `feat(cocina): tabla de rondas, estados versionados y tablero`.

### Task 3: Roles y rutas en la aplicación

**Files:** Modify `src/lib/auth/permissions.ts` (`MemberRole`, `ROLES`), `src/lib/auth/staff.ts` (`StaffRole`, `STAFF_ROLES`), `src/lib/auth/routing.ts` (`decideRoute`), `src/app/equipo/empleados/_components/StaffManager.tsx` y su acción, mensajes es/en; Test `tests/auth/routing.test.ts`, `tests/lib/kitchen-access.test.ts`.

**Interfaces — Produces:** `cook` como rol de empleado con PIN; `decideRoute` deja a `cook` solo en `/cocina` (cualquier otra ruta protegida lo redirige a `/cocina`; `/cocina` sin sesión de cocina/permiso → login o desbloqueo); `kitchenHome(role): string` puro.

- [ ] **Step 1:** Pruebas: `decideRoute` para `cook` (permitida `/cocina`, redirige `/caja`, `/dashboard`, `/catalog`, `/equipo`), cajero/mesero no entran a `/cocina` sin el permiso, dueño/gerente sí; el alta de empleado acepta rol `cook`. Expected: falla.
- [ ] **Step 2:** Implementar; correr suite, tsc, eslint.
- [ ] **Step 3: Commit** `feat(cocina): rol de cocina en la app y rutas protegidas`.

### Task 4: Servicio y lógica pura de cocina

**Files:** Create `src/lib/kitchen/{config.ts,service.ts,board.ts}`, `tests/lib/kitchen-board.test.ts`, `tests/db/kitchen_service.test.ts`.

**Interfaces — Produces:** `KitchenMode = "printer" | "screen"`; `getKitchenMode(ctx): Promise<OrderResult<KitchenMode>>`, `saveKitchenMode(ctx, mode: unknown): Promise<OrderResult<KitchenMode>>`; `listKitchenBoard(ctx): Promise<OrderResult<KitchenCard[]>>` con `KitchenCard = { orderId; round; label: string; sentAt: string; status: KitchenStatus; version: number; lines: { name: string; qty: number; note: string | null; options: string[]; voided: boolean }[] }`; `setKitchenRoundStatus(ctx, { orderId, round, status, expectedVersion }): Promise<OrderResult<{ status: KitchenStatus; version: number }>>`; puros en `board.ts`: `sortCards(cards)` (más antigua primero), `elapsedMinutes(sentAt, now)`, `urgency(min): "normal" | "late" | "overdue"` (umbrales 10 y 20 min), `nextAction(status): { to: KitchenStatus; labelKey: string } | null`, `splitBoard(cards): { open: KitchenCard[]; ready: KitchenCard[] }`.

- [ ] **Step 1:** Pruebas puras (orden, umbrales exactos 10/20, acciones, división) y de servicio con base (permisos, `stale`, modo). Expected: falla.
- [ ] **Step 2:** Implementar siguiendo `src/lib/print/config.ts` y `src/lib/orders/service.ts` (contextos y mapeo de errores). **Step 3:** Suite, tsc, eslint. **Commit** `feat(cocina): servicio y lógica del tablero`.

### Task 5: Pantalla `/cocina` y ajustes

**Files:** Create `src/app/cocina/{page.tsx,actions.ts,_components/KitchenBoard.tsx,_components/KitchenCardView.tsx}`, `src/app/settings/cocina/{page.tsx,actions.ts,_components/KitchenSettingsForm.tsx}`, `docs/COCINA.md`; Modify `src/app/dashboard/page.tsx`, mensajes es/en.

- [ ] **Step 1:** Pruebas: rutas con `decideRoute`; validación de modalidad; textos es/en. Expected: falla.
- [ ] **Step 2:** `/cocina`: rejilla de tarjetas (1–3 columnas), título con mesa/para llevar, tiempo transcurrido con `urgency` (colores del sistema + texto, no solo color), productos con opciones y nota (anuladas tachadas), botón grande por tarjeta (`nextAction`), franja "Entregadas" con Deshacer, estado vacío, actualización cada 3–5 s con `usePolling`, manejo de `stale` (recarga y aviso), pantalla completa (`requestFullscreen` con botón), cero desborde a 320 px. `/settings/cocina`: selector Impresora / Tablet con explicación, solo dueño/gerente con correo (patrón de `/settings/impresion`). `docs/COCINA.md`: vincular la tablet, crear al cocinero con PIN, pantalla completa, modalidad.
- [ ] **Step 3:** Suite, tsc, eslint, build. **Commit** `feat(cocina): pantalla de cocina y ajuste de modalidad`.

### Task 6: Integración con caja e impresión

**Files:** Modify `src/app/caja/cuenta/[id]/_components/{AccountScreen,OrderLines}.tsx`, `src/app/caja/cuenta/[id]/cobrar/_components/CheckoutScreen.tsx`, `src/app/caja/venta/[id]/_components/SaleReceipt.tsx`, `src/app/caja/cuenta/[id]/page.tsx` (leer la modalidad y los estados), mensajes es/en; Test `tests/lib/kitchen-integration.test.ts`.

**Interfaces — Consume:** `getKitchenMode`, estados por ronda. Produce `shouldAutoPrintComanda(mode: KitchenMode): boolean` (puro: `printer` → true).

- [ ] **Step 1:** Pruebas puras de `shouldAutoPrintComanda` y de que el distintivo de estado solo aparece en `screen`. Expected: falla.
- [ ] **Step 2:** En `printer` el comportamiento de impresión no cambia; en `screen` no se encola la comanda al enviar ni al cobrar y `OrderLines` muestra "Nueva / En preparación / Lista" por ronda (con `aria` y sin depender solo del color); "Reimprimir comanda" sigue en ambos modos. El estado llega con el sondeo existente de la cuenta.
- [ ] **Step 3:** Suite, tsc, eslint, build. **Commit** `feat(cocina): modalidad decide la impresión y estados en la cuenta`.

### Task 7: Verificación, revisión y documentación

**Files:** Modify `PROJECT_CONTEXT.md`, `docs/HISTORIAL.md`, `docs/PRE_PRODUCCION.md`; Create `docs/RECORRIDO_COCINA.md`.

- [ ] **Step 1:** Suite completa con Docker, build y lint. Recorrido en navegador con la base de prueba: modalidad `printer` (envío sin cambios), cambiar a `screen`, enviar dos rondas, ver tarjetas en `/cocina`, Empezar/Lista/Deshacer, estado visible en la cuenta, cocinero con PIN solo ve `/cocina`, 375/768/1024 px.
- [ ] **Step 2:** Documentar. **Commit** `docs(cocina): recorrido y estado`.
- [ ] **Step 3:** Revisión final independiente (Opus, solo lectura): aislamiento, ganchos en `send_to_kitchen`/`pay_order`, conflictos entre tablets, rutas del cocinero; corregir hallazgos; pedir a Luis fusionar a `main`.

## Autorrevisión
- Cobertura del spec: modalidad (T1, T4–T6), estados y tablero (T2, T4, T5), rol/acceso (T1, T3), ajustes/guía (T5), integración con impresión y estados en cuenta (T6), pruebas (T1–T6).
- Tipos: `KitchenMode` (T4) usado en T5–T6; `KitchenCard`/`KitchenStatus` (T4) usados en T5–T6; funciones SQL (T1–T2) consumidas por T4.
