# Dispositivos (lista, nombre y eliminar) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Registrar cada equipo vinculado como caja, mostrarlo en una pantalla de administración, renombrarlo y eliminarlo cortando de verdad su acceso.

**Architecture:** Tabla `devices` + cookie `caja_device` v2 con el id del equipo. `readDevice()` (único punto de lectura, `src/lib/auth/session.ts`) además de verificar la firma confirma en la base que el equipo existe y coincide con negocio/sucursal; si no, devuelve `null` (computadora no vinculada). Vincular crea la fila; eliminar la borra. Pantalla `/dispositivos` para dueño/gerente.

**Tech Stack:** Next.js 16 App Router, Supabase (Postgres + RLS), next-intl es/en, Vitest (pruebas de base con Docker).

**Spec:** `docs/superpowers/specs/2026-11-17-dispositivos-design.md`

## Global Constraints
- Migración siguiente: `supabase/migrations/0037_devices.sql`. Multi-tenant con RLS; patrón de `access_log` y `memberships` (ver 0001/0006).
- Cookie v1 deja de valer (hay que re-vincular una vez); `verifyDevice` nunca lanza.
- Solo dueño/gerente activo con sesión de correo administra equipos (`authorizeDeviceManager`, `src/lib/auth/link.ts`).
- Nombre: 1–60 caracteres tras `trim`; por defecto "Caja N" (N = menor número libre en la sucursal).
- `last_seen_at` se actualiza como máximo cada 10 minutos por equipo.
- Eventos de `access_log`: `device_linked` (existe), `device_unlinked` (existe), `device_removed` (nuevo), `device_renamed` (nuevo).
- Estilo D: clases de `src/components/ui/classes.ts`, 44 px, `tnum`, esquinas lg/xl/full, sin sombras; textos es/en en `src/i18n/messages/*.json`.
- Modelo de mayor capacidad (Opus) para Tareas 1–3 (acceso/seguridad/migración); Sonnet para 4–5.

## Review Focus
- Equipo eliminado con la cookie aún en el navegador: no lista empleados, no acepta PIN, `/caja` lo manda a vincular.
- Dueño de A intenta renombrar/eliminar un equipo de B (por id ajeno): nada cambia.
- Cookie v1, alterada, vencida, o v2 con id de otro negocio/sucursal: no vale.
- Dos computadoras vinculadas con el mismo nombre; nombre vacío/solo espacios/61 caracteres.
- Falla de la consulta a la base al leer el dispositivo: tratar como no vinculado (no abrir acceso), sin lanzar.

---

### Task 1: Tabla `devices`, RLS y funciones

**Files:** Create `supabase/migrations/0037_devices.sql`, `tests/db/devices.test.ts`.

**Interfaces:**
- Produces (SQL): tabla `public.devices(id uuid pk default gen_random_uuid(), org_id uuid not null references orgs, branch_id uuid not null references branches, name text not null check (char_length(btrim(name)) between 1 and 60), linked_by uuid references memberships(id), linked_at timestamptz not null default now(), last_seen_at timestamptz)`; índice `(org_id, branch_id)`. RLS activada: `select` y `update (name)` para dueño/gerente activo del `org_id` (mismo patrón que otras tablas); sin `insert`/`delete` para `authenticated` (los hace el servidor con service role). Función `public.device_exists(p_device uuid, p_org uuid, p_branch uuid) returns boolean` (`security definer`, solo `service_role`). Función `public.touch_device(p_device uuid) returns void` (`security definer`, solo `service_role`, actualiza `last_seen_at = now()` si es nulo o tiene más de 10 minutos). `access_log.event` acepta `device_removed` y `device_renamed` (si hay `check`, ampliarlo).

- [ ] **Step 1:** Escribir `tests/db/devices.test.ts` (patrón de `tests/db/device_link.test.ts`) con: A ve solo sus equipos, B no ve los de A; empleado (no dueño/gerente) no lee; `authenticated` no puede insertar ni borrar; update de `name` por dueño de A sí, por dueño de B sobre equipo de A no cambia nada; `device_exists` verdadero solo con org y sucursal correctas y falso tras borrar; `touch_device` no mueve `last_seen_at` dentro de 10 minutos. Expected: falla (tabla no existe).
- [ ] **Step 2:** Implementar la migración. Correr `supabase db reset` y `npx vitest run tests/db/devices.test.ts`. Expected: PASS.
- [ ] **Step 3: Commit** `feat(dispositivos): tabla devices con RLS y funciones`.

### Task 2: Cookie v2 y `readDevice` con comprobación en base

**Files:** Modify `src/lib/auth/device.ts`, `src/lib/auth/session.ts`, `src/proxy.ts` (solo si el tipo cambia); Test `tests/auth/device.test.ts`, `tests/db/device_read.test.ts`.

**Interfaces:**
- Consumes: `device_exists`, `touch_device` (Task 1).
- Produces: `DeviceLink = { orgId: string; branchId: string; deviceId: string }`; `signDevice(link: DeviceLink, now?: number): string` (v2, valida los tres UUID); `verifyDevice(value, now?): DeviceLink | null` (v1 → `null`); `readDevice(): Promise<DeviceLink | null>` que, tras `verifyDevice`, llama a `device_exists` con el cliente admin y devuelve `null` si es falso o si la consulta falla (sin lanzar); `touchDevice(deviceId: string): Promise<void>` (no lanza).

