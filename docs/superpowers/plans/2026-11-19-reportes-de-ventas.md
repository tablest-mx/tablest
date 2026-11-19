# Panel y reportes de ventas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que el dueño y el gerente vean y exporten lo vendido por semana y por mes (resumen, gráfica por día, desgloses y cortes de caja), con cifras que cuadran con los cortes de turno.

**Architecture:** Funciones SQL de agregación (`security definer`, permiso `reports.view`) que devuelven `jsonb`; capa TypeScript con periodos en la zona horaria de la sucursal y exportación CSV; pantalla `/reportes` y rutas de descarga.

**Tech Stack:** Next.js 16 App Router, Supabase (Postgres + RLS), next-intl es/en, Vitest. Sin dependencias nuevas.

**Spec:** `docs/superpowers/specs/2026-11-19-reportes-de-ventas-design.md`

## Global Constraints
- Migración siguiente: `0048_sales_reports.sql` (la última es `0047`). Patrones: `0029_shift_close_payments_tips.sql` (`get_shift_summary`, `_shift_totals`), `0039/0040` (funciones y permisos), `0041` (permiso nuevo y relleno por rol).
- Definiciones del spec (fecha = `closed_at` en zona de la sucursal; reembolsos en su fecha; ventas netas sin propina; canceladas y líneas anuladas no cuentan; semana lunes–domingo).
- Permiso `reports.view` solo para dueño y gerente; funciones con `search_path = ''`, grants mínimos, validan negocio y sucursal; amplía `tests/db/isolation.test.ts` y `privileges.test.ts` sin debilitarlas.
- Estilo D (`src/components/ui/classes.ts`), 44 px, esquinas lg/xl/full, sin sombras, sin `opacity-70/80` en texto, `tnum` en importes (guardias en `tests/lib/design/*`); es/en; gráficas con CSS/SVG propio y valores en texto.
- Dinero: importes siempre en centavos enteros; sin redondeos en TypeScript salvo para mostrar.
- Opus para Tarea 1 (base y conciliación); Sonnet para 2–5; revisión final Opus de solo lectura.

## Review Focus
- Venta a las 23:59 y a las 00:01 del domingo/fin de mes: cae en el día/semana/mes correctos en la zona de la sucursal.
- Reembolso de una venta de la semana pasada hecho esta semana: resta esta semana.
- Cuenta con descuento + promoción + propina + pago dividido: el desglose por forma de pago suma el total y las propinas no inflan ventas.
- Rango sin ventas: ceros, sin errores ni divisiones entre cero (ticket promedio).
- CSV con producto "=HYPERLINK(...)" o con comas y comillas.

---

### Task 1: Funciones de reportes y permiso (base)

**Files:** Create `supabase/migrations/0048_sales_reports.sql`, `tests/db/sales_reports.test.ts`; Modify `tests/db/isolation.test.ts`, `tests/db/privileges.test.ts`.

**Interfaces — Produces:** permiso `reports.view` (dueño y gerente, también para negocios existentes); índices `orders (org_id, branch_id, closed_at)` y `refunds (org_id, branch_id, created_at)`; `public.sales_report(p_org uuid, p_branch uuid, p_from timestamptz, p_to timestamptz, p_kind text) returns jsonb` con `p_kind` en `'summary' | 'daily' | 'methods' | 'products' | 'categories' | 'staff' | 'shifts'` (límite superior exclusivo; rango máximo 400 días; `daily` agrupa por día de la zona de la sucursal y rellena días sin ventas) y `public.sales_orders_page(p_org, p_branch, p_from, p_to, p_after_closed_at timestamptz, p_after_id uuid, p_limit integer) returns jsonb` (lista de cuentas cobradas con folio, fecha, etiqueta, total, IVA, descuento, propina, pagos por forma, reembolsos; paginada por clave para el CSV; `p_limit` ≤ 1000).

- [ ] **Step 1:** Escribir `tests/db/sales_reports.test.ts` con un fixture de ventas (varias cuentas con descuento, promoción, propina, pago dividido, cancelada, línea anulada, reembolso parcial en otro día, fronteras 23:59/00:01 en `America/Cancun`): cada `p_kind` contra importes esperados calculados a mano; conciliación con `get_shift_summary`/`close_shift` del mismo periodo; permisos (cajero, mesero, cocina `forbidden`); otro negocio y sucursal ajena rechazados; rango > 400 días `invalid`; sin ventas → ceros. Expected: falla.
- [ ] **Step 2:** Implementar migración (reutilizar `_shift_totals` y los cálculos de `0029` donde aplique), `supabase db reset`, `npx vitest run tests/db/sales_reports.test.ts` y suite completa. Expected: PASS.
- [ ] **Step 3: Commit** `feat(reportes): funciones de reportes de ventas y permiso reports.view`.

### Task 2: Periodos, servicio y CSV (TypeScript puro)

**Files:** Create `src/lib/reports/{periods.ts,service.ts,csv.ts,format.ts}`, `tests/lib/reports-periods.test.ts`, `tests/lib/reports-csv.test.ts`, `tests/db/reports_service.test.ts`.

