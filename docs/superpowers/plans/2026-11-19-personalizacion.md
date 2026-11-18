# Personalización del negocio y marca Table St. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mostrar la marca Table St. (logo y eslogan elegidos) y permitir que cada restaurante suba su nombre comercial y logo, visibles en pantallas y en el encabezado de cuenta y recibo.

**Architecture:** Tabla `business_profile` (RLS por negocio, escritura solo por función) y bucket `business-logos`. El servidor valida y normaliza el logo con `sharp` en dos versiones (color WebP para pantalla; monocroma 1 bit para ticket). La vista de ticket muestra la versión monocroma. La marca de plataforma sale de `src/config/app.ts` y `public/brand/`.

**Tech Stack:** Next.js 16 App Router, Supabase (Postgres + Storage + RLS), `sharp`, next-intl es/en, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-19-personalizacion-design.md`

## Global Constraints
- Migración siguiente: `0046_business_profile.sql` (la última es `0045`). Patrones: `0013_catalog_storage.sql` (bucket y límites), `0039/0040` (función de escritura `security definer`, `search_path = ''`, solo dueño/gerente sin cuenta interna).
- Nombre comercial 1–60 caracteres (sin caracteres de control, ancho cero ni dirección de texto; misma regla que `0038`/`config.ts` de impresión); sin nombre, la app usa el del negocio.
- Logo: PNG/JPG/WebP/SVG, hasta 2 MB; SVG se rasteriza con `sharp` (nunca se sirve SVG del cliente); lado máximo 512 px → WebP; versión monocroma 1 bit con ancho máximo 384 (58 mm) o 576 (80 mm) puntos según `print_settings`.
- Marca de plataforma: `APP_NAME = "Table St."`, `APP_TAGLINE = "Tu restaurante, bajo control."`, logo `public/brand/table-st-logo.webp` (1536×1024), turquesa `#08B1AA`, tinta `#20272B` (solo logo y detalles grandes; la interfaz conserva el verde del estilo D).
- Estilo D (`src/components/ui/classes.ts`), 44 px, esquinas lg/xl/full, sin sombras, sin `opacity-70/80` en texto (guardias en `tests/lib/design/*`); textos es/en (prueba de sincronía).
- Un fallo con el logo nunca rompe una pantalla ni un ticket: se muestra solo el texto.
- Modelo de mayor capacidad (Opus) para Tareas 1 y 2 (base, almacenamiento, validación de archivos); Sonnet para 3–5.

## Review Focus
- Subir un SVG con script, un archivo que dice ser imagen pero no lo es, o una imagen enorme/de dimensiones absurdas: se rechaza o se neutraliza sin romper el servidor.
- Un negocio intenta leer, cambiar o borrar el logo de otro por ruta o por id.
- Logo muy ancho/alto o con transparencia: la versión monocroma queda legible sobre papel blanco (fondo transparente = blanco).
- Quitar el logo: desaparece de pantallas y tickets; subir otro reemplaza los dos archivos sin dejar huérfanos.
- Impresión a 58 mm: el logo no pasa de 384 puntos ni desborda el ticket.

---

### Task 1: Perfil del negocio y bucket (base)

**Files:** Create `supabase/migrations/0046_business_profile.sql`, `tests/db/business_profile.test.ts`; Modify `tests/db/isolation.test.ts`, `tests/db/privileges.test.ts`.

**Interfaces — Produces:** `public.business_profile(org_id uuid primary key references orgs on delete cascade, display_name text null check (display_name is null or char_length(btrim(display_name)) between 1 and 60), logo_path text null, logo_mono_path text null, updated_at timestamptz not null default now())`; RLS de lectura para miembros activos del negocio, sin escritura directa para `authenticated`; `public.set_business_profile(p_org uuid, p_display_name text, p_logo_path text, p_logo_mono_path text) returns jsonb` (`security definer`, dueño/gerente activo sin cuenta interna, valida que las rutas empiecen con `<org_id>/`); bucket `business-logos` (privado, límite 2 MB, tipos `image/webp` y `image/png`); políticas de storage que solo permiten lectura a miembros del negocio dueño de la carpeta `<org_id>/` y ninguna escritura desde clientes.

