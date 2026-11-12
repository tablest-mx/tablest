# Bloque 3A: Cuentas y turnos — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turnos de caja, mesas, cuentas abiertas (mesa y para llevar) con productos y modificadores, totales con IVA incluido, envío a cocina y anulación de líneas con autorización, con pantallas en `/caja` que funcionan en computadora, tableta y teléfono.

**Architecture:** Cada operación es una función de Postgres (`security definer`, una sola transacción) que identifica al que llama por `auth.uid()`, comprueba permisos, calcula precios leyendo el catálogo y sube la versión de la cuenta; los clientes solo leen (RLS) y no tienen permiso de escritura. Una capa delgada en TypeScript (`src/lib/orders/`) llama a las funciones con la sesión del que llama y traduce sus errores; las pantallas viven bajo `/caja`.

**Tech Stack:** Next.js 16 App Router, TypeScript, Supabase (Postgres, RLS), next-intl, Vitest. Sin dependencias nuevas.

**Spec:** `docs/superpowers/specs/2026-11-11-bloque-3a-cuentas-y-turnos-design.md` (continúa las de los bloques 1 y 2). Léanse todas; `AGENTS.md` avisa que esta versión de Next difiere de las conocidas (consultar `node_modules/next/dist/docs/` antes de escribir páginas o acciones). Rama de trabajo: `bloque-3a`.

## Global Constraints

- Importes en centavos enteros con IVA incluido; `tax_cents = (2 × line_total × rate_bps + D) / (2 × D)`, `D = 10000 + rate_bps`, división entera; tasa 0 y exento dan 0.
- Toda tabla nueva lleva `org_id` y `branch_id`, claves compuestas `(org_id, id)`, RLS de lectura por `auth_org_ids()`; **ningún `grant` de insert/update/delete a `authenticated`** (excepto `dining_tables`, con `catalog.manage`). Privilegios por defecto cerrados desde el Bloque 1: `revoke all ... from public, anon, authenticated` y `grant` explícito.
- Funciones de escritura: `security definer`, `set search_path = ''`, nombres calificados, `revoke ... from public, anon`, `grant execute ... to authenticated`; reciben `p_org`; el negocio y la sucursal los pasa el servidor desde la sesión y la caja vinculada (cookie firmada), nunca el navegador; la función verifica la membresía activa del `auth.uid()` en `p_org` y que `p_branch` pertenezca a `p_org`. Cada nueva función autenticable entra en `AUTHENTICATED_FUNCTIONS` de `tests/db/privileges.test.ts`.
- Errores de las funciones: `raise exception` con `message` exactamente uno de `stale`, `no_open_shift`, `shift_already_open`, `open_orders`, `forbidden`, `invalid`, `not_found`, `conflict` (`forbidden` usa SQLSTATE `42501`, el resto `P0001`). Las funciones que cambian una cuenta reciben `p_expected_version int` y suben `orders.version` en `+1`.
- El navegador nunca manda un precio ni un total. Las copias (nombre, precio base, tasa, nombre y precio de opción) no cambian jamás tras crearse.
- Texto de interfaz en `es.json` y `en.json` con las mismas llaves (es en "tú"); nombre del producto solo en `src/config/app.ts`; pantallas de `/caja` táctiles y sin desplazamiento horizontal a 375 px, botones de al menos 44 px.
- Windows, sin Python. Docker Desktop debe estar corriendo (binario en `C:\Program Files\Docker\Docker\resources\bin`, fuera del PATH); `npx supabase start`. Migraciones desde `0014_…`. Ninguna prueba existente se debilita.
- Fuera del bloque: cobro, propinas, descuentos, promociones automáticas, folio, reembolsos, corte con cobros (3B); impresión; reloj checador; dividir, unir y cambiar mesas; Realtime; pantalla de cocina.

## Review Focus

- Dos dispositivos agregan a la misma cuenta con la misma versión → solo uno gana, el otro recibe `stale` (Task 4).
- Mesa sin turno abierto, turno ya abierto, o cierre con cuentas abiertas (Tasks 2-3).
- Opciones que no pertenecen al producto, inactivas, de otro negocio, o con mínimo/máximo violado; sección sin precio (Task 4).
- Comprobante de gerente usado dos veces, o hecho para otra línea u otra cuenta (Task 6).
- Función llamada con el `p_org` de otro negocio, por un cajero sin permiso, o con `p_branch` ajena (todas las tareas con funciones).

