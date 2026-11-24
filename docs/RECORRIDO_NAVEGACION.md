# Recorrido del bloque Navegación

Rama `navegacion`, base local (Supabase) con los datos de `seed:marykekas` y las ventas de demostración ya
cargadas. Servidor `next dev` en `localhost:3000` (ya estaba en marcha; ver "Sin verificar").

## Cómo se recorrió

- Navegador integrado del escritorio. Su panel mide unos 350 px de ancho, así que los tamaños 375, 768, 1024 y
  1440 px se probaron de dos maneras: emulando el tamaño de la ventana y, para recorrer muchas pantallas, cargando
  cada ruta en un `iframe` del ancho pedido (las consultas de medios responden al ancho del `iframe`). En cada carga
  se midió desborde horizontal (`scrollWidth`), elementos fuera del ancho, objetivos táctiles menores de 36 px,
  barra lateral / botón de menú, miga de pan y enlaces de administración presentes.
- Contraste (WCAG AA, 4.5:1 y 3:1 para texto grande) calculado en el navegador sobre todo el texto visible de
  Inicio, Menú y Reportes, en claro y oscuro: sin incumplimientos.
- Roles: dueño y gerente con correo; cajero, mesero y cocinero con PIN en una computadora vinculada para la
  prueba ("Caja recorrido", desvinculada al terminar; quedaron los equipos "Caja 1" y "Caja 2" que ya existían).

## Resultado por rol y tamaño

Leyenda: OK = sin desborde, sin errores de consola, comportamiento esperado.

| Rol | 375 px | 768 px | 1024 px | 1440 px |
|---|---|---|---|---|
| Dueño (22 pantallas de administración, Inicio, Menú, Reportes) | OK: panel móvil, sin barra lateral | OK: franja de iconos (64 px) | OK: franja de iconos | OK: barra de 256 px |
| Gerente (Inicio, Menú, Reportes, Productos, Propinas) | OK | OK | OK | OK; sin Propinas ni Permisos en el menú, y por URL esas pantallas niegan |
| Cajero (Inicio, Menú, Caja, Ventas, Turno) | OK (tras el arreglo del botón en Menú) | OK | OK | OK; caja con su botón de menú de 44 px, sin barra lateral |
| Mesero (Inicio, Menú, Caja) | OK | OK | OK | OK |
| Cocinero (`/cocina`) | OK | OK | OK | OK; sin barra lateral ni menú, cualquier otra URL regresa a `/cocina` |
| PIN (`/caja/unlock`) y checador (`/checador`) | OK | OK | OK | OK; sin barra lateral |

## Lo verificado

- Menú lateral (dueño): los cinco grupos abren y cierran; el grupo de la pantalla actual se abre solo y se marca
  con el color de acento; la página activa lleva `aria-current="page"`; la elección se guarda en
  `localStorage` (`tablest.nav`) y se recuerda al recargar y al cambiar de sección.
- Franja de iconos (768-1279 px): cada ícono tiene `title` y nombre accesible; pulsar un grupo abre el panel
  completo (ver el hallazgo 1).
- Panel móvil: abre con el botón de la barra superior, el foco entra al panel, Escape lo cierra y el foco vuelve
  al botón, la página no se desplaza mientras está abierto, `aria-expanded` del botón correcto, ancho 288 px.
- Barra superior: miga de pan correcta en las 22 pantallas (Sección › Pantalla › Detalle; en teléfono solo la
  última), menú de usuario con Escape, clic fuera y Cerrar sesión.
- Inicio (dueño): "Ventas de hoy $138.00", "Cuentas cobradas 2" y "Cuentas abiertas 3" coinciden con la base
  (dos cuentas cerradas hoy en hora de Cancún: $75.00 + $63.00; tres abiertas). Cajero y mesero ven solo los
  accesos rápidos, sin cifras.
- `/menu`: fotos 4:3 completas (800x600, `aspect-ratio 4/3`), chips de categoría (`aria-pressed`) filtran, el
  diálogo del producto abre con foco dentro, Escape cierra y devuelve el foco al producto.