- [ ] **Step 1:** Escribir `tests/db/business_profile.test.ts` (patrón de `tests/db/print_settings.test.ts` y `tests/db/catalog_storage.test.ts`): sin fila → nulos; dueño y gerente guardan; cajero, mesero, cocina y cuenta interna no; otro negocio no lee ni cambia; nombre de 61 caracteres, vacío y con caracteres invisibles rechazados; rutas de otro negocio rechazadas; lectura del bucket solo en su carpeta. Expected: falla.
- [ ] **Step 2:** Implementar la migración, `supabase db reset`, `npx vitest run tests/db/business_profile.test.ts`. Expected: PASS.
- [ ] **Step 3: Commit** `feat(personalizacion): perfil del negocio y bucket de logos`.

### Task 2: Procesamiento y servicio del logo

**Files:** Create `src/lib/branding/{images.ts,service.ts,names.ts}`, `tests/lib/branding-images.test.ts`, `tests/db/branding_service.test.ts`.

**Interfaces — Produces:** `normalizeBusinessName(raw: unknown): string | null`; `processLogo(input: Buffer, opts: { maxMonoWidth: 384 | 576 }): Promise<{ color: Buffer /* WebP ≤512px */; mono: Buffer /* PNG 1 bit */ }>` que lanza `LogoError` (`"too_big" | "not_image" | "unsupported" | "empty"`); `monoWidthFor(widthMm: 58 | 80): 384 | 576`; `getBusinessProfile(ctx): Promise<OrderResult<BusinessProfile>>` con `BusinessProfile = { displayName: string; hasLogo: boolean; logoUrl: string | null; logoMonoUrl: string | null }` (URLs firmadas de corta duración o rutas servidas por una ruta de app con control de acceso: decisión del constructor documentada); `saveBusinessName(ctx, raw: unknown)`, `uploadBusinessLogo(ctx, file: File)`, `removeBusinessLogo(ctx)` (solo dueño/gerente; reemplazan y borran archivos anteriores).

- [ ] **Step 1:** Pruebas puras de `processLogo`: PNG/JPG/WebP válidos → WebP ≤512 y PNG con solo píxeles 0/255 y ancho ≤ `maxMonoWidth`; SVG se rasteriza y un SVG con `<script>`/`onload`/referencias externas no ejecuta nada ni falla el servidor; archivo corrupto o `.png` falso → `not_image`; > 2 MB → `too_big`; dimensiones absurdas (p. ej. 20000×20000) → rechazo sin agotar memoria (`limitInputPixels`); transparencia → fondo blanco; `normalizeBusinessName` (límites, invisibles). De servicio con base: subir/quitar/reemplazar sin huérfanos, aislamiento entre negocios, permisos por puesto. Expected: falla.
- [ ] **Step 2:** Implementar siguiendo `src/lib/catalog/images.ts` y `src/lib/print/config.ts`. Mono: escala de grises, umbral con tramado (Floyd–Steinberg o Atkinson) y fondo blanco.
- [ ] **Step 3:** Suite completa, tsc, eslint. **Commit** `feat(personalizacion): validación y conversión del logo y servicio`.

### Task 3: Marca de la plataforma y pantalla `/settings/negocio`

**Files:** Create `src/app/settings/negocio/{page.tsx,actions.ts,_components/BusinessForm.tsx}`, `src/components/BrandLogo.tsx`, `scripts/brand/make-icons.mjs`, `src/app/icon.png`, `src/app/favicon.ico`; Modify `src/config/app.ts` (`APP_TAGLINE`), `src/app/login/page.tsx`, `src/app/register/page.tsx`, `src/app/page.tsx`, `src/app/dashboard/page.tsx`, mensajes es/en.