---

### Task 1: Permisos `order.manage` y `shift.manage`, y mesas

**Files:**
- Create: `supabase/migrations/0014_orders_permissions_tables.sql`, `tests/db/dining_tables.test.ts`
- Modify: `tests/db/isolation.test.ts` (`seedOrgData`: `dining_tables`), tests existentes que cuentan permisos exactos (`schema.test.ts`, `register_org.test.ts`, `permissions.test.ts`: actualizar a los valores exactos nuevos, sin aflojarlos)

**Interfaces:**
- Produces: claves `order.manage`, `shift.manage` en `permissions`; reparto por defecto: `order.manage` → owner, manager, cashier, waiter; `shift.manage` → owner, manager, cashier (actualizar `seed_role_permissions()` y rellenar los negocios existentes); tabla `dining_tables(id, org_id, branch_id, name, sort_order, active)`, nombre único por `(org_id, branch_id, name)`.

- [ ] **Step 1: Write the failing tests** (`dining_tables.test.ts`): `un negocio nuevo da order.manage a los cuatro puestos y shift.manage a dueño, gerente y cajero`; `un cajero lee las mesas de su negocio y no puede escribirlas`; `quien tiene catalog.manage crea y renombra mesas y las desactiva (sin borrar)`; `dos mesas con el mismo nombre en una sucursal se rechazan, en otra sucursal no`; `una mesa no puede apuntar a una sucursal de otro negocio`; `nombre vacío o de más de 120 caracteres se rechaza`.
- [ ] **Step 2: Run** `npx vitest run tests/db/dining_tables.test.ts` — Expected: FAIL.
- [ ] **Step 3: Write `0014_…`**: permisos, actualización de `seed_role_permissions()` (create or replace, mismas propiedades de seguridad), relleno idempotente para negocios existentes, tabla `dining_tables` con RLS y grants (lectura para miembros; insert/update por `has_permission(org_id,'catalog.manage')`, sin delete), checks de nombre.
- [ ] **Step 4: Wire the gate**: fila de siembra en `seedOrgData`; actualizar los conteos exactos de los tests existentes; `npx supabase db reset` y `npx vitest run tests/db` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: permisos de cuentas y turnos, y mesas`.

### Task 2: Turnos y movimientos de efectivo

**Files:**
- Create: `supabase/migrations/0015_shifts.sql`, `tests/db/shifts.test.ts`
- Modify: `tests/db/isolation.test.ts` (`seedOrgData`: `shifts`, `cash_movements`), `tests/db/privileges.test.ts` (`AUTHENTICATED_FUNCTIONS`)

**Interfaces:**
- Produces: tablas `shifts` y `cash_movements` como en el spec §1 (índice único parcial de un turno `open` por sucursal; `cash_movements` sin update ni delete, solo con turno abierto; sin grants de escritura a `authenticated`); funciones `open_shift(p_org uuid, p_branch uuid, p_opening_cash_cents int) returns jsonb` (`{shift_id}`; `shift.manage`; `shift_already_open`) y `add_cash_movement(p_org uuid, p_shift uuid, p_kind text, p_amount_cents int, p_reason text) returns jsonb` (`shift.manage`; `no_open_shift` si el turno no está abierto; monto > 0; motivo obligatorio).

- [ ] **Step 1: Write the failing tests**: `un cajero abre turno con fondo y queda abierto`; `un mesero no puede abrir turno (forbidden)`; `un segundo turno abierto en la misma sucursal falla con shift_already_open, en otra sucursal no`; `un movimiento de salida con motivo se guarda y uno con monto 0 o sin motivo se rechaza`; `un movimiento en turno cerrado falla`; `ni el dueño puede insertar, actualizar ni borrar shifts o cash_movements directamente (42501)`; `p_org de otro negocio y p_branch ajena devuelven forbidden`.
- [ ] **Step 2: Run** `npx vitest run tests/db/shifts.test.ts` — Expected: FAIL. (Si falta, añadir en `tests/db/helpers.ts` un ayudante `createOrgMember(orgId, role): Promise<{ userId; membershipId; client }>` con sesión real.)
- [ ] **Step 3: Write `0015_shifts.sql`**: tablas, RLS de lectura, grants cerrados, funciones, disparador que impide modificar `cash_movements` y turnos cerrados.
- [ ] **Step 4: Wire the gate** (siembra, lista de funciones); `npx supabase db reset` + `npx vitest run tests/db` — Expected: PASS, incluida la compuerta (toda escritura directa falla con 42501).
- [ ] **Step 5: Commit** `feat: turnos de caja y movimientos de efectivo`.

### Task 3: Cuentas (esquema), abrir, cancelar vacías y cerrar turno

**Files:**
- Create: `supabase/migrations/0016_orders.sql`, `tests/db/orders_base.test.ts`
- Modify: `tests/db/isolation.test.ts` (`seedOrgData`: `orders`, `order_items`, `order_item_modifiers`), `tests/db/privileges.test.ts`

**Interfaces:**
- Consumes: `shifts`, `dining_tables`, `products`, `modifiers`.
- Produces: tablas `orders`, `order_items`, `order_item_modifiers` con las columnas del spec §1 (incluye `split_from_order_id` nulo y **sin** índice único de una cuenta por mesa; estados `open|cancelled|closed`); disparadores de inmutabilidad (cuenta `cancelled|closed` no se modifica; línea con `sent_at` no se edita ni se borra salvo la transición a `void` hecha por `void_item`; copias y `round`/`sent_at` nunca cambian); `open_order(p_org uuid, p_branch uuid, p_kind text, p_table uuid, p_customer_name text) returns jsonb` (`{order_id, version, table_id, takeout_number, existing}`; `order.manage`; exige turno abierto; mesa con cuenta abierta devuelve esa cuenta con `existing: true`; para llevar asigna `takeout_number` consecutivo dentro del turno con bloqueo); `cancel_order(p_org uuid, p_order uuid, p_expected_version int, p_reason text, p_authorization uuid default null) returns jsonb` (en esta tarea solo cuentas **sin líneas enviadas**; la rama con líneas enviadas se completa en Task 6); `close_shift(p_org uuid, p_shift uuid, p_counted_cash_cents int, p_note text) returns jsonb` (`shift.manage`; `open_orders` si hay cuentas abiertas; `expected_cash_cents = opening_cash + entradas − salidas`; guarda diferencia).

- [ ] **Step 1: Write the failing tests**: `abrir cuenta sin turno abierto falla con no_open_shift`; `abrir cuenta de mesa dos veces devuelve la misma cuenta con existing true`; `dos cuentas para llevar reciben números 1 y 2 en el turno y 1 de nuevo en el turno siguiente`; `una mesa inactiva o de otra sucursal se rechaza`; `cancelar una cuenta vacía con motivo la deja cancelled y sube la versión`; `cancelar con versión vieja falla con stale`; `una cuenta cancelada no se puede modificar (disparador) ni siquiera con el rol de servicio mediante UPDATE directo`; `cerrar turno con una cuenta abierta falla con open_orders`; `cerrar turno calcula esperado = fondo + entradas − salidas y diferencia contra el contado`; `ningún cliente escribe directamente en orders, order_items ni order_item_modifiers (42501)`; `un cajero de otro negocio no ve ni toca estas cuentas`.
- [ ] **Step 2: Run** `npx vitest run tests/db/orders_base.test.ts` — Expected: FAIL.
- [ ] **Step 3: Write `0016_orders.sql`** con tablas, RLS de lectura, grants cerrados, disparadores y las tres funciones.
- [ ] **Step 4: Wire the gate**; `npx supabase db reset` + `npx vitest run tests/db` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: cuentas abiertas, cancelación de vacías y cierre de turno`.

