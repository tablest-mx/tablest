# Inventario por recetas: Etapa 1 (costeo)

Especificación: `docs/superpowers/specs/2026-11-29-inventario-design.md` (§4.7 prevalece). Plan: `docs/superpowers/plans/2026-11-29-inventario-etapa-1-costeo.md`. Migración **0053**.

## Qué hace la Etapa 1

Responde "¿cuánto me cuesta cada platillo y cuánto gano?" cuando suben los precios de los insumos. **No descuenta existencias, no toca ventas ni cobros y nunca cambia un precio del menú**: eso es de las Etapas 2 y 3 (movimientos, compras, conteos, mermas, alertas, reportes).

Tres pantallas bajo `/inventario` (en el menú: "Inventario"):

1. **Insumos** (`/inventario/insumos`): lista de insumos con su presentación de compra y su último costo por sucursal. Alta y edición, desactivar (un insumo no se borra). **Cotizar** un precio de hoy: se captura lo que costó y cuántas presentaciones se compraron; el sistema calcula el costo por gramo, mililitro o pieza y muestra la variación contra la cotización anterior ("↑ 33 %"). Cada cotización queda en un historial que no se puede editar ni borrar. Un insumo sin cotizar queda como "sin costo".
2. **Recetas** (`/inventario/recetas`): por **platillo**, la receta base (masa, queso, frijol, desechable de "para llevar"…); por **opción** (cada guisado, guisado extra y complemento), lo que consume; y el **factor de porción** por (platillo, grupo). Se puede capturar **por olla** (kilos de crudo que rinden N porciones; el sistema divide), copiar el consumo de un guisado a su extra **al 50 %**, y se avisa de los huecos (platillos u opciones sin receta). Un reemplazo por (platillo, opción) cambia el consumo de esa opción solo en ese platillo.
3. **Costos y márgenes** (`/inventario/costos`): una fila por platillo y guisado con su costo, margen en pesos y como porcentaje, y un **semáforo** contra la meta. Filas aparte para extras y complementos (con aguacate caro pueden salir con margen negativo). **Precio sugerido** por (platillo, sección): el del guisado más caro y el del promedio ponderado por ventas de 30 días, marcando los guisados que ya no caben; se redondea hacia arriba al peso. Si un insumo no tiene costo, el platillo dice **"costo incompleto"** y no entra al semáforo. Al elegir un insumo que subió, lista los platillos afectados. Es solo lectura y la nota recuerda que **no incluye promociones** (3x2, 3x$100).

## Reglas de los números

- Cantidades en milésimas de la unidad base (1 g = 1000); la pantalla muestra g, ml o pza normales. Costos en centésimas de centavo por unidad base, exactos; se redondea a centavos solo al mostrar.
- **Meta**: costo máximo como % del precio **sin IVA**. Verde si cumple, amarillo si es hasta 5 puntos peor, rojo si es peor, sin semáforo si no hay meta. Hay una meta general y excepciones por platillo, y un umbral de alza de insumo (10 % por omisión).
- Un platillo con precio base 0 (el precio sale de la sección del guisado) nunca usa el 0 como precio.
- El costo es **por sucursal**: la pantalla usa la sucursal de la caja vinculada, la única del negocio, o la de `?branch=`.

## Quién puede verlo (permisos solo-correo)

Permisos `inventory.view` (ver costos, recetas y márgenes) e `inventory.manage` (escribir). Como `reports.view`, **solo se pueden dar a dueño y gerente**: la base impide asignarlos a cajero, mesero o cocina, y una cuenta interna de empleado (la que entra con PIN) no lee ni escribe nada aunque el permiso exista. La pantalla muestra el aviso de acceso y la base vuelve a exigirlo en cada lectura y escritura. Una cuenta con `inventory.view` sin `inventory.manage` ve las tres pantallas en solo lectura.

## Cómo se captura (orden recomendado)

1. **Insumos**: dar de alta cada insumo con su presentación de compra (kg, litro, "paquete de 30") y cuántas unidades base trae.
2. **Cotizar** cada uno con el precio de hoy. Repetir cada semana o cuando cambie: así aparece "↑ x %".
3. **Recetas**: platillo por platillo (base), luego el consumo de cada guisado, de cada extra (copiar al 50 % y ajustar) y de cada complemento, y los factores de porción de pambazo y huarache.
4. **Costos y márgenes**: capturar la meta de costo y revisar el semáforo y los precios sugeridos.

## Datos de ejemplo (solo desarrollo)

`npm run seed:marykekas` (o `npm run seed:inventario`, que corre lo mismo) carga en la base **local** 25 insumos de ejemplo (todos con " (ejemplo)" en el nombre), dos cotizaciones por insumo (algunos con alza), recetas de los 6 platillos, consumo de los 15 guisados, 15 extras y 5 complementos, factor 150 % de guisado y extra para pambazo y huarache, y metas (45 % general, 50 % huarache; con los gramajes supuestos salen verdes, ámbar y rojos). Es idempotente y no pisa lo que se edite en pantalla. Está en `scripts/seed/inventario.marykekas.ts`, lo invoca solo `marykekas.ts` y **`produccion.ts` nunca lo importa** (lo vigila `tests/lib/inventory-seed.test.ts`). Todo gramaje, precio, 1.5× y media porción de ese archivo es un **supuesto**, no un dato de Mary Kekas.

## Qué falta de Mary Kekas (antes de cargar datos reales)

- [ ] **Lista de insumos** con su presentación de compra y el precio actual (kg, litro, caja de N piezas…).
- [ ] **Gramos por porción** de cada guisado (y de cada complemento).
- [ ] **Piezas o gramos por platillo**: tortilla o masa, queso, frijol, crema, lechuga, aceite…
- [ ] ¿**Pambazo y huarache llevan 1.5×** el guisado? (el ejemplo lo supone).
- [ ] ¿El **guisado extra** es **media porción**? (el ejemplo lo supone).
- [ ] ¿Cocinan el guisado **en tandas (ollas)**? Cuántos kilos de crudo rinden cuántas porciones.
- [ ] Qué **desechables** se controlan (los 3 o 4 más caros) y si van solo "para llevar".
- [ ] **Meta de margen**: costo máximo deseado como % del precio sin IVA, general y por platillo si hay excepciones.
- [ ] Confirmar la **merma de limpieza o cocción** de los insumos crudos (rendimiento), si la quieren considerar.

Mientras no estén, los números de la pantalla son de ejemplo y no deben usarse para fijar precios. Antes de cargar los reales hay que **borrar o desactivar los insumos " (ejemplo)"** si alguna vez se corrió el seed fuera de desarrollo (no debe ocurrir: `produccion.ts` no lo carga).

## Límites de la Etapa 1

Sin existencias, compras, conteos, mermas, alertas ni reportes de CMV; sin descuento por venta; las promociones no entran al margen de hoy; "margen real vs de hoy" queda para la Etapa 3; sin producción por tandas como insumo propio (queda el campo `kind = prepared`/`yield_bps` listo).