- [ ] **Step 1:** Pruebas: ruta `/settings/negocio` con `decideRoute` (solo dueño/gerente con correo; patrón de `/settings/impresion`); textos es/en; `APP_TAGLINE`. Expected: falla.
- [ ] **Step 2:** `BrandLogo` (`next/image` o `<img>` con alt "Table St.", versión pequeña y grande); logo + eslogan en login, registro y entrada (`/`); script `make-icons.mjs` con `sharp` que recorta el ícono (mesa con tablet) del logo y genera `icon.png` (512) y `favicon.ico`; pie discreto "Table St. · Tu restaurante, bajo control." en pantallas de administración; pantalla `/settings/negocio`: nombre (contador, errores por campo), subir/quitar logo con vista previa de pantalla y de ticket (usa `processLogo` vía servidor), enlace desde el tablero.
- [ ] **Step 3:** Suite, tsc, eslint, build. **Commit** `feat(personalizacion): marca Table St. y pantalla de datos del negocio`.

### Task 4: Marca del restaurante en pantallas y tickets

**Files:** Modify `src/app/layout.tsx` (título), `src/app/dashboard/page.tsx`, `src/app/caja/page.tsx`, `src/app/caja/unlock/*`, `src/lib/print/{load.ts,ticket.ts,types.ts,receipt.ts}`, `src/app/imprimir/_components/{TicketView.tsx,TicketClient.tsx}`; Test `tests/lib/print/branding.test.ts`.

**Interfaces — Consume:** `getBusinessProfile`. Produce `TicketPayload.logoUrl: string | null` y nombre comercial como encabezado de cuenta/recibo (`print_settings.header` sigue mandando si está definido; si no, nombre comercial; si no, nombre del negocio).

- [ ] **Step 1:** Pruebas: encabezado por prioridad (header de impresión > nombre comercial > nombre del negocio); el ticket de comanda no lleva logo; cuenta y recibo sí lo piden; sin logo o con error de carga el ticket sigue igual; el logo no excede `cols`. Expected: falla.
- [ ] **Step 2:** Implementar: título de pestaña con el nombre del restaurante (cuando hay sesión de negocio), logo y nombre en tablero, caja y PIN, imagen monocroma centrada en cuenta/recibo y en `?vista=1` (`image-rendering: pixelated`, ancho exacto en puntos); fallo de carga → solo texto.
- [ ] **Step 3:** Suite, tsc, eslint, build. **Commit** `feat(personalizacion): nombre y logo del restaurante en pantallas y tickets`.

### Task 5: Verificación, usuarios de prueba y documentación

**Files:** Modify `scripts/seed/*` (usuarios de prueba), `PROJECT_CONTEXT.md`, `docs/HISTORIAL.md`, `docs/PRE_PRODUCCION.md`; Create `docs/RECORRIDO_PERSONALIZACION.md`, `docs/USUARIOS_DE_PRUEBA.md`.

- [ ] **Step 1:** El seed de Mary Kekas crea, además de dueño, gerente, cajero y mesero, un cocinero (`Cocinero Uno`, PIN de prueba); `docs/USUARIOS_DE_PRUEBA.md` lista correo/PIN de cada rol de PRUEBA local y su alcance (marcado como solo para desarrollo, nunca producción).
- [ ] **Step 2:** Suite completa con Docker, build, lint; recorrido en navegador: marca en login/registro/entrada, subir logo (PNG y SVG), nombre en pestaña, tablero y PIN, cuenta y recibo en `?vista=1` a 58 y 80 mm, quitar logo, 375/768 px.
- [ ] **Step 3:** Revisión final independiente (Opus, solo lectura): subida de archivos, aislamiento del bucket, impresión del logo; corregir hallazgos; documentar; **Commit** `docs(personalizacion): recorrido, usuarios de prueba y estado`; pedir a Luis fusionar a `main`.

## Autorrevisión
- Cobertura del spec: marca de plataforma (T3), nombre y logo del restaurante (T1–T4), versión monocroma y ticket (T2, T4), seguridad de archivos y aislamiento (T1–T2), usuarios de prueba pedidos por Luis (T5).
- Tipos: `BusinessProfile` y `processLogo` (T2) usados en T3–T4; `TicketPayload.logoUrl` (T4).
