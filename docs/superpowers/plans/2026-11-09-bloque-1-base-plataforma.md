# Bloque 1: Base de la plataforma — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dejar funcionando la base multi-negocio: proyecto, esquema con RLS probado, registro del negocio, acceso con correo (dueño/gerente) y con PIN (empleados), roles y permisos, nombre en una constante, idiomas y tema.

**Architecture:** Next.js (App Router) habla con un Supabase local (Docker). El aislamiento vive en la base (`org_id` + RLS, funciones `SECURITY DEFINER` mínimas); la app nunca filtra por negocio por su cuenta. Las pruebas de aislamiento se escriben y pasan antes de cualquier pantalla. Los empleados son usuarios reales de Supabase Auth; el servidor verifica el PIN y abre su sesión.

**Tech Stack:** Next.js 15 (App Router), TypeScript, Tailwind, Supabase (Postgres, Auth, RLS) con Supabase CLI, `@supabase/ssr`, Vitest, `next-intl`, `bcryptjs`.

**Spec:** `docs/superpowers/specs/2026-11-09-table-st-design.md` (secciones 1, 2 y 5; el Bloque 1 es la sección 6).

## Global Constraints

- Nombre del producto ("Table St.") en UNA sola constante `APP_NAME` en `src/config/app.ts`; nunca fijo en componentes, traducciones ni nombres de tablas.
- Toda tabla de negocio lleva `org_id` y RLS activado; las operativas llevan además `branch_id`.
- Fase 1 usa una sola sucursal, pero `branches` existe desde el inicio.
- Roles: `owner`, `manager`, `cashier`, `waiter`. Permisos finos como lista editable por negocio (tablas, no código fijo).
- PIN de 4 a 6 dígitos, solo hash, único por empleado dentro del negocio. 5 intentos fallidos bloquean 5 minutos.
- Importes (bloques futuros) en centavos enteros.
- Idiomas es/en, tema claro/oscuro. Interfaz en español por defecto.
- Windows, sin Python: scripts en Node/TypeScript o shell de Git Bash.
- Sin código de caja, catálogo, turnos ni impresión en este bloque.

## Review Focus

- Un usuario sin membresía (o con sesión de otro negocio) consulta cualquier tabla: debe recibir 0 filas, no un error filtrado ni datos ajenos.
- Un empleado desactivado intenta entrar con su PIN correcto: debe ser rechazado igual que un PIN incorrecto.
- Dos empleados del mismo negocio con el mismo PIN: el segundo alta debe fallar con mensaje claro; en negocios distintos sí se permite.
- Bloqueo por intentos: el contador no debe reiniciarse al cambiar de empleado ni permitir adivinar con PIN correcto durante el bloqueo.
- Un cajero intenta una acción que exige permiso con el PIN de otro cajero (no gerente): debe fallar; con PIN de gerente de otro negocio también.

---

### Task 1: Proyecto base, constante de nombre, idiomas y tema

**Files:**
- Create: proyecto Next.js en la raíz (`package.json`, `src/app/...`), `src/config/app.ts`, `src/i18n/messages/es.json`, `src/i18n/messages/en.json`, `src/components/ThemeToggle.tsx`, `src/components/LocaleToggle.tsx`
- Test: `tests/config/app.test.ts`, `tests/i18n/messages.test.ts`

**Interfaces:**
- Produces: `export const APP_NAME: string` en `src/config/app.ts`; mensajes es/en con las mismas claves; `ThemeToggle` (clase `dark` en `<html>`, guardada en `localStorage`); `LocaleToggle` (cookie `locale`).

