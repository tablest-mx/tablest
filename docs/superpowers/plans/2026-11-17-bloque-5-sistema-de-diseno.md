# Bloque 5: Sistema de diseño (estilo D) — Plan de implementación

> **Para agentes:** usar superpowers:subagent-driven-development (recomendado) o superpowers:executing-plans. Los pasos usan casillas `- [ ]`.

**Meta:** re-vestir toda la app con el estilo D (sobrio tipo Kyte + estructura Loyverse), claro y oscuro, sin cambiar lógica ni base de datos.

**Arquitectura:** tokens CSS en `globals.css` expuestos a Tailwind; componentes base en `src/components/ui/`; pantallas migradas por etapas usando los componentes y solo tokens. Alias `background`/`foreground` se conservan hasta la última tarea.

**Stack:** Next.js 16 (leer `node_modules/next/dist/docs/` antes de tocar `next/font` o layouts), Tailwind 4.3 (`@theme inline`), next-intl, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-17-bloque-5-sistema-de-diseno-design.md`. Tokens y valores: `docs/design/GUIA_DISENO.md`. Referencia visual: `docs/design/mockups/estilo-d/*.html` + `style.css` (copiar proporciones, no HTML).

## Restricciones globales
- Solo presentación: no cambiar migraciones, funciones de BD, acciones de servidor, validaciones ni textos de lógica. Las 3057 pruebas existentes siguen pasando (solo se editan las que dependan de clases CSS).
- Colores solo por tokens (`ink`, `ink-2`, `ink-3`, `surface`, `surface-2`, `line`, `accent`, `on-accent`, `accent-bright`, `warn`, `danger` y sus suaves). Prohibido `red-700`, `amber-300`, etc. al terminar el bloque.
- Botones/controles táctiles >= 44 px (primarios de caja 56 px); 375 px sin desplazamiento horizontal; `role="alert"` en errores; textos solo en `messages/es.json` y `en.json` con las mismas claves; nombre del producto solo vía `src/config/app.ts`.
- Botón "Guardar" solo (sin subtítulo "a cocina"); al guardar, aviso corto "Enviado a cocina" (clave nueva es/en).
- Claro/oscuro con la clase `.dark` existente y `ThemeToggle`; contraste AA en ambos.
- Commits con autor `git -c user.name="Luis Gutiérrez Aguilar" -c user.email="lrgahus@gmail.com"` y trailer `Co-Authored-By: <modelo>`; sin push; no tocar `.claude/`; rama de trabajo `bloque-5-diseno` (desde `main` con la guía y maquetas traídas de `diseno-maquetas`); fusión a main solo con "Fusiona a main" del Sr Wayne.
- Entorno: Docker encendido para pruebas con BD; borrar `node_modules/.vitest-cache` y `.next` si dan EPERM (OneDrive); las capturas del panel fallan, medir con JavaScript/DOM.

## Foco de revisión (entradas/condiciones que ninguna tarea prueba por sí sola)
1. Texto largo (nombre de producto de 60 caracteres, importes de 6 cifras) no rompe mosaicos, ticket ni teclado.
2. Modo oscuro: ninguna pantalla deja texto o borde ilegible (par no definido en tokens).
3. Zoom del navegador al 200 % y 375 px: sin desplazamiento horizontal ni botones cortados.
4. Navegación por teclado: foco visible en todos los controles y los diálogos atrapan/devuelven foco.
5. Pantalla vacía y de error (sin productos, sin mesas, fallo de red) conservan aspecto y mensaje legible.

---

### Tarea 1: Tokens, fuente y contraste

**Archivos:** Modificar `src/app/globals.css`, `src/app/layout.tsx`; Crear `src/lib/design/tokens.ts`, `tests/lib/design/contrast.test.ts`.

**Interfaces:**
- Produce: variables CSS `--ink --ink-2 --ink-3 --surface --surface-2 --line --accent --on-accent --accent-bright --warn --danger --occupied-bg --due-bg --success-bg` (claro y `.dark`) y utilidades Tailwind `bg-surface`, `text-ink`, `border-line`, `bg-accent`, etc. vía `@theme inline`; `export const TOKENS: { light: Record<TokenName,string>; dark: Record<TokenName,string> }` y `export function contrastRatio(fg: string, bg: string): number` en `src/lib/design/tokens.ts` (fuente única de valores, `globals.css` debe coincidir).

- [ ] **Paso 1: prueba que falla** `contrast.test.ts`: `contrastRatio("#15181E","#FFFFFF") >= 7`; para cada par (ink/surface, ink/surface-2, ink-2/surface, on-accent/accent, danger/surface, ink/occupied-bg, ink/due-bg) en claro y oscuro `>= 4.5`; ink-3/surface `>= 4.5`; y una prueba que lee `globals.css` y comprueba que cada valor de `TOKENS` aparece literalmente en él.
- [ ] **Paso 2:** ejecutar `npx vitest run tests/lib/design` → FALLA (módulo no existe).
- [ ] **Paso 3:** implementar `tokens.ts` con los valores de GUIA_DISENO.md (claro/oscuro; fijar los de apoyo del agente de maquetas: danger #B42318/#F97066, y los suaves de ocupada/por cobrar/éxito tomados de `estilo-d/style.css`) y `contrastRatio` (fórmula WCAG de luminancia relativa).
- [ ] **Paso 4:** reescribir `globals.css`: `:root` y `.dark` con los tokens, `@theme inline` con `--color-*`, alias `--background: var(--surface)` y `--foreground: var(--ink)`; `body` con `font-family: var(--font-sans)`, `font-variant-numeric` normal y clase utilitaria `.tnum` (tabular-nums). `layout.tsx`: reemplazar Geist por `Inter` de `next/font/google` (variable `--font-sans`, subsets latin), conservar el script de tema.
- [ ] **Paso 5:** `npx vitest run tests/lib/design` → PASA; `npm run build` y `npm run lint` limpios; ejecutar la suite completa y confirmar que sigue igual.
- [ ] **Paso 6: commit** `feat(diseno): tokens del estilo D, Inter y prueba de contraste`.

### Tarea 2: Componentes base (formularios y avisos) y página de muestra

**Archivos:** Crear `src/components/ui/{Button,Card,Field,Notice,Badge,Segmented,Modal,icons}.tsx`, `src/components/ui/cn.ts`, `src/app/dev/ui/page.tsx` (solo si `process.env.NODE_ENV !== "production"`, si no `notFound()`), `tests/components/ui.test.tsx`.

**Interfaces (Produce):**
- `Button({ variant: "primary"|"secondary"|"danger"|"ghost"; size?: "md"|"lg"; ...ButtonHTMLAttributes })`: md `min-h-11`, lg `min-h-14`, radio 8 px, primario `bg-accent text-on-accent`, deshabilitado con `disabled:opacity-50`, foco visible con `focus-visible:outline`.
- `Card({ as?, className, children })`: `bg-surface-2 rounded-xl p-4`, sin sombra.
- `Field({ label, error?, hint?, children })`: etiqueta ligada al control; `error` en `<p role="alert" class="text-danger">`.
- `Notice({ tone: "info"|"warn"|"success"|"danger"; children })`: `role="status"` (o `alert` si danger).
- `Badge({ tone, children })`, `Segmented({ options, value, onChange, label })` (grupo `role="radiogroup"`, cada opción `min-h-11`).
- `Modal({ open, onClose, title, children })` que reutiliza `src/components/useDialogFocus.ts` (hoja inferior en < 640 px, centrada en mayor) y mantiene el comportamiento de foco actual.
- `icons.tsx`: componentes SVG de trazo fino `PlusIcon, MinusIcon, TrashIcon, CheckIcon, XIcon, MenuIcon, TableIcon, ReceiptIcon, ClockIcon, UsersIcon, SettingsIcon, SunIcon, MoonIcon` (props `className`, `aria-hidden`).

- [ ] **Paso 1: pruebas** (`renderToString`, sin jsdom): Button md/lg incluyen `min-h-11`/`min-h-14`; Field con error renderiza `role="alert"` y `aria-describedby` coherente; Notice danger usa `role="alert"`; Segmented marca `aria-checked` en la opción activa; ningún componente contiene colores de Tailwind sueltos (regex sobre el código fuente de `src/components/ui`).
- [ ] **Paso 2:** correr → FALLA. **Paso 3:** implementar. **Paso 4:** crear `/dev/ui` mostrando todos los componentes en claro/oscuro con texto largo y estados vacío/error (cubre foco de revisión 1, 2, 5).
- [ ] **Paso 5:** pruebas pasan; en el navegador medir en `/dev/ui` a 375 y 1024 px: `scrollWidth <= innerWidth`, controles >= 44 px, consola sin errores; probar tecla Tab (foco visible).
- [ ] **Paso 6: commit** `feat(diseno): componentes base y página de muestra`.

### Tarea 3: Componentes de caja (teclado, mosaicos, estructura)

**Archivos:** Crear `src/components/ui/{Keypad,ProductTile,TableTile,PageShell,Tabs}.tsx`, `src/lib/design/keypad.ts`, `tests/lib/design/keypad.test.ts`; ampliar `/dev/ui`.

**Interfaces (Produce):**
- `keypad.ts`: `export function pressKey(value: string, key: string, maxLen: number): string` (dígitos, borrar `"back"`, limpiar `"clear"`, coma/punto decimal único, máximo de dígitos) y `export function quickAmounts(due: number): number[]` (monto exacto + siguientes billetes redondos: 50, 100, 200, 500 mayores o iguales al total, sin repetir, máximo 4).
- `Keypad({ value, onChange, maxLen, quick?: number[]; onQuick?: (n:number)=>void; labels })`: teclas de 56 px, `aria-label` por tecla.
- `ProductTile({ name, price, initial?, photoUrl?, quantity?, selected?, onClick })`: mosaico gris con inicial (o foto si hay), nombre con `line-clamp-2`, precio en `tnum`, insignia de cantidad, borde de acento si `selected`.
- `TableTile({ name, state: "free"|"occupied"|"due"; total?, onClick })`.
- `PageShell({ title, nav, actions, children })`: barra superior con título y acciones (tema, idioma), navegación lateral >= 1024 px y barra inferior/menú < 1024 px; contenido con `max-w` y gutter 16 px.
- `Tabs`: chips de categoría con desplazamiento horizontal interno (el contenedor desplaza, la página no).

- [ ] **Paso 1: pruebas de `keypad.ts`:** `pressKey("12","3",6)==="123"`, `pressKey("1234","5",4)==="1234"`, `pressKey("1.5",".",6)==="1.5"`, `pressKey("","back",6)===""`, `quickAmounts(87)` incluye 87 y 100 y no repite; `quickAmounts(500)` empieza con 500.
- [ ] **Paso 2:** correr → FALLA. **Paso 3:** implementar. **Paso 4:** componentes y muestra en `/dev/ui` (nombre de 60 caracteres, importe 999,999.99).
- [ ] **Paso 5:** pruebas y mediciones DOM como en Tarea 2 (375/1024). **Paso 6: commit** `feat(diseno): teclado, mosaicos y estructura de pantalla`.

### Tarea 4: Caja — mesas y apertura de turno

**Archivos:** Modificar `src/app/caja/page.tsx`, `caja/_components/{CajaBoard,OpenShiftForm}.tsx`, `caja/link/{page,LinkForm}.tsx`; textos en `messages/{es,en}.json` si se agregan.

**Interfaces:** Consume `PageShell`, `TableTile`, `Segmented`, `Button`, `Card`, `Notice`. Produce: patrón de pantalla de caja (referencia `estilo-d/mesas.html`).

- [ ] **Paso 1:** leer `estilo-d/mesas.html` y los componentes actuales; **Paso 2:** re-vestir conservando props, acciones y lógica (mosaicos por estado, "por cobrar" resaltado, segmentado de zonas/tipo si ya existe); **Paso 3:** `npm test` (suite completa) sin regresiones, build y lint; **Paso 4:** mediciones DOM 375/1024 en `/caja` con el servidor de desarrollo y la BD de prueba (seed); **Paso 5: commit** `feat(diseno): caja — mesas y apertura de turno`.

### Tarea 5: Caja — cuenta (venta) con Ticket y Guardar/Cobrar

**Archivos:** Modificar `src/app/caja/cuenta/[id]/page.tsx` y `_components/{AccountScreen,ProductPicker,OrderLines,Configurator,CustomerField,DiscountDialog,AdjustmentsPanel,CancelOrderPanel,NoticeView}.tsx`.

**Interfaces:** Consume `ProductTile`, `Tabs`, `Segmented`, `Modal`, `Button` (lg para Guardar/Cobrar). Texto de Guardar: clave existente sin subtítulo; aviso "Enviado a cocina" con clave nueva `caja.account.sentToKitchen` (es/en) mostrado con `Notice` tras guardar con éxito (no cambiar la acción de servidor).

- [ ] **Paso 1:** leer `estilo-d/venta-tablet.html` y `venta-telefono.html`; **Paso 2:** layout de dos columnas >= 768 px (rejilla de productos + panel Ticket fijo a la derecha, GUARDAR y COBRAR al pie del ticket, total grande en `tnum`) y en < 768 px lista con barra inferior fija con total y botones; **Paso 3:** re-vestir diálogos con `Modal` sin cambiar su lógica ni foco; **Paso 4:** suite completa, build, lint; mediciones DOM 375/768/1024 con un pedido de varias líneas y un producto de nombre largo; **Paso 5: commit** `feat(diseno): caja — cuenta, ticket, guardar y cobrar`.

### Tarea 6: Caja — cobro con teclado

**Archivos:** Modificar `src/app/caja/cuenta/[id]/cobrar/page.tsx`, `_components/{CheckoutScreen,PaymentRow}.tsx`.

**Interfaces:** Consume `Keypad`, `pressKey`, `quickAmounts`. No cambia el cálculo de pagos ni propinas (solo presentación y entrada del importe recibido). Referencia `estilo-d/cobro.html`.

- [ ] **Paso 1:** reemplazar la entrada de importe por `Keypad` + montos rápidos, conservando el valor que ya se envía a las acciones (mismo formato de decimales); **Paso 2:** pruebas existentes de cobro sin cambios; agregar prueba de que el valor numérico producido por el teclado coincide con el que espera la acción (usando `pressKey`); **Paso 3:** suite completa, build, lint, mediciones 375/1024 con importe de 6 cifras; **Paso 4: commit** `feat(diseno): caja — cobro con teclado numérico`.

### Tarea 7: PIN, login y registro

**Archivos:** Modificar `src/app/caja/unlock/{page,PinPad}.tsx`, `src/app/login/{page,LoginForm}.tsx`, `src/app/register/{page,RegisterForm}.tsx`, `src/components/{ManagerAuthDialog,IdleLock,DeviceIdleLock}.tsx`, `ThemeToggle.tsx`, `LocaleToggle.tsx`.

**Interfaces:** Consume `Keypad`, `Field`, `Notice`, `Modal`, `Button`. Referencia `estilo-d/login.html`. Los errores conservan `role="alert"`; no cambiar el manejo de intentos ni bloqueos.

- [ ] **Paso 1:** re-vestir (tarjeta centrada, teclado grande, puntos del PIN, error visible); `ThemeToggle` con `SunIcon/MoonIcon` y 44 px; **Paso 2:** pruebas existentes de bloqueo/PIN siguen pasando; **Paso 3:** suite completa, build, lint, mediciones 375/1024; **Paso 4: commit** `feat(diseno): PIN, login, registro y diálogos de autorización`.

### Tarea 8: Caja — turno, ventas y comprobante

**Archivos:** Modificar `src/app/caja/turno/**`, `src/app/caja/ventas/**`, `src/app/caja/venta/[id]/**`.

**Interfaces:** Consume `Card`, `Badge`, `Field`, `Button`, `Modal`, `Notice`. Tablas largas se desplazan dentro de su contenedor (no la página).

- [ ] **Paso 1:** re-vestir; **Paso 2:** suite completa, build, lint; **Paso 3:** mediciones 375/1024 con lista de 30+ ventas; **Paso 4: commit** `feat(diseno): caja — turno, ventas y comprobante`.

### Tarea 9: Estructura de administración, panel, ajustes y personal

**Archivos:** Modificar `src/app/dashboard/page.tsx`, `src/app/page.tsx`, `src/app/settings/**`, `src/app/staff/**`, `src/app/catalog/{layout.tsx,_components/{CatalogNav,OrgHeader}.tsx}`, `src/app/equipo/{layout.tsx,_components/TeamNav.tsx}`.

**Interfaces:** Consume `PageShell` (menú lateral/inferior con `MenuIcon`, `TableIcon`, `ReceiptIcon`, `ClockIcon`, `UsersIcon`, `SettingsIcon`), `Card`, `Field`, `Button`.

- [ ] **Paso 1:** unificar la navegación de catálogo, equipo y ajustes en `PageShell`; **Paso 2:** re-vestir panel, ajustes (PIN de autorización, permisos, propinas) y personal; **Paso 3:** suite completa, build, lint, mediciones 375/1024; **Paso 4: commit** `feat(diseno): estructura de administración, panel y ajustes`.

### Tarea 10: Catálogo

**Archivos:** Modificar `src/app/catalog/**` restantes (categorías, opciones, productos, promociones, mesas, impuestos, `PriceGrid`, `ProductPhoto`, formularios y listas).

**Interfaces:** Consume `Card`, `Field`, `Button`, `Segmented`, `Badge`, `Modal`, `ProductTile` (para `ProductPhoto`/listas con mosaico gris con inicial). Tablas anchas (`PriceGrid`) se desplazan en su contenedor.

- [ ] **Paso 1:** re-vestir por subpantalla; **Paso 2:** suite completa, build, lint; **Paso 3:** mediciones 375/1024 en `PriceGrid` y formulario de producto; **Paso 4: commit** `feat(diseno): catálogo`.

### Tarea 11: Equipo y checador

**Archivos:** Modificar `src/app/checador/**`, `src/app/equipo/**` (presentes, empleados, checadas, horarios, resumen, diálogos).

**Interfaces:** Consume `Keypad` (checador), `Card`, `Badge` (retardo en `warn`, falta/sin salida en `danger`), `Modal`, `Field`, `Segmented`. El `WeekGrid` y el resumen se desplazan en su contenedor.

- [ ] **Paso 1:** re-vestir; checador a pantalla completa con teclado grande y confirmación grande; **Paso 2:** suite completa, build, lint; **Paso 3:** mediciones 375/1024 en horarios y resumen; **Paso 4: commit** `feat(diseno): equipo y checador`.

### Tarea 12: Cierre — colores sueltos, recorrido y documentación

**Archivos:** Crear `tests/lib/design/no-loose-colors.test.ts`; Modificar `src/app/globals.css` (retirar alias `background`/`foreground` si ya nada los usa; si algo los usa, migrarlo), `PROJECT_CONTEXT.md`, `docs/HISTORIAL.md`, `docs/PRE_PRODUCCION.md`; Crear `docs/RECORRIDO_BLOQUE_5.md`; eliminar `/dev/ui` o dejarlo protegido (decisión: dejarlo solo en desarrollo).

- [ ] **Paso 1: prueba** que recorre `src/**/*.tsx` y falla si encuentra clases `(bg|text|border|ring|outline|fill|stroke)-(red|amber|green|blue|zinc|gray|slate|neutral|emerald|yellow|orange|black|white)(-\d+)?` fuera de `src/components/ui/` autorizados (lista explícita de excepciones: `bg-black/50` del fondo de modales). **Paso 2:** correr → FALLA con lista de archivos; **Paso 3:** migrar cada hallazgo a tokens; **Paso 4:** prueba pasa.
- [ ] **Paso 5:** recorrido en navegador por todas las pantallas en claro y oscuro a 375, 768 y 1024 px (mediciones DOM: sin desplazamiento horizontal, controles >= 44 px, sin errores de consola; foco visible con Tab; zoom 200 %); registrar resultados en `docs/RECORRIDO_BLOQUE_5.md` con la lista de pantallas.
- [ ] **Paso 6:** actualizar documentación (estado del bloque, pendientes: fotos reales, aviso "Enviado a cocina" a validar con Mary, sustitución futura de Inter si el cliente lo pide); suite completa en BD limpia (`supabase db reset` primero), build y lint.
- [ ] **Paso 7: commit** `docs(diseno): recorrido, pendientes y cierre del bloque 5`. Después: revisión final independiente de toda la rama y pedir permiso al Sr Wayne para fusionar.

---

## Autorrevisión
- **Cobertura del spec:** tokens/fuente/contraste (T1), componentes base (T2–T3), caja en el orden del spec (T4–T8 incluye PIN y turno), administración (T9–T10), equipo/checador (T11), colores sueltos y recorrido (T12). Guardar solo + aviso: T5. Íconos SVG propios: T2. Alias de migración retirados: T12.
- **Tipos:** `pressKey`, `quickAmounts`, `contrastRatio`, `TOKENS` definidos en T1/T3 y usados con esas firmas en T6/T12.
- **Proporción:** plan más corto que el código que describe; los detalles visuales los fija la maqueta de referencia.
- **Modelo sugerido por tarea:** T1 Sonnet; T2–T3 Sonnet; T4–T11 Sonnet (pantallas); revisores independientes al cierre de T3, T8, T11 y final con Opus.
