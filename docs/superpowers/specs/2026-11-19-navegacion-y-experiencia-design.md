# Navegación y experiencia — diseño

Fecha: 2026-11-19 · Rama `navegacion` (cortada de `main`) · Estado: pendiente de aprobación de Luis.

## Intención
Luis probó la app y la sintió "muy plana, poco interactiva, sin menú desplegable, sin animaciones, y uno se pierde en la
información". Tomó como referencia Loyverse (barra lateral con secciones que se abren, barra superior con título y filtros
desplegables, tarjetas que cambian la gráfica, movimientos suaves). Hoy cada pantalla es suelta, con su "Volver", y el tablero de
mosaicos es el único mapa.

## Metas
- **Menú lateral por rol**, agrupado y con secciones que se abren y cierran, en TODAS las pantallas de administración
  (dueño/gerente): Ventas (Caja, Ventas del turno, Turno), Reportes, Catálogo (productos, categorías, opciones, impuestos,
  promociones, mesas), Equipo (presentes, checadas, horarios, resumen, empleados), Cocina, Ajustes (impresión, negocio,
  dispositivos, propinas, permisos, PIN de autorización).
  - Escritorio y tablet horizontal: panel fijo (expandido en ≥ 1280 px; franja de iconos en 768–1279 px con panel completo al
    abrirlo).
  - Teléfono: oculto; botón de hamburguesa abre un panel que se desliza desde la izquierda con fondo atenuado.
  - La sección y la página actuales quedan marcadas; el estado abierto/cerrado de cada grupo se recuerda en el navegador.
- **Barra superior** fija: botón de menú, título de la pantalla (con miga de pan "Sección › Pantalla"), logo y nombre del
  restaurante, idioma, tema y menú de usuario (quién es, cambiar usuario / cerrar sesión).
- **Caja, cocina, checador y pantallas de PIN conservan su diseño táctil sin barra lateral** (decisión de Luis, de acuerdo con mi
  recomendación): en caja solo un botón de menú discreto que abre el mismo panel con lo permitido al rol; la cocina y el PIN
  no lo llevan (el cocinero solo tiene `/cocina`).
- **Animaciones sobrias:** panel y menús se deslizan; transición suave entre pantallas; números de las tarjetas que cuentan
  hacia arriba; esqueletos de carga (`loading.tsx`) en vez de pantalla en blanco; listas que entran escalonadas; confirmaciones
  y errores con entrada suave. Todo se desactiva con "reducir movimiento" del sistema.
- **Reportes más interactivos:** las tarjetas del resumen seleccionan la serie de la gráfica (ventas, cuentas, ticket promedio,
  IVA, propinas, descuentos, reembolsos), la gráfica muestra el valor al tocar/pasar, filtros como menús desplegables
  (periodo, sucursal), y la comparación sigue en texto.
- **Jerarquía visual:** encabezados de sección con aire, tarjetas con título y acción, estados vacíos con ayuda y siguiente paso,
  el tablero de inicio pasa a ser un resumen útil (accesos rápidos y cifras del día) en lugar del único mapa.

## No metas / antimetas
- Sin dependencias nuevas de animación o de UI (CSS y React); sin librerías de gráficas.
- Antimeta: perder rapidez en caja (nada de ventanas o menús que estorben el cobro) o romper el uso táctil.
- Antimeta: mostrar enlaces a lo que el rol no puede ver (el menú se construye con los permisos reales; las páginas siguen
  exigiendo permiso).
- Fuera de alcance: colores propios por restaurante, temas nuevos, rediseño de la caja, modo sin conexión.

## Restricciones
- Next.js 16 App Router: layouts anidados por sección (`catalog`, `equipo`, `reportes`, `settings`, `dispositivos`, `staff`,
  `dashboard`) usan un layout de administración compartido; el estado de abierto/cerrado vive en el cliente.
- Estilo D (tokens y clases compartidas), 44 px, es/en, claro/oscuro, `tnum`; accesibilidad: navegación con teclado, `nav` con
  `aria-label`, `aria-current`, foco atrapado en el panel móvil (reutiliza `useDialogFocus`), Escape cierra, anuncios claros.
- Animaciones solo con `transform`/`opacity`, ≤ 250 ms, bajo `@media (prefers-reduced-motion: no-preference)`.
- Rendimiento: el menú se calcula una vez por petición con los permisos ya leídos (reutilizar `nav-links.ts`), sin consultas
  extra por pantalla.

## Enfoques considerados
1. **Layout de administración con barra lateral + barra superior, y botón de menú en caja — elegido.** Una sola estructura para
   todas las pantallas de gestión; caja intacta salvo el botón.
2. Barra superior con menús desplegables (sin lateral) — descartado: no escala a las ~30 pantallas y es peor en tablet.
3. Cambiar todo a una app de una sola página — descartado: reescritura enorme y riesgo en caja.

## Pruebas exigidas
- Función pura `buildNav(role, permissions)` con todos los roles (dueño, gerente, cajero, mesero, cocina, gerente sin permisos
  parciales) y comprobación de que no aparece nada sin permiso.
- Grupo activo por ruta (`activeGroup(pathname)`), recuerdo del estado abierto/cerrado, miga de pan.
- Accesibilidad con pruebas de render (roles, `aria-current`, foco) y de que `prefers-reduced-motion` anula animaciones.
- Tarjetas de reportes: selección de serie y escala de la gráfica con datos en cero y negativos.
- Recorrido en navegador 375/768/1024/1440 px, claro y oscuro, por rol.

## Para el constructor
Decidir la estructura de archivos (`src/components/shell/*`), cómo pasan los permisos al layout (servidor → cliente), y las
curvas de animación. Pantallas y layout con Sonnet; la revisión de permisos del menú con Opus de solo lectura.