- [ ] **Step 1:** Crear el proyecto con `npx create-next-app@latest . --ts --tailwind --app --src-dir --eslint --use-npm` (aceptar carpeta con archivos existentes) y agregar Vitest (`npm i -D vitest`), con script `"test": "vitest run"`.
- [ ] **Step 2:** Escribir `tests/config/app.test.ts`: `APP_NAME` es un string no vacío; y un test que recorre `src/` con `fs` y falla si algún archivo distinto de `src/config/app.ts` contiene el literal `Table St`. Escribir `tests/i18n/messages.test.ts`: las claves de `es.json` y `en.json` son idénticas (aplanadas).
- [ ] **Step 3:** Ejecutar `npm test`. Esperado: FAIL (no existe `app.ts` ni los JSON).
- [ ] **Step 4:** Crear `APP_NAME = "Table St."`, los JSON con las claves iniciales (`common.login`, `common.logout`, `common.theme`, `common.language`) y los componentes `ThemeToggle`/`LocaleToggle`. Usar `next-intl` leyendo la cookie `locale`; el nombre se inyecta en mensajes como parámetro `{appName}`, no escrito en los JSON.
- [ ] **Step 5:** `npm test` y `npm run build`. Esperado: PASS y build sin errores.
- [ ] **Step 6:** Commit `feat: proyecto base con constante de nombre, idiomas y tema`.

### Task 2: Supabase local y esquema multi-negocio con RLS

**Files:**
- Create: `supabase/config.toml` (vía `npx supabase init`), `supabase/migrations/0001_core_schema.sql`, `.env.local.example`
- Test: `tests/db/schema.test.ts`

**Interfaces:**
- Produces: tablas `orgs(id, name, created_at)`, `branches(id, org_id, name)`, `memberships(id, org_id, user_id, role, display_name, active, pin_hash, pin_locked_until, pin_failed_attempts)`, `permissions(key)`, `role_permissions(org_id, role, permission_key)`, `access_log(id, org_id, membership_id, event, created_at)`. Función SQL `auth_org_ids() returns setof uuid` (negocios del `auth.uid()` activo) y `has_permission(p_org uuid, p_key text) returns boolean`.
- Permisos iniciales sembrados: `sale.cancel`, `sale.refund`, `discount.apply`, `promotion.remove`, `staff.manage`, `settings.manage`.

- [ ] **Step 1:** Verificar Docker y levantar `npx supabase init` + `npx supabase start`. Esperado: URL y claves locales impresas. Si Docker no está instalado, detenerse y avisar a Luis (es prerrequisito).
- [ ] **Step 2:** Escribir `tests/db/schema.test.ts` (conexión con la clave de servicio local): toda tabla de `public` con columna `org_id` tiene `relrowsecurity = true`; existen las tablas listadas arriba. Ejecutar: FAIL.
- [ ] **Step 3:** Escribir `0001_core_schema.sql`: las tablas con claves foráneas; `unique (org_id, pin_hash)` para PIN único por negocio (el hash debe ser determinista por negocio, ver Task 5); RLS activado; políticas: `select` solo cuando `org_id in (select auth_org_ids())`; escritura solo con `has_permission(org_id, 'staff.manage')` o `settings.manage` según tabla; `access_log` solo inserción por servidor.
- [ ] **Step 4:** `npx supabase db reset` y `npm test`. Esperado: PASS.
- [ ] **Step 5:** Commit `feat: esquema multi-negocio con RLS`.

### Task 3: Pruebas de aislamiento entre negocios

**Files:**
- Create: `tests/db/helpers.ts` (`createOrgWithOwner(name): Promise<{orgId, userId, client}>`, cliente autenticado por usuario)
- Test: `tests/db/isolation.test.ts`

**Interfaces:**
- Consumes: esquema de Task 2.
- Produces: `createOrgWithOwner` reutilizable por pruebas posteriores.