- [ ] **Step 1:** Actualizar `tests/auth/device.test.ts`: ida y vuelta con `deviceId`; v1 y firmas alteradas → `null`; `signDevice` con `deviceId` inválido lanza. Crear `tests/db/device_read.test.ts` (mock de `next/headers` cookies): cookie válida con fila existente → vínculo; fila borrada → `null`; id de otro negocio/sucursal → `null`; error de consulta → `null`. Expected: falla.
- [ ] **Step 2:** Implementar `device.ts` (VERSION 2, campo `d`) y `readDevice` en `session.ts`. Revisar los ~20 llamadores de `readDevice`/`DeviceLink` (`grep`) y los tipos en `tests/` que construyen `DeviceLink`; añadir `deviceId` donde haga falta sin cambiar su comportamiento.
- [ ] **Step 3:** `npx tsc --noEmit`, suite completa. Expected: verde.
- [ ] **Step 4: Commit** `feat(dispositivos): cookie v2 y readDevice comprueba el equipo en la base`.

### Task 3: Vincular con nombre, desvincular, última vez en uso

**Files:** Modify `src/app/caja/link/actions.ts`, `src/app/caja/link/page.tsx` (+ formulario), `src/app/caja/unlock/actions.ts`; Create `src/lib/auth/devices.ts`; Test `tests/db/devices_service.test.ts`.

**Interfaces:**
- Consumes: `signDevice`, `touchDevice`, `authorizeDeviceManager`, `authorizeDeviceLink`.
- Produces (`src/lib/auth/devices.ts`, servidor): `defaultDeviceName(existing: string[]): string` (puro: "Caja N" con el menor N libre, ignorando mayúsculas); `normalizeDeviceName(raw: unknown): string | null` (trim, 1–60); `createDevice(admin, { orgId, branchId, membershipId, name }): Promise<{ id: string }>`; `listDevices(caller, orgId): Promise<DeviceRow[]>` con `DeviceRow = { id, name, branchId, branchName, linkedByName: string | null, linkedAt: string, lastSeenAt: string | null }`; `renameDevice(caller, orgId, id, name): Promise<"ok" | "invalid" | "not_found" | "forbidden">`; `removeDevice(caller, admin, orgId, id): Promise<"ok" | "not_found" | "forbidden">` (registra `device_removed`/`device_renamed` en `access_log`).

- [ ] **Step 1:** Pruebas puras de `defaultDeviceName`/`normalizeDeviceName` (tests/lib) y de servicio en `tests/db/devices_service.test.ts`: vincular crea fila y devuelve cookie v2 que `readDevice` acepta; mismo nombre en dos equipos permitido; eliminar con id de otro negocio → `not_found`; empleado → `forbidden`; tras eliminar, `readDevice` → `null`; `touchDevice` solo cada 10 min. Expected: falla.
- [ ] **Step 2:** Implementar `devices.ts`; `linkDeviceAction` lee `name` del formulario (campo con valor por defecto precalculado), crea la fila, firma v2; `unlinkDeviceAction` borra la fila de su propio equipo y la cookie; el desbloqueo con PIN llama a `touchDevice` (sin esperar errores).
- [ ] **Step 3:** Suite, tsc, eslint. **Commit** `feat(dispositivos): vincular con nombre, eliminar y última vez en uso`.

### Task 4: Pantalla `/dispositivos`

**Files:** Create `src/app/dispositivos/{page.tsx,actions.ts,_components/DevicesList.tsx}`; Modify `src/app/dashboard/page.tsx` (mosaico/enlace), `src/proxy.ts` o `src/lib/auth/routing.ts` si las rutas protegidas se listan, mensajes es/en; Test `tests/lib/devices-view.test.ts`.

**Interfaces:** Consume `listDevices`, `renameDevice`, `removeDevice`. Produces `formatLastSeen(iso: string | null, now: Date, locale: "es" | "en"): string` puro ("Nunca", "hoy 10:32", "ayer", "12 nov").

- [ ] **Step 1:** Pruebas de `formatLastSeen` (nunca, hoy, ayer, más antiguo; es/en) y de que la ruta está protegida (patrón `tests/auth/routing.test.ts`). Expected: falla.
- [ ] **Step 2:** Implementar: lista (nombre, sucursal, vinculado por/cuándo, última vez), renombrar en línea con guardado, "Eliminar" con diálogo de confirmación (usar `useDialogFocus`, texto "Este equipo dejará de funcionar y habrá que volver a vincularlo"), estados vacío/error, 44 px y estilo D, sin desborde a 320 px.
- [ ] **Step 3:** Suite, tsc, eslint, build. **Commit** `feat(dispositivos): pantalla de dispositivos con renombrar y eliminar`.

### Task 5: Verificación y documentación

**Files:** Modify `PROJECT_CONTEXT.md`, `docs/HISTORIAL.md`, `docs/PRE_PRODUCCION.md`; Create `docs/RECORRIDO_DISPOSITIVOS.md`.

- [ ] **Step 1:** Suite completa con Docker, build y lint. Recorrido en navegador con la base de prueba: vincular con nombre, ver lista, renombrar, eliminar un equipo y comprobar que su siguiente acción lo manda a vincular y que no muestra empleados; 375/768 px.
- [ ] **Step 2:** Documentar (incluida la regla "hay que re-vincular los equipos una vez", y pendiente de probar la cámara con HTTPS en tableta, `docs/PRUEBA_CAMARA_HTTPS.md`). **Commit** `docs(dispositivos): recorrido y estado`.
- [ ] **Step 3:** Revisión final independiente de la rama (Opus, solo lectura) sobre acceso/aislamiento; corregir hallazgos; pedir a Luis fusionar a `main`.

## Autorrevisión
- Cobertura del spec: tabla/RLS (T1), cookie v2 y corte de acceso (T2), nombre/default/última vez/desvincular (T3), pantalla y eliminar (T4), pruebas exigidas repartidas T1–T3, docs (T5).
- Tipos: `DeviceLink` con `deviceId` definido en T2 y usado en T3; `DeviceRow` definido en T3 y consumido en T4.