### Task 4: Agregar, cambiar y quitar líneas, con precio calculado en la base

**Files:**
- Create: `supabase/migrations/0017_order_items.sql`, `tests/db/orders_items.test.ts`
- Modify: `tests/db/privileges.test.ts`

**Interfaces:**
- Consumes: Task 3; precios del catálogo (`products`, `product_modifier_groups`, `modifier_groups`, `modifier_sections`, `modifiers`, `section_prices`).
- Produces: `add_item(p_org uuid, p_order uuid, p_expected_version int, p_product uuid, p_qty int, p_note text, p_modifier_ids uuid[]) returns jsonb` (`order.manage`; devuelve `{item_id, version, subtotal_cents, tax_cents, total_cents}`), `update_item(p_org uuid, p_order uuid, p_item uuid, p_expected_version int, p_qty int, p_note text, p_modifier_ids uuid[])` y `remove_item(p_org uuid, p_order uuid, p_item uuid, p_expected_version int)`, ambas solo para líneas activas sin enviar. Regla de precio idéntica a `priceLine` (`src/lib/catalog/pricing.ts`): precio de la sección **para ese producto** si la opción tiene sección, precio fijo si no; `line_total = (base + Σ opciones) × qty`. Valida: producto y opciones activos y del negocio; opciones pertenecientes a grupos del producto; `min_select`/`max_select` por grupo; ninguna sección sin precio (`invalid`).