- [ ] **Step 1:** Escribir `isolation.test.ts`: crear negocios A y B con dueños. Para cada tabla de `public` con `org_id` (descubierta consultando el catálogo, así las tablas futuras entran solas): el cliente de A hace `select` y ve solo filas de A; `insert` con `org_id` de B falla; `update`/`delete` sobre filas de B afectan 0 filas; un usuario sin membresía ve 0 filas.
- [ ] **Step 2:** Ejecutar. Esperado: FAIL donde falte alguna política; corregir políticas en una migración `0002_rls_fixes.sql` hasta que pase. Si todo pasa a la primera, comprobar que la prueba realmente detecta fallos desactivando temporalmente una política.
- [ ] **Step 3:** Commit `test: aislamiento entre negocios`. **Compuerta:** no se inicia Task 4 si esta suite falla.

### Task 4: Registro del negocio y roles por defecto

**Files:**
- Create: `supabase/migrations/0003_register_org.sql`, `src/app/register/page.tsx` y acción de servidor `src/app/register/actions.ts`, `src/lib/supabase/{server,client}.ts`
- Test: `tests/db/register_org.test.ts`

**Interfaces:**
- Produces: función SQL `register_org(p_org_name text, p_branch_name text, p_display_name text) returns uuid` (usa `auth.uid()`; crea org, sucursal, membresía `owner`, y siembra `role_permissions` por defecto: owner y manager con todos; cashier y waiter con ninguno). `supabase/server.ts`: `createServerClient(): SupabaseClient` y `createAdminClient(): SupabaseClient` (clave de servicio, solo servidor).

- [ ] **Step 1:** Escribir `register_org.test.ts`: tras registrar, el usuario tiene una membresía `owner`, una sucursal y `has_permission(org, 'sale.cancel')` es true; un segundo usuario no ve ese negocio; llamarla sin sesión falla.
- [ ] **Step 2:** Ejecutar. Esperado: FAIL (no existe la función).
- [ ] **Step 3:** Implementar `register_org` (`SECURITY DEFINER`, `search_path` fijo) y la pantalla/acción de registro (correo, contraseña, nombre del negocio) que crea el usuario en Auth y llama a la función.
- [ ] **Step 4:** `npm test`. Esperado: PASS. Probar a mano el registro en `http://localhost:3000/register`.
- [ ] **Step 5:** Commit `feat: registro del negocio`.

### Task 5: Acceso con correo y empleados con PIN

**Files:**
- Create: `supabase/migrations/0004_pin_access.sql`, `src/lib/auth/pin.ts`, `src/app/login/page.tsx`, `src/app/caja/unlock/page.tsx`, `src/app/caja/unlock/actions.ts`, `src/app/staff/page.tsx` (alta, desactivación, restablecer PIN), `src/middleware.ts`
- Test: `tests/auth/pin.test.ts`, `tests/db/pin_access.test.ts`

**Interfaces:**
- Produces en `src/lib/auth/pin.ts`: `hashPin(orgId: string, pin: string): Promise<string>` (bcrypt con sal fija por negocio derivada del `orgId` para permitir la unicidad por negocio), `verifyPin(orgId, pin, hash): Promise<boolean>`, `isValidPin(pin: string): boolean` (4 a 6 dígitos). Acción `unlockWithPin(membershipId: string, pin: string): Promise<{ok: true} | {ok: false, reason: 'invalid' | 'locked' | 'inactive'}>`. SQL: `register_pin_failure(p_membership uuid)` (suma intento y bloquea 5 minutos al llegar a 5) y `reset_pin_failures(p_membership uuid)`.
- Cada empleado es un usuario de Auth con correo interno `<uuid>@staff.invalid`; `unlockWithPin` verifica el PIN con el cliente admin y abre sesión para ese usuario.

