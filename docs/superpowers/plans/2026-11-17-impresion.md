# Impresión (comanda, cuenta y recibo) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Imprimir comanda de cocina, cuenta del cliente y recibo desde la computadora de la caja (impresora térmica USB cualquiera), con ancho de papel configurable, sin que un fallo de impresión afecte ventas.

**Architecture:** Funciones puras arman el ticket como texto/estructura a partir de datos ya existentes (`OrderDetail`, `SaleDetail`). Rutas de solo lectura `/imprimir/*` renderizan solo el ticket con CSS `@page` del ancho configurado y llaman `window.print()`; un iframe oculto las abre sin interrumpir la pantalla. Configuración (ancho, encabezado, pie) en una tabla nueva por negocio.

**Tech Stack:** Next.js 16 App Router, Supabase (Postgres + RLS), next-intl es/en, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-17-impresion-design.md`

## Global Constraints
- Migración siguiente: `supabase/migrations/0039_print_settings.sql` (la última existente es `0038`).
- Ruling sobre el spec: la configuración es **por negocio** (como `tip_settings`), no por sucursal; Mary Kekas tiene una. Si luego hay varias sucursales con distinto papel, se migra a sucursal.
- Ancho: 58 mm → 32 columnas, 80 mm → 48 columnas (por defecto 80). Encabezado ≤ 60 caracteres, pie ≤ 120.
- La impresión NUNCA cambia datos ni bloquea: un fallo solo muestra aviso con "Reintentar".
- Acceso a tickets = mismo permiso y sesión de caja que la pantalla que los abre (`getOrderAction`, `getSaleAction`, permiso `payment.take` para recibo); nada de rutas públicas.
- Tickets monocromos (sin tokens de color del tema); pantallas de configuración en estilo D (clases de `src/components/ui/classes.ts`, 44 px, esquinas lg/xl/full, sin sombras, sin `opacity-70/80`; hay pruebas guardia en `tests/lib/design/*`).
- Textos es/en en `src/i18n/messages/*.json` (hay prueba de sincronía). Importes con `formatCents` (`src/lib/catalog/money.ts`).
- Opus para Tarea 1 (base/RLS); Sonnet para 2–5; revisión final Opus solo lectura.

## Review Focus
- Producto con nombre muy largo, opciones y nota larga en 32 columnas: se ajusta sin cortar a media palabra ilegible.
- Comanda de una ronda: líneas anuladas y de otras rondas no aparecen; una ronda sin líneas activas no imprime.
- Recibo de venta con reembolso parcial y con propina: los importes coinciden con la venta.
- Usuario sin permiso o de otro negocio abre `/imprimir/...` por URL: no ve nada.
- Bloqueo de ventanas/impresora ausente: aviso con "Reintentar", la orden queda igual.

---

### Task 1: Configuración de impresión (base y servicio)

**Files:** Create `supabase/migrations/0039_print_settings.sql`, `src/lib/print/config.ts`, `tests/db/print_settings.test.ts`.

**Interfaces — Produces:** tabla `public.print_settings(org_id uuid primary key references orgs on delete cascade, width_mm smallint not null default 80 check (width_mm in (58,80)), header text not null default '' check (char_length(header) <= 60), footer text not null default '' check (char_length(footer) <= 120), updated_at timestamptz not null default now())`; RLS: `select` para miembros activos del negocio (todas las cajas leen), `insert/update` solo dueño/gerente activo (mismo patrón que `tip_settings`, ver 0023). `PrintConfig = { widthMm: 58 | 80; header: string; footer: string }`; `getPrintConfig(ctx): Promise<OrderResult<PrintConfig>>` (sin fila → 80 mm, encabezado = nombre del negocio, pie vacío); `savePrintConfig(ctx, input: unknown): Promise<OrderResult<PrintConfig>>` (valida y recorta; solo dueño/gerente).

- [ ] **Step 1:** Escribir `tests/db/print_settings.test.ts` (patrón de `tests/db/tips_service.test.ts`): sin fila devuelve valores por defecto; dueño guarda y lee; cajero lee pero no guarda; otro negocio no ve ni cambia; ancho 70, encabezado de 61 y pie de 121 se rechazan. Expected: falla.
- [ ] **Step 2:** Implementar migración y `config.ts`; `supabase db reset`; `npx vitest run tests/db/print_settings.test.ts`. Expected: PASS.
- [ ] **Step 3: Commit** `feat(impresion): configuración de impresión por negocio`.

### Task 2: Armado de tickets (funciones puras)

**Files:** Create `src/lib/print/{wrap.ts,comanda.ts,receipt.ts,types.ts}`, `tests/lib/print/*.test.ts`.

**Interfaces — Produces:** `type TicketLine = { text: string; style?: "bold" | "big"; align?: "left" | "center" | "right" }`; `wrapText(text: string, cols: number): string[]` (parte por palabras; palabras más largas que `cols` se cortan en `cols`); `twoCol(left: string, right: string, cols: number): string[]` (izquierda ajustada, derecha pegada al margen); `buildComanda(order: OrderDetail, round: number, ctx: { cols: number; label: string; waiter: string | null; now: Date; locale: "es" | "en" }): TicketLine[] | null` (null si la ronda no tiene líneas activas); `buildAccount(order: OrderDetail, cfg: PrintConfig & { cols: number }, ctx): TicketLine[]`; `buildReceipt(sale: SaleDetail, cfg, ctx): TicketLine[]`.

- [ ] **Step 1:** Pruebas: `wrapText` en 32 y 48 columnas (palabra larga, texto vacío, acentos); `twoCol` con importe `$1,234.50`; `buildComanda` incluye solo líneas `status="active"` y `round` pedido, con opciones y nota, orden estable, devuelve `null` sin líneas; `buildReceipt` totales/pagos/propina/cambio/folio y reembolsos coinciden con `SaleDetail` (`src/lib/orders/service.ts`); toda línea de salida ≤ `cols`. Expected: falla.
- [ ] **Step 2:** Implementar sin dependencias nuevas (usar `formatCents` y `format-when.ts` para fechas). Expected: PASS; `npx tsc --noEmit`.
- [ ] **Step 3: Commit** `feat(impresion): armado puro de comanda, cuenta y recibo`.

### Task 3: Vistas de ticket y botones de imprimir

**Files:** Create `src/app/imprimir/{comanda/[orderId]/[round]/page.tsx,cuenta/[orderId]/page.tsx,recibo/[orderId]/page.tsx}`, `src/app/imprimir/_components/{TicketView.tsx,PrintFrame.tsx,usePrint.ts}`; Modify `src/app/caja/cuenta/[id]/_components/AccountScreen.tsx`, `OrderLines.tsx`, `src/app/caja/venta/[id]/_components/SaleReceipt.tsx`; mensajes es/en; Test `tests/lib/print/access.test.ts`.

**Interfaces:** Consume `buildComanda/buildAccount/buildReceipt`, `getPrintConfig`, `getOrderAction`, `getSaleAction`. Produces `usePrint(): { print(url: string): void; failed: boolean; retry(): void }` (crea un iframe oculto a `url`, espera `afterprint`/tiempo máximo y marca `failed` si el iframe no carga); `TicketView({ lines, widthMm })` (renderiza líneas monoespaciadas, `@page { size: <ancho>mm auto; margin: 0 }`, sin colores del tema, llama `window.print()` al montar).

- [ ] **Step 1:** Pruebas puras de acceso/redirección de las rutas `/imprimir/*` con `decideRoute` (patrón de `tests/lib/devices-view.test.ts`): sin sesión → `/login`; con sesión de caja pasa. Prueba de que `usePrint` no se invoca en el servidor (módulo "use client"). Expected: falla.
- [ ] **Step 2:** Implementar rutas y componentes. Botones: tras `send()` exitoso en `AccountScreen` imprimir la comanda de la ronda devuelta (`d.round`) sin esperar a la impresión y con aviso "No se pudo imprimir. Reintentar" si falla; "Imprimir cuenta" en la cuenta abierta con líneas; "Reimprimir comanda" por ronda en `OrderLines`; "Imprimir recibo" en `SaleReceipt`. 44 px, es/en.
- [ ] **Step 3:** Suite completa, tsc, eslint, build. **Commit** `feat(impresion): vistas de ticket y botones de imprimir`.

### Task 4: Pantalla de configuración y guía

**Files:** Create `src/app/settings/impresion/{page.tsx,actions.ts,_components/PrintSettingsForm.tsx}`, `docs/IMPRESION_CAJA.md`; Modify enlace en `src/app/dashboard/page.tsx`, mensajes es/en.

**Interfaces:** Consume `getPrintConfig/savePrintConfig`, `usePrint`, `buildComanda`. Produce ruta `/imprimir/prueba` (ticket de prueba con el ancho y encabezado guardados).

- [ ] **Step 1:** Prueba de que `/settings/impresion` solo la abre dueño/gerente con correo (patrón de `/dispositivos`) y de validación (`savePrintConfig` con valores límite). Expected: falla.
- [ ] **Step 2:** Implementar: selector 58/80 mm (radio de botones 44 px), campos encabezado y pie con contador, vista previa del ticket, botón "Imprimir prueba". Escribir `docs/IMPRESION_CAJA.md` (acceso directo de Chrome con `--kiosk-printing`, impresora predeterminada, ancho del papel, qué hacer si no imprime).
- [ ] **Step 3:** Suite, tsc, eslint, build. **Commit** `feat(impresion): ajustes de impresión, ticket de prueba y guía`.

### Task 5: Verificación y documentación

**Files:** Modify `PROJECT_CONTEXT.md`, `docs/HISTORIAL.md`, `docs/PRE_PRODUCCION.md`; Create `docs/RECORRIDO_IMPRESION.md`.

- [ ] **Step 1:** Suite completa con Docker, build y lint. Recorrido en navegador con la base de prueba: enviar a cocina → se abre la impresión de la comanda de esa ronda; imprimir cuenta; recibo tras cobrar; reimprimir; configurar 58 mm y ver el ticket; 375/768 px; ticket de prueba.
- [ ] **Step 2:** Documentar (qué falta probar con la impresora física de Mary). **Commit** `docs(impresion): recorrido y estado`.
- [ ] **Step 3:** Revisión final independiente (Opus, solo lectura) sobre acceso a `/imprimir/*` y que imprimir nunca altera datos; corregir hallazgos; pedir a Luis fusionar a `main`.

## Autorrevisión
- Cobertura del spec: comanda/cuenta/recibo y reimpresión (T2–T3), ancho/encabezado/pie (T1, T4), sin diálogo + guía (T4), fallo sin bloquear (T3), pruebas exigidas (T1–T3).
- Tipos: `PrintConfig` definido en T1 y usado en T2–T4; `TicketLine` en T2 y usado en T3–T4.