- [ ] **Step 1: Write the failing tests** (Mary Kekas con el catálogo sembrado mediante servicios de catálogo en la base de prueba): `quesadilla con guisado de sección verde, guisado extra verde y crema da 5800 centavos`; `pambazo con guisado negra da 7500`; `bebida con base 3500 da 3500`; `qty 2 duplica el total de la línea`; `IVA 16 % de una línea de 5800 se redondea a 800 centavos de impuesto con la fórmula del spec` (calcular el valor exacto con la fórmula y fijarlo en el test) y `un producto exento da impuesto 0`; `los totales de la cuenta son la suma de líneas activas`; `una opción de otro grupo, inactiva o de otro negocio se rechaza con invalid`; `no elegir el guisado obligatorio, o elegir dos, se rechaza`; `un producto inactivo o con sección sin precio se rechaza`; `dos add_item con la misma versión: solo uno gana y el otro recibe stale`; `update_item recalcula y remove_item resta`; `update/remove de una línea ya enviada se rechaza con conflict` (la marca de enviada se simula con el rol de servicio hasta la Task 5); `las copias de nombre y precio no cambian si luego se edita el catálogo`; `un cajero de otro negocio recibe forbidden`; `el resultado coincide con priceLine` para los tres ejemplos (paridad con TypeScript: la prueba lee los mismos datos de la base y los pasa a `priceLine`).
- [ ] **Step 2: Run** `npx vitest run tests/db/orders_items.test.ts` — Expected: FAIL.
- [ ] **Step 3: Write `0017_order_items.sql`** con las tres funciones y una función interna de cálculo (`price_line` solo para `service_role`/definer, sin `execute` para `authenticated`; comprobar que la prueba de privilegios lo exige).
- [ ] **Step 4: Run** `npx supabase db reset` + `npx vitest run tests/db` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: líneas de cuenta con precio y totales calculados en la base`.

### Task 5: Enviar a cocina

**Files:**
- Create: `supabase/migrations/0018_send_to_kitchen.sql`, `tests/db/orders_kitchen.test.ts`

**Interfaces:**
- Produces: `send_to_kitchen(p_org uuid, p_order uuid, p_expected_version int) returns jsonb` (`order.manage`; `{round, version, items: [{item_id, name, qty, note, modifiers: [{name, section_name}]}]}`; marca las líneas activas sin enviar con el número de ronda siguiente de la cuenta y `sent_at`; `conflict` si no hay nada pendiente; sube la versión).

- [ ] **Step 1: Write the failing tests**: `enviar marca las líneas pendientes con ronda 1 y hora`; `agregar más y enviar de nuevo da ronda 2 y no toca las de la ronda 1`; `enviar sin nada pendiente falla con conflict`; `versión vieja falla con stale`; `la respuesta trae nombre, cantidad, nota y opciones de cada línea enviada`; `una línea enviada ya no se puede editar ni borrar (disparador)`; `no se puede enviar en una cuenta cancelada`.
- [ ] **Step 2: Run** `npx vitest run tests/db/orders_kitchen.test.ts` — Expected: FAIL.
- [ ] **Step 3: Write `0018_send_to_kitchen.sql`** y registrar la función en `AUTHENTICATED_FUNCTIONS`.
- [ ] **Step 4: Run** `npx supabase db reset` + `npx vitest run tests/db` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: envío a cocina por rondas`.

### Task 6: Comprobante atado al objetivo, anular línea enviada y cancelar con líneas enviadas

**Files:**
- Create: `supabase/migrations/0019_void_authorization.sql`, `tests/db/orders_void.test.ts`
- Modify: `src/lib/auth/authorize.ts` (y su acción asociada en `src/components/manager-auth-actions.ts` / `ManagerAuthDialog.tsx`: aceptar un `subjectId` opcional), `tests/auth/authorize.test.ts`, `tests/db/privileges.test.ts`

