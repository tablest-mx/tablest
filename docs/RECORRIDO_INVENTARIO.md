# Recorrido: Inventario, Etapa 1 (costeo)

Rama `inventario` (sin fusionar). Reglas y alcance en `docs/INVENTARIO.md`. Recorrido del 2026-11-30 en el navegador, contra Supabase **local** con `npm run dev` y el seed de desarrollo (`npm run seed:marykekas`), con el dueño de prueba (`docs/USUARIOS_DE_PRUEBA.md`).

## Verificado en navegador

- **Insumos** (`/inventario/insumos`): 25 insumos de ejemplo con precio por presentación y fecha; "↑ 21 %" en aguacate. Cotizar aceite de $42.00 a $56.00 por litro muestra "Nuevo costo: $56.00 por litro. ↑ 33 %. Antes: $42.00." y la lista se actualiza.
- **Recetas** (`/inventario/recetas`): huecos (solo las 3 bebidas sin receta); receta base del Pambazo; "Capturar por olla" con 3 kg y 60 porciones muestra "= 50 g por porción"; "Copiar al 50 %" del guisado Pollo asado llena el extra con 40 g y avisa "Copiado al 50 %. Revisa las cantidades y guarda." (no se guardó).
- **Costos y márgenes** (`/inventario/costos`): semáforo Cumple / Cerca / Fuera de meta por platillo y guisado; extras y complementos aparte (aguacate con margen bajo); precio sugerido por producto y sección con el guisado más caro, el promedio y los guisados que ya no caben; 3 filas con "Falta receta" (bebidas) fuera del semáforo y el aviso de costo incompleto; la nota "no incluye promociones"; "Si sube un insumo" lista 75 platillos para el aceite. Cambiar la meta general de 35 a 45 y guardar se conserva al recargar.
- **375 px**: las tres pantallas sin desborde horizontal de la página (`scrollWidth` 375). Las tablas de costos se desplazan dentro de su contenedor.
- **Consola**: sin errores.

## Hallazgos (cosméticos, sin corregir)

1. A 800 px de ancho, los marcadores de "Crudo de la olla (kg)" y "Porciones que rinde" y "Usa la general" salen cortados dentro de campos angostos (los campos siguen siendo usables).
2. Los títulos de grupo en "Por opción" repiten el nombre: "Guisado (Guisado)", "Guisado extra (Guisado extra)" (nombre del grupo + su función).
3. En 375 px la tabla de costos obliga a desplazarse de lado para ver Costo, Margen y Semáforo.

## NO verificado

- Cuentas de gerente o con solo `inventory.view` en navegador (solo pruebas automáticas); cuentas de PIN rechazadas en navegador.
- Tema oscuro, 320 px y tableta.
- Guardar recetas desde la pantalla en el recorrido (solo se vio el llenado del borrador).
- Con datos reales de Mary Kekas: todo lo de la pantalla son ejemplos (ver "Qué falta" en `docs/INVENTARIO.md`).

---

# Recorrido: Inventario, Etapa 2 (existencias)

Reglas y alcance en `docs/INVENTARIO.md` (sección Etapa 2). Recorrido del 2026-11-30 en el navegador, contra Supabase **local** con el seed de desarrollo (`npm run seed:marykekas`, que ahora carga existencias y activa el descuento) y el dueño de prueba (`docs/USUARIOS_DE_PRUEBA.md`). Servidor de desarrollo con webpack y los estilos de Tailwind compilados aparte (el worktree no puede usar Turbopack por el junction de `node_modules`); la lógica es la de la rama.

## Verificado en navegador

- **Tarjeta del tablero** (`/dashboard`): "Existencias bajas en Matriz" con aguacate y empaque (los dos bajo mínimo del seed) y "Ver existencias y lista de compras". Con sesión de **Cajero Uno** (PIN) la tarjeta **no** aparece.
- **Existencias**: valor total, estado "Bajo mínimo", mínimo y par por insumo, lista de compras sugerida (par − existencia; aguacate 3600 g, empaque 85 pza) con "Copiar para WhatsApp". **Desactivar** y **Activar** el descuento por venta (con confirmación) funcionan y se conservan al recargar.
- **Compras**: aguacate 2 kg por $200 (antes $85/kg) muestra "Compra guardada por $200.00 · $100.00 por kg · ↑ 18 % · antes $85.00" y aparece en "Compras recientes".
- **Conteos y mermas**: conteo semanal de aguacate (calculado 2400 g, contado 2000 g, diferencia −400 g) con revisión y confirmación, "Conteo guardado"; merma de 250 g de tomate verde por "Se cayó" con confirmación (existencia 1500 → 1250 g); **Reversar línea anulada** lista la línea anulada, pide motivo, confirma y devuelve los insumos.
- **Venta real desde la caja** (caja vinculada, Cajero Uno): cuenta para llevar con una Quesarina de carne asada enviada a cocina. Bajaron exactamente: masa 90 g, queso Oaxaca 40 g, aceite 5 ml, empaque 1 pza (para llevar) y carne de res 80 g; el valor total bajó en consecuencia. Al **anular** la línea (con PIN de autorización del dueño) las existencias **no** volvieron (anulación = merma); tras el **reverso** manual el empaque volvió de 14 a 15 pza.
- **375 px** (Inicio, Existencias, Compras, Conteos): sin desborde horizontal (`scrollWidth` 375). **Escritorio**: capturas de las cuatro pantallas sin problemas.

## Hallazgos

1. **Corregido** (commit aparte): al pedir confirmación para activar el descuento, el botón de cancelar mostraba la llave cruda `inventario.stock.consume.cancel` y la consola lanzaba `MISSING_MESSAGE` (faltaba el texto en es y en).
2. Cosmético, sin corregir: la lista de "Líneas anuladas por revertir" muestra solo "1 × Quesarina" y la hora, sin el guisado; con varias líneas iguales cuesta distinguirlas.
3. Por diseño: la **primera compra** de un insumo que ya tenía conteo y sin costo promedio toma el costo de la compra como promedio (no pondera con lo contado), por eso el aguacate quedó a $100/kg exactos.
4. Entorno: la base local compartida ya tiene la migración 0056 (PIN nuevo de 5-6 dígitos); con ella fallan las pruebas que dan de alta empleados con PIN de 4 dígitos (no es de esta rama).

## NO verificado

- Cuenta de gerente o con solo `inventory.view` en navegador; tema oscuro, 320 px y tableta.
- Cobro con descuento de existencias (solo se probó enviar a cocina y anular); lista de compras en otro idioma.
- Datos reales de Mary Kekas.