- [ ] **Step 1:** Escribir `pin.test.ts`: `isValidPin('123')` false, `'1234'` y `'123456'` true, `'1234567'` y `'12a4'` false; `verifyPin` acepta el correcto y rechaza el incorrecto; mismo PIN en dos `orgId` produce hashes distintos.
- [ ] **Step 2:** Escribir `pin_access.test.ts`: alta de dos empleados con el mismo PIN en el mismo negocio falla; en negocios distintos pasa; tras 5 fallos, `unlockWithPin` con el PIN correcto devuelve `locked` hasta que pasan 5 minutos (simular moviendo `pin_locked_until`); el contador no se mezcla entre empleados; empleado inactivo devuelve `inactive`; cada evento escribe en `access_log`.
- [ ] **Step 3:** Ejecutar ambos. Esperado: FAIL.
- [ ] **Step 4:** Implementar `pin.ts`, la migración, `unlockWithPin` y las pantallas: login con correo para dueño/gerente, vinculación de la computadora de caja (cookie firmada con `org_id` y `branch_id`, solo la crea un dueño/gerente con sesión), pantalla de caja con lista de nombres y teclado de PIN, bloqueo por inactividad (2 minutos, valor en `src/config/app.ts` como `IDLE_LOCK_MS`) y botón "cambiar usuario". El middleware redirige a login o a la pantalla de PIN según corresponda.
- [ ] **Step 5:** `npm test`. Esperado: PASS. Prueba manual: vincular, entrar con PIN, esperar el bloqueo.
- [ ] **Step 6:** Commit `feat: acceso con correo y PIN`.

### Task 6: Permisos editables y autorización con PIN de gerente

**Files:**
- Create: `src/lib/auth/permissions.ts`, `src/app/settings/permissions/page.tsx`, `src/components/ManagerAuthDialog.tsx`, `src/lib/auth/authorize.ts`
- Test: `tests/auth/authorize.test.ts`, `tests/db/permissions.test.ts`

**Interfaces:**
- Consumes: `has_permission`, `verifyPin`, `createAdminClient`.
- Produces: `can(permissionKey: string): Promise<boolean>` (sesión actual); `authorizeWithManagerPin(membershipId: string, pin: string, permissionKey: string): Promise<{ok: true, authorizedBy: string} | {ok: false, reason: 'invalid' | 'no_permission' | 'locked'}>` — el autorizador debe ser del mismo negocio que la sesión y tener el permiso.

- [ ] **Step 1:** Escribir `permissions.test.ts`: el dueño edita `role_permissions` de su negocio y el cambio se refleja en `has_permission`; un cajero no puede editarlas; el cambio en un negocio no afecta a otro.
- [ ] **Step 2:** Escribir `authorize.test.ts`: PIN de gerente del mismo negocio con permiso devuelve `ok` y su id; PIN de otro cajero devuelve `no_permission`; PIN de gerente de OTRO negocio devuelve `invalid`; fallos repetidos usan el mismo bloqueo de Task 5.
- [ ] **Step 3:** Ejecutar. Esperado: FAIL.
- [ ] **Step 4:** Implementar `permissions.ts`, `authorize.ts`, la pantalla de edición de permisos por rol (casillas, solo con `settings.manage`) y `ManagerAuthDialog`.
- [ ] **Step 5:** `npm test` (suite completa, incluida la de aislamiento). Esperado: todo PASS.
- [ ] **Step 6:** Commit `feat: permisos editables y autorización de gerente`.

### Task 7: Cierre del bloque

**Files:**
- Modify: `PROJECT_CONTEXT.md`, `docs/HISTORIAL.md`

- [ ] **Step 1:** `npm test && npm run build && npm run lint`. Esperado: todo sin errores.
- [ ] **Step 2:** Actualizar `PROJECT_CONTEXT.md` (estado: Bloque 1 construido; siguiente: plan del Bloque 2, catálogo) y añadir una línea a `docs/HISTORIAL.md`.
- [ ] **Step 3:** Commit `docs: cierre del bloque 1`.

---

## Fuera de este plan

Catálogo, caja, folio, turnos, reloj checador e impresión (bloques 2 a 5, cada uno con su plan). La función de folio y la inmutabilidad de ventas se implementan junto con la tabla `orders` en el bloque de caja.