**Interfaces — Produces:** `type PeriodKind = "week" | "month" | "custom"`; `resolvePeriod(kind, anchor: string /* YYYY-MM-DD */, tz: string, custom?: { from: string; to: string }): { from: Date; to: Date; label: string; previous: { from: Date; to: Date } }` (semana lunes–domingo, mes calendario, anterior equivalente, en la zona dada, sin depender de la zona del equipo); `getSalesReport(ctx, branchId, kind, range)`, `listOrdersPage(...)`; tipos `SummaryReport`, `DailyPoint`, `MethodRow`, `ProductRow`, `CategoryRow`, `StaffRow`, `ShiftCut`; `deltaPercent(current: number, previous: number): number | null` (null si anterior = 0); `toCsv(columns, rows): string` (BOM UTF-8, `\r\n`, comillas, prefijo `'` para `=`, `+`, `-`, `@`, tab y retorno al inicio) y `centsToMoney(cents: number): string` ("1234.50").

- [ ] **Step 1:** Pruebas puras: `resolvePeriod` en fronteras (domingo/lunes, fin de mes, febrero bisiesto, anclas en medio de la semana), zona fija `America/Cancun` y otra con horario de verano para demostrar independencia del equipo; `deltaPercent`; `toCsv` con comas, comillas, saltos de línea, fórmulas, vacío y acentos. De servicio con base: permisos y errores mapeados. Expected: falla.
- [ ] **Step 2:** Implementar (patrón `src/lib/print/config.ts` y `src/lib/orders/service.ts` para contexto, `OrderResult` y errores). **Step 3:** Suite, tsc, eslint. **Commit** `feat(reportes): periodos, servicio y CSV`.

### Task 3: Pantalla `/reportes`

**Files:** Create `src/app/reportes/{page.tsx,actions.ts,_components/{PeriodBar,SummaryCards,DailyChart,Breakdown,ShiftCuts}.tsx}`; Modify `src/app/dashboard/page.tsx` (mosaico "Reportes"), mensajes es/en; Test `tests/lib/reports-view.test.ts`.

- [ ] **Step 1:** Pruebas: ruta protegida con `decideRoute` (solo dueño/gerente con correo; el cajero/mesero/cocina no); lógica pura de vista (formato de deltas "▲ 12 %" con texto además de color, escala de barras, etiquetas de eje). Expected: falla.
- [ ] **Step 2:** Implementar: barra de periodo (Semana / Mes / Rango; anterior/siguiente; parámetros en la URL `?p=week&d=YYYY-MM-DD`), tarjetas de resumen con comparación, gráfica por día (barras con valor en texto y tabla alternativa accesible), desgloses por forma de pago, producto (top 10, "ver todos"), categoría y empleado, cortes de turno; estados vacío/error; 375 px sin desborde; selector de sucursal si hay varias. Textos es/en.
- [ ] **Step 3:** Suite, tsc, eslint, build. **Commit** `feat(reportes): pantalla de reportes de ventas`.

### Task 4: Exportación CSV y datos de demostración

**Files:** Create `src/app/reportes/export/route.ts`, botones de descarga en la pantalla, `scripts/seed/demo-sales.ts` (solo local), `tests/lib/reports-export.test.ts`, `docs/REPORTES.md`.

- [ ] **Step 1:** Pruebas: la ruta rechaza sin sesión/permiso y rangos > 400 días, valida `kind` (`ordenes`, `dias`, `productos`, `pagos`, `reembolsos`), devuelve `text/csv; charset=utf-8` con `Content-Disposition` y nombre `ventas-<kind>-<desde>-<hasta>.csv`, páginas hasta el límite de filas. Expected: falla.
- [ ] **Step 2:** Implementar descargas (paginando `sales_orders_page`); `demo-sales.ts` (se niega a correr contra una URL que no sea la local, patrón del seed de Mary) que genera ventas de varias semanas con distintos productos, formas de pago, propinas, descuentos y algún reembolso mediante las funciones reales (`pay_order`), idempotente por marca. `docs/REPORTES.md` explica definiciones y cómo contabilidad usa los CSV.
- [ ] **Step 3:** Suite, tsc, eslint, build. **Commit** `feat(reportes): exportar a CSV y datos de demostración`.

### Task 5: Verificación, revisión y documentación

**Files:** Modify `PROJECT_CONTEXT.md`, `docs/HISTORIAL.md`, `docs/PRE_PRODUCCION.md`, `docs/USUARIOS_DE_PRUEBA.md`; Create `docs/RECORRIDO_REPORTES.md`.

- [ ] **Step 1:** Suite completa con Docker, build y lint. Recorrido en navegador con datos de demostración: semana y mes, comparación, gráfica, desgloses, cortes, descarga y apertura del CSV, 375/768/1024 px, claro y oscuro; conciliar a mano un día contra los recibos.
- [ ] **Step 2:** Revisión final independiente (Opus, solo lectura): exactitud de las definiciones, fronteras de zona horaria, permisos y aislamiento, CSV; corregir hallazgos. **Step 3:** Documentar; **Commit** `docs(reportes): recorrido y estado`; pedir a Luis fusionar a `main`.

## Autorrevisión
- Cobertura del spec: periodos y comparación (T2–T3), resumen y desgloses (T1, T3), cortes de caja (T1, T3), CSV (T2, T4), conciliación (T1), permisos y aislamiento (T1), demostración (T4).
- Tipos: `SummaryReport`…`ShiftCut` (T2) consumidos por T3–T4; funciones SQL (T1) consumidas por T2.
