# Navegación y experiencia Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar a la app un menú lateral por rol, barra superior, transiciones y animaciones sobrias, y reportes interactivos, para que sea clara, fluida y no se pierda uno en la información.

**Architecture:** Layout de administración compartido (`AdminShell`) con barra lateral y barra superior alimentados por una función pura `buildNav(role, permissions)`; caja conserva su diseño con un botón de menú que abre el mismo panel; animaciones CSS bajo `prefers-reduced-motion`.

**Tech Stack:** Next.js 16 App Router, React, Tailwind 4, next-intl es/en, Vitest. Sin dependencias nuevas.

**Spec:** `docs/superpowers/specs/2026-11-19-navegacion-y-experiencia-design.md`

## Global Constraints
- Estilo D (`src/components/ui/classes.ts`, tokens), 44 px, esquinas lg/xl/full, sin sombras, sin `opacity-70/80` en texto, sin colores sueltos (guardias en `tests/lib/design/*`); es/en con prueba de sincronía; claro y oscuro.
- Animaciones: solo `transform`/`opacity`, ≤ 250 ms, dentro de `@media (prefers-reduced-motion: no-preference)`; nada que flashee.
- El menú se construye con los permisos reales ya leídos (`src/lib/auth/nav-links.ts` y permisos de sesión); las páginas siguen exigiendo permiso. Nunca se muestra un enlace que el rol no puede abrir.
- Caja (`/caja/**`), cocina, checador, PIN y login conservan su diseño sin barra lateral; en caja solo un botón de menú discreto.
- Sin librerías nuevas; accesibilidad: `nav` con `aria-label`, `aria-current="page"`, foco atrapado en el panel móvil (`useDialogFocus`/`src/lib/design/focus-trap.ts`), Escape cierra.
- Un fallo al leer permisos del menú deja el menú mínimo (inicio y cerrar sesión), nunca rompe la página.

## Review Focus
- Un cajero/mesero/cocinero con la dirección de una pantalla de administración: el menú no se la ofrece y la página sigue negando.
- Dueño con varios negocios, gerente sin ciertos permisos: el menú muestra exactamente lo permitido.
- Panel móvil abierto con teclado y lector de pantalla: foco atrapado, Escape, restauración del foco.
- Usuario con "reducir movimiento": sin animaciones ni contadores animados.
- Rutas profundas (`/catalog/products/[id]`): el grupo y la miga de pan correctos.

---

### Task 1: Modelo del menú y estructura (puro)

**Files:** Create `src/lib/nav/{menu.ts,active.ts,breadcrumbs.ts}`, `tests/lib/nav-menu.test.ts`, `tests/lib/nav-active.test.ts`; Modify `src/i18n/messages/{es,en}.json` (claves `nav.*`).

**Interfaces — Produces:** `type NavItem = { id: string; href: string; labelKey: string; icon: IconName }`; `type NavGroup = { id: string; labelKey: string; icon: IconName; items: NavItem[] }`; `buildNav(input: { role: MemberRole; permissions: string[]; hasEmailSession: boolean; kitchenMode: "printer" | "screen" }): NavGroup[]` (solo lo permitido; grupos vacíos no aparecen); `activeGroupId(pathname: string): string | null`; `isItemActive(pathname, item): boolean`; `breadcrumbsFor(pathname): { labelKey: string; href?: string }[]`.

- [ ] **Step 1:** Pruebas: matriz rol × permisos (dueño, gerente, gerente sin `reports.view`/`catalog`, cajero, mesero, cocina), que el cajero/mesero/cocina no reciben grupos de administración, rutas profundas, ruta desconocida, miga de pan. Expected: falla.
- [ ] **Step 2:** Implementar reutilizando las constantes de permiso de `nav-links.ts` y las rutas reales del proyecto (`/caja`, `/caja/ventas`, `/caja/turno`, `/reportes`, `/catalog/*`, `/equipo/*`, `/cocina`, `/settings/{impresion,negocio,tips,permissions,authorization-pin,cocina}`, `/dispositivos`, `/staff`). **Step 3:** suite, tsc, eslint. **Commit** `feat(navegacion): modelo del menú por rol, grupo activo y miga de pan`.

### Task 2: Componentes del shell (barra lateral y superior)

**Files:** Create `src/components/shell/{AdminShell.tsx,Sidebar.tsx,SidebarGroup.tsx,TopBar.tsx,UserMenu.tsx,MobileDrawer.tsx,useNavState.ts}`, `src/lib/nav/state.ts`, `tests/components/shell.test.ts`, `tests/lib/nav-state.test.ts`; Modify `src/components/ui/icons.tsx` (íconos nuevos que falten, SVG propios).

**Interfaces — Consume:** `buildNav`, `activeGroupId`, `breadcrumbsFor`. **Produces:** `AdminShell({ nav: NavGroup[]; business: { name: string; logoUrl: string | null }; user: { name: string; roleLabel: string }; children })`; estado puro `toggleGroup(state, id)`, `parseNavState(raw: string | null)` (localStorage tolerante a errores).

- [ ] **Step 1:** Pruebas con `renderToString`: `nav` con `aria-label`, `aria-current="page"` solo en la ruta activa, grupos como botones con `aria-expanded`, panel móvil con `role="dialog"` cuando abierto, botones de 44 px, sin colores sueltos; pruebas puras del estado (abrir/cerrar, valores corruptos). Expected: falla.
- [ ] **Step 2:** Implementar: panel fijo expandido ≥ 1280 px, franja de iconos 768–1279 px (con tooltips y panel completo al abrir), teléfono con panel deslizante y fondo atenuado, foco atrapado y Escape; barra superior con botón de menú, miga de pan, `BusinessMark`, `LocaleToggle`, `ThemeToggle` y menú de usuario (cerrar sesión con la acción existente). **Step 3:** suite, tsc, eslint, build. **Commit** `feat(navegacion): barra lateral, barra superior y panel móvil`.