**Interfaces:**
- Consumes: `pin_authorizations`, `pin_authorize(...)`, `consume_pin_authorization(...)` del Bloque 1 (migración 0007 y 0008), `authorizeWithManagerPin(...)` en `src/lib/auth/authorize.ts`.
- Produces: columna `pin_authorizations.subject_id uuid null`; `pin_authorize(..., p_subject uuid default null)` guarda el sujeto; `consume_pin_authorization(p_org, p_requester, p_authorization, p_permission, p_subject uuid default null)`: si el comprobante tiene sujeto, solo sirve para ese sujeto; `authorizeWithManagerPin(membershipId, pin, permissionKey, subjectId?)` y el diálogo reutilizable pasan el sujeto; `void_item(p_org uuid, p_order uuid, p_item uuid, p_expected_version int, p_reason text, p_authorization uuid default null) returns jsonb` (anula una línea **enviada**; exige `sale.cancel` del que llama o un comprobante de `sale.cancel` con sujeto = id de la línea consumido en la misma transacción; guarda motivo, quien anula, quien autoriza y hora; recalcula totales; sube versión); `cancel_order` completa con líneas enviadas (misma autorización con sujeto = id de la cuenta; anula todas sus líneas; motivo obligatorio). Mantener compatibilidad: llamadas existentes sin sujeto siguen funcionando.

- [ ] **Step 1: Write the failing tests**: `un cajero sin sale.cancel y sin comprobante no puede anular una línea enviada (forbidden)`; `con comprobante de gerente para esa línea se anula, queda tachada con motivo, quién anuló y quién autorizó, y los totales bajan`; `un comprobante hecho para otra línea o para otra cuenta se rechaza`; `el mismo comprobante usado dos veces falla la segunda`; `un comprobante vencido o de otro negocio se rechaza`; `quien tiene sale.cancel anula sin comprobante`; `anular una línea sin enviar se rechaza (conflict: se quita con remove_item)`; `cancelar una cuenta con líneas enviadas exige autorización y anula todas`; `si la anulación falla, el comprobante no se consume (misma transacción)`; las pruebas de `authorizeWithManagerPin` con sujeto (un comprobante con sujeto no sirve para otro; sin sujeto sigue sirviendo como antes).
- [ ] **Step 2: Run** `npx vitest run tests/db/orders_void.test.ts tests/auth/authorize.test.ts` — Expected: FAIL.
- [ ] **Step 3: Write `0019_void_authorization.sql`** (columna, funciones ampliadas con `create or replace`/reemplazo conservando propiedades de seguridad, `void_item`, rama completa de `cancel_order`); actualizar TypeScript y el diálogo.
- [ ] **Step 4: Run** `npx supabase db reset` + `npm test` — Expected: PASS (toda la suite; las pruebas del Bloque 1 de autorización siguen pasando).
- [ ] **Step 5: Commit** `feat: comprobante atado al objetivo, anulación de líneas y cancelación con autorización`.

### Task 7: Capa de aplicación en TypeScript

**Files:**
- Create: `src/lib/orders/context.ts`, `src/lib/orders/service.ts`, `src/lib/orders/errors.ts`, `src/lib/orders/preview.ts`, `src/app/caja/orders-actions.ts`, `tests/lib/orders-errors.test.ts`, `tests/lib/orders-preview.test.ts`, `tests/db/orders_service.test.ts`
- Modify: `src/i18n/messages/es.json`, `en.json`

**Interfaces:**
- Consumes: las funciones de las Tasks 2-6; `resolveSessionContext`, `readDevice` (negocio y sucursal de la caja vinculada).
- Produces: `OrderResult<T> = { ok: true; data: T } | { ok: false; error: "unauthenticated" | "forbidden" | "stale" | "no_open_shift" | "shift_already_open" | "open_orders" | "invalid" | "not_found" | "conflict" | "failed" }`; `mapRpcError(error: { code?: string; message?: string }): OrderErrorKey` (puro); `requireOrderCtx(permission: "order.manage" | "shift.manage"): Promise<OrderResult<{ db: SupabaseClient; orgId: string; branchId: string }>>` (sesión del que llama; sucursal solo de la caja vinculada; sin caja vinculada → `unauthenticated`); funciones de servicio `openShift, closeShift, addCashMovement, openOrder, addItem, updateItem, removeItem, sendToKitchen, voidItem, cancelOrder`, más lecturas paginadas con `fetchAllPages` (`listTables, getOpenShift, listOpenOrders, getOrder` con líneas y opciones); acciones de servidor que re-validan toda entrada (UUIDs, enteros, longitudes, arreglos acotados); `previewLine(pricing, options)` puro para la vista previa en pantalla (usa `priceLine`); llaves `caja.errors.*` en es/en.