- Reportes: las siete tarjetas cambian la gráfica y el título ("Cuentas por día", "Propinas por día"...) y
  ponen `?s=`; los filtros (Semana, Mes, Rango, Anterior) conservan `s`; valores inválidos de `s`, `p`, `from`,
  `to` y `d` no rompen la página.
- Administración negada por URL a cajero, mesero y cocinero: catálogo, equipo, ajustes, dispositivos,
  empleados y propinas muestran el aviso de falta de permiso (cajero y mesero) o redirigen a `/cocina`
  (cocinero); `/reportes` redirige a `/caja`. Sus menús (panel) solo traen Inicio, Caja, Ventas del turno
  (solo cajero), Turno (solo cajero) y Menú; ningún enlace de administración.
- Esqueletos y animaciones: `Skeleton` anuncia `role="status"` / `aria-busy`; todas las animaciones y la
  transición del chevron están dentro de `@media (prefers-reduced-motion: no-preference)` y `CountUp` consulta
  `prefersReducedMotion()`.
- Consola sin errores (revisada en la sesión del dueño) y sin respuestas con error en las peticiones listadas; no se revisó la consola por separado en cada sesión de PIN.

## Hallazgos

Corregidos (commit `fix(navegacion): franja de iconos abre el grupo pulsado y el botón de menú no se encoge`):

1. Franja de iconos (768-1279 px): pulsar un grupo (por ejemplo Reportes) abría el panel pero ese grupo seguía
   cerrado, así que no se veía qué había dentro. Ahora el panel llega con el grupo pulsado desplegado.
2. `/menu` en teléfono para cajero y mesero: el botón de menú (`btnSquare`) quedaba de 24 x 44 px porque se
   encogía en el renglón flex junto al título. Se agregó `shrink-0` a `btnSquare` y una prueba.

Sin corregir (lo reporto):

3. `/staff` (Empleados con cuenta y PIN, enlace "Empleados" del Inicio) pertenece al grupo Equipo para el menú,
   pero no tiene miga de pan ni elemento activo en la barra lateral, y el menú solo enlaza a
   `/equipo/empleados` (otra pantalla, "personas que checan", que también se llama Empleados). Requiere decidir
   si `/staff` entra al menú con nombre propio; es de diseño, no un arreglo menor. (Rama
   `ajustes-navegacion`: se dejó fuera del menú y ahora tiene miga "Equipo › Cuentas y PIN".)
4. Casillas nativas de 20 x 20 px en Permisos, Propinas, Impresión y Cocina, y de 24 x 24 px en Horarios; en
   `/staff` los botones "PIN nuevo" miden 26 x 44 px en teléfono, y el control de subir imagen de categorías
   18 x 44 px. Son objetivos táctiles chicos de pantallas de administración, ya heredados; conviene una pasada
   de accesibilidad aparte.
5. En el catálogo, Productos aparece dos veces con `aria-current="page"` (el enlace del menú y otro elemento
   que no se identificó); un lector de pantalla puede anunciarlo doble.
6. Con el emulador de la ventana, el tamaño vuelve a 351 px tras cada navegación completa (limitación de la
   herramienta, no de la aplicación).

## Sin verificar

- "Reducir movimiento" no se pudo emular en el navegador integrado: se verificó leyendo el CSS y el código
  (todas las animaciones quedan bajo `no-preference`) y con las pruebas existentes, no a la vista.
- Capturas visuales: el panel del navegador es muy chico (351 x 190 px de captura), así que el juicio visual
  (espaciados, alineación, aspecto) se apoyó en mediciones del DOM y no en capturas.
- Cocina en modo impresora: no se probó imprimir ni se cambió la modalidad (sigue en Impresora); la pantalla
  de cocina del cocinero solo mostró el aviso de modalidad y la ronda pendiente. No se probó la modalidad Tablet.
- Impresión de tickets y la cámara del checador (el navegador integrado bloquea la cámara).
- `npm run dev` no se reinició: ya había un servidor `next dev` de este proyecto en el puerto 3000 y no se
  pudo detener desde esta sesión, así que se usó ese (con recarga en caliente) sin borrar `.next` para el
  servidor de desarrollo.
- Navegadores distintos del integrado (Safari, Firefox) y teclados/lectores de pantalla reales.