### Task 3: Layout de administración e integración

**Files:** Create `src/app/(admin)/layout.tsx` o ajustar los layouts de `src/app/{dashboard,catalog,equipo,reportes,settings,dispositivos,staff}` para usar `AdminShell` (elige lo más simple y seguro con rutas existentes, sin cambiar URLs), `src/components/shell/CajaMenuButton.tsx`; Modify `src/app/caja/**` (botón de menú discreto en la barra de caja), `src/app/dashboard/page.tsx`, retirar los botones "Volver al inicio" redundantes; Test `tests/lib/nav-integration.test.ts`.

- [ ] **Step 1:** Pruebas de código y de lógica: el layout obtiene permisos de sesión una vez, pasa el menú, cae al menú mínimo si falla la lectura; cajero/mesero no obtienen grupos de administración; `/caja` conserva su diseño con el botón. Expected: falla.
- [ ] **Step 2:** Implementar (servidor lee sesión y permisos con las funciones existentes, p. ej. las de `src/app/dashboard/page.tsx`; pasa `NavGroup[]` ya filtrado). El tablero de inicio pasa a ser resumen útil: accesos rápidos del rol y cifras del día (ventas de hoy y cuentas abiertas con una consulta ligera a `sales_report` si tiene `reports.view`). **Step 3:** suite, tsc, eslint, build. **Commit** `feat(navegacion): shell de administración en todas las secciones y menú en caja`.

### Task 4: Movimiento, esqueletos y transiciones

**Files:** Create `src/components/motion/{CountUp.tsx,Reveal.tsx,Skeleton.tsx}`, `src/lib/motion/{count-up.ts,reduced.ts}`, `loading.tsx` en las secciones principales, reglas en `src/app/globals.css`, `tests/lib/motion.test.ts`.

- [ ] **Step 1:** Pruebas puras: `countUpValue(from, to, t)` (curva, enteros en centavos sin desbordes), `prefersReducedMotion` inyectable, que las clases de animación solo existan bajo `prefers-reduced-motion: no-preference` (prueba de CSS), esqueleto con `aria-busy`. Expected: falla.
- [ ] **Step 2:** Implementar: transición suave de pantalla (`opacity`/`translate` ≤ 200 ms), panel y menús deslizantes (≤ 250 ms), números que cuentan hacia arriba (solo en reportes y tablero, con valor final accesible en texto), listas escalonadas, esqueletos de carga. **Step 3:** suite, tsc, eslint, build. **Commit** `feat(navegacion): animaciones sobrias, esqueletos de carga y transiciones`.

### Task 5: Reportes interactivos

**Files:** Modify `src/app/reportes/_components/{SummaryCards,DailyChart,PeriodBar}.tsx`, `src/lib/reports/view.ts`; Create `src/lib/reports/series.ts`, `tests/lib/reports-series.test.ts`.

**Interfaces — Produces:** `type SeriesKey = "net" | "orders" | "average" | "tax" | "tips" | "discounts" | "refunds"`; `seriesFor(daily: DailyPoint[], key: SeriesKey): { date: string; value: number }[]` (el ticket promedio se calcula por día con cuentas > 0 o 0).

- [ ] **Step 1:** Pruebas de `seriesFor` y de escala con ceros y negativos para cada serie; estado de selección en la URL (`?s=net`). Expected: falla.
- [ ] **Step 2:** Implementar: tarjetas seleccionables (botones con `aria-pressed`) que cambian la serie de la gráfica; valor al tocar/pasar (tooltip accesible y también en la tabla); filtros de periodo y sucursal como menús desplegables nativos accesibles; sin romper la comparación en texto ni los CSV. **Step 3:** suite, tsc, eslint, build. **Commit** `feat(navegacion): reportes con tarjetas seleccionables y gráfica interactiva`.

### Task 6: Verificación, revisión y documentación

**Files:** Modify `PROJECT_CONTEXT.md`, `docs/HISTORIAL.md`, `docs/GUIA_DISENO.md`, `docs/USUARIOS_DE_PRUEBA.md`; Create `docs/RECORRIDO_NAVEGACION.md`.

- [ ] **Step 1:** Suite completa con Docker, build y lint. Recorrido en navegador por rol (dueño, gerente, cajero, mesero, cocina) a 375/768/1024/1440 px, claro y oscuro: menú, miga de pan, panel móvil con teclado, animaciones con y sin "reducir movimiento", reportes interactivos, caja intacta con su botón.
- [ ] **Step 2:** Revisión independiente (Opus, solo lectura): permisos del menú (nada de más), foco/teclado, rendimiento (consultas por pantalla), animaciones y accesibilidad; corregir hallazgos. **Step 3:** documentar; **Commit** `docs(navegacion): recorrido y estado`; pedir a Luis fusionar a `main`.

## Autorrevisión
- Cobertura del spec: menú por rol y panel móvil (T1–T3), barra superior (T2), caja con botón (T3), animaciones y reducción de movimiento (T4), reportes interactivos (T5), jerarquía/tablero útil (T3), pruebas y verificación (T1–T6).
- Tipos: `NavGroup`/`NavItem`/`buildNav` (T1) usados por T2–T3; `SeriesKey`/`seriesFor` (T5).