- [ ] **Step 1: Write the failing tests**: `mapRpcError` mapea cada mensaje de la lista de errores y 42501 a `forbidden`, y un error desconocido a `failed` sin filtrar texto crudo; `previewLine` da 5800 para el ejemplo de la quesadilla; en `orders_service.test.ts` (base local): una acción con cajero abre turno, abre cuenta, agrega, envía y anula con comprobante; sin caja vinculada devuelve `unauthenticated`; un mesero recibe `forbidden` al abrir turno; ningún argumento de una acción puede cambiar el negocio (el `orgId` sale de la sesión).
- [ ] **Step 2: Run** `npx vitest run tests/lib/orders-*.test.ts tests/db/orders_service.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** los módulos con el patrón de `src/lib/catalog/` (`requireCatalogCtx`, `readAll`); el módulo de refresco periódico se aísla en `src/lib/orders/poll.ts` (`usePolling(fn, ms)` para cliente) para cambiarlo luego por Realtime.
- [ ] **Step 4: Run** `npx vitest run`, `npm run build`, `npm run lint` — Expected: PASS y sin errores.
- [ ] **Step 5: Commit** `feat: capa de aplicación de cuentas y turnos`.

### Task 8: Pantallas de mesas y turno

**Files:**
- Create: `src/app/catalog/tables/page.tsx` y `_components/*` (pestaña "Mesas" del Catálogo), `src/app/caja/turno/page.tsx` y `_components/*`
- Modify: `src/app/caja/page.tsx` (cuadrícula de mesas y cuentas para llevar abiertas, con estado de cada mesa; botón "Nueva cuenta para llevar"), `src/lib/catalog/tabs.ts`, `src/lib/catalog/setup-steps.ts` (READY_ROUTES), `es.json`, `en.json`

**Interfaces:**
- Consumes: Task 7 (`listTables`, `getOpenShift`, `listOpenOrders`, acciones); servicio y acciones de mesas (usar el servicio de catálogo con `catalog.manage`: añadir `listTables/createTable/updateTable/moveTable` en `src/lib/catalog/service-core.ts` o un módulo propio siguiendo `readAll`).

- [ ] **Step 1: Write the failing tests**: ayudantes puros `tableStatus(table, openOrder): "free" | "busy"` y `takeoutLabel(order, locale)` ("Para llevar 3 · Rodrigo"); paridad de llaves es/en; pruebas de servicio de mesas contra la base (crear, renombrar, ordenar, desactivar; un cajero no puede).
- [ ] **Step 2: Run** `npx vitest run tests/lib tests/app tests/i18n tests/db/dining_tables.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** las pantallas siguiendo `/catalog/*` y `/caja`: sin turno abierto la cuadrícula muestra "Abre el turno para empezar" con el formulario de apertura (fondo en pesos con `parsePesosToCents`); turno con movimientos de entrada y salida y botón de corte (efectivo contado; muestra esperado y diferencia; falla de forma legible con `open_orders`); táctil, sin desplazamiento horizontal a 375 px, botones ≥ 44 px, `role="alert"` para errores, bloqueo por inactividad existente.
- [ ] **Step 4: Run** `npx vitest run`, `npm run build`, `npm run lint` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: pantallas de mesas y turno de caja`.

### Task 9: Pantalla de la cuenta

**Files:**
- Create: `src/app/caja/cuenta/[id]/page.tsx` y `_components/*` (selector de productos, configurador, lista de líneas, acciones), `src/lib/orders/configurator.ts`, `tests/lib/orders-configurator.test.ts`
- Modify: `es.json`, `en.json`

**Interfaces:**
- Consumes: Task 7; `catalogImageUrl`, `previewLine`; `ManagerAuthDialog` con `subjectId` (Task 6).
- Produces: ayudantes puros `validateSelection(groups, selectedIds): { ok: boolean; errors: Record<groupId, "min" | "max"> }`, `groupSelectionHint(group, locale)`, `orderTotals(lines)` solo para mostrar.

- [ ] **Step 1: Write the failing tests**: `validateSelection` marca el guisado obligatorio vacío y más de uno elegido; no marca los grupos opcionales; `orderTotals` suma solo líneas activas; paridad es/en.
- [ ] **Step 2: Run** `npx vitest run tests/lib/orders-configurator.test.ts tests/i18n` — Expected: FAIL.
- [ ] **Step 3: Implement** la pantalla: categorías y productos con foto (solo activos); configurador con las secciones del guisado y el precio en vivo; lista de líneas con enviadas y pendientes diferenciadas y las anuladas tachadas con motivo; "Enviar a cocina"; "Anular" en líneas enviadas con motivo y `ManagerAuthDialog` si falta el permiso; cancelar cuenta; aviso "la cuenta cambió" ante `stale` con recarga; refresco con `usePolling`; **táctil y funcional en teléfono y tableta**.
- [ ] **Step 4: Run** `npx vitest run`, `npm run build`, `npm run lint` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: pantalla de cuenta con configurador y envío a cocina`.

### Task 10: Datos de prueba, recorrido manual y cierre

**Files:**
- Modify: `scripts/seed/marykekas.data.ts`, `scripts/seed/marykekas.ts`, `tests/db/seed_marykekas.test.ts` (mesas "Mesa 1" a "Mesa 6" y "Barra", idempotente), `PROJECT_CONTEXT.md`, `docs/HISTORIAL.md`, `docs/PRE_PRODUCCION.md`, `docs/diagramas/base-de-datos.mmd`
- Create: `docs/RECORRIDO_BLOQUE_3A.md`

- [ ] **Step 1:** Ampliar el script y su prueba; `npx supabase db reset`, `npm run seed:marykekas` dos veces (sin duplicados).
- [ ] **Step 2:** Recorrido manual en el navegador integrado (`preview_start`; credenciales del dueño de prueba en `scripts/seed/seed.env.example`): vincular la caja y entrar con PIN de cajero; abrir turno con fondo; abrir Mesa 1; agregar quesadilla verde con extra y crema (total $58.00), pambazo y una bebida; enviar a cocina (ronda 1); agregar y enviar ronda 2; anular una línea enviada como cajero sin `sale.cancel` con PIN de gerente; cuenta para llevar con nombre; dos pestañas editando la misma cuenta (aviso de cambio); cerrar turno con cuenta abierta (rechazo) y cancelar/atender; corte con diferencia; inglés, tema oscuro, vista de teléfono (375 px) y de tableta (768 px) en `/caja`, cuenta y turno; un negocio nuevo no ve nada de Mary Kekas. Registrar PASS/FAIL en `docs/RECORRIDO_BLOQUE_3A.md`; los errores se anotan sin corregir.
- [ ] **Step 3:** `npm test` (dos veces), `npm run build`, `npm run lint`; actualizar `PROJECT_CONTEXT.md`, bitácora, `docs/PRE_PRODUCCION.md` (comprobante atado ya resuelto; sin Realtime; sin pantalla de cocina) y el diagrama (tablas nuevas).
- [ ] **Step 4: Commit** `docs: cierre del bloque 3A`.

---

## Autorevisión del plan

- **Cobertura de la especificación:** §1 datos → Tasks 1-3; §2 operaciones → Tasks 2-6 (turno, movimientos, abrir, agregar/cambiar/quitar, enviar, anular, cancelar, cerrar); comprobante atado → Task 6; §3 pantallas y capa → Tasks 7-9; §4 pruebas y datos → cada tarea, Task 10 y la compuerta; §4b dispositivos → responsive en Tasks 8-9 y Task 10, `usePolling` aislado en Task 7, `send_to_kitchen` con salida lista para la cola de impresión en Task 5.
- **Consistencia de tipos:** `OrderResult`, `OrderErrorKey` y los mensajes de error se definen en Global Constraints y Task 7 y se usan igual en las demás; las firmas SQL de cada Interfaces coinciden con las de Task 7.
- **Review Focus:** cada línea tiene su prueba en la tarea indicada.
