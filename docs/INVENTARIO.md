# Inventario por recetas: Etapa 1 (costeo) y Etapa 2 (existencias)

Especificación: `docs/superpowers/specs/2026-11-29-inventario-design.md` (§4.7 prevalece). Planes: `docs/superpowers/plans/2026-11-29-inventario-etapa-1-costeo.md` y `docs/superpowers/plans/2026-11-30-inventario-etapa-2-existencias.md`. Migraciones **0053** (costeo) y **0054** (existencias). La Etapa 2 está al final de este documento.

## Qué hace la Etapa 1

Responde "¿cuánto me cuesta cada platillo y cuánto gano?" cuando suben los precios de los insumos. **Nunca cambia un precio del menú.** Las existencias son de la Etapa 2 (abajo) y los reportes de la Etapa 3.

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

Sin reportes de CMV (Etapa 3); las promociones no entran al margen de hoy; "margen real vs de hoy" queda para la Etapa 3; sin producción por tandas como insumo propio (queda el campo `kind = prepared`/`yield_bps` listo).

---

# Etapa 2: existencias

Migración **0054**. Responde "¿cuánto hay de cada insumo?": descuenta lo vendido al **enviar a cocina**, registra compras, mermas y conteos, avisa de lo que está bajo y propone la lista de compras. **Nunca puede frenar una venta**: el descuento no lanza errores hacia el envío ni el cobro (si falla, se anota en `inventory_failures` y la venta sigue), y la existencia puede quedar negativa (se ve como "Faltante").

Tres pestañas nuevas en `/inventario` y una tarjeta en el tablero.

## El libro de movimientos

Toda existencia sale de un **libro mayor** (`inventory_movements`) en el que solo se inserta: ni el dueño ni el sistema editan o borran un renglón; un error se corrige con otro movimiento. Tipos: `purchase` (compra), `sale` (venta, al enviar), `waste` (merma), `count` (conteo), `adjustment` y `reversal` (reverso). Cada movimiento guarda su cantidad con signo y su **costo exacto** de ese momento (sin redondear; se redondea a centavos solo al mostrar).

**Existencia = último conteo + movimientos posteriores**, en el orden en que se registraron (no por la fecha que se escriba). El **costo promedio** solo lo cambian las compras (promedio ponderado; con existencia en cero o negativa vale el costo de la compra); las ventas y mermas lo leen y lo congelan.

## Descuento por venta (el interruptor)

- Corre **al enviar a cocina** (también cuando el cobro envía líneas pendientes), por línea: receta base del platillo + consumo de cada opción elegida × factor de porción (o el reemplazo por platillo y opción), una sola vez por insumo.
- **Apagado de fábrica en cada sucursal.** Se enciende en **Existencias → Descuento por venta → Activar**, después de hacer el **conteo inicial** y de tener las recetas. Sin eso las existencias saldrían negativas. Se puede apagar de nuevo.
- Una línea borrada antes de enviar, o una cuenta con líneas sin enviar canceladas, no mueve nada. Un platillo sin receta no descuenta (no estorba).

## Pantallas

1. **Existencias** (`/inventario/existencias`): lo que hay por insumo, su valor (existencia × costo promedio) y el estado **Bajo mínimo** o **Faltante**. Por insumo se fijan el **mínimo** y el **par** (lo que quieres tener; el par no baja del mínimo; requiere que el insumo tenga costo en la sucursal). Aquí está el interruptor y la **Lista de compras sugerida**: por cada insumo bajo el mínimo, par − existencia, con botón "Copiar para WhatsApp".
2. **Compras** (`/inventario/compras`): por renglón, insumo + cantidad en su presentación (2 kg) + costo total. Calcula el costo por unidad, actualiza el promedio y muestra la variación contra el costo anterior ("antes $x"). Alimenta el historial de precios de la Etapa 1. Proveedor y referencia son opcionales; repetir el mismo envío no duplica la compra.
3. **Conteos y mermas** (`/inventario/conteos`): **Conteo semanal** (lista corta que eliges), **Conteo completo** (mensual), **Registrar merma** y **Reversar línea anulada**. Todo conteo muestra primero las diferencias contra lo calculado y se confirma; guardar fija la existencia en lo contado (0 vale: se acabó). Motivos de merma: se quemó, se cayó, caducó, sobró guisado, error de captura.
4. **Tablero** (`/dashboard`): tarjeta **Existencias bajas** de la sucursal (hasta 5, faltantes primero, con lo que conviene comprar y un enlace a Existencias). Solo la ve quien tiene `inventory.view` con correo; si no hay nada bajo o la consulta falla, no sale (falla en silencio).

## Reverso, anulaciones y reembolsos

- **Anular o cancelar una línea ya enviada NO devuelve insumos**: la comida ya se preparó, cuenta como **merma por anulación**.
- Si de verdad no se preparó, **Reversar línea anulada** devuelve los insumos con el costo congelado de la venta. Una sola vez por línea (el segundo intento da conflicto), con motivo, y solo si la línea está anulada.
- **Un reembolso no devuelve insumos.**

## Seguridad y permisos

Los de la Etapa 1: `inventory.view` (consultar) e `inventory.manage` (compras, conteos, mermas, reverso, niveles, interruptor), solo dueño y gerente **con correo**; cajero, mesero, cocina y cuentas con PIN no ven existencias ni costos (RLS y funciones). Las escrituras pasan por funciones de la base con una clave de operación única: repetirla con los mismos datos devuelve lo mismo, con otros datos da conflicto.

## Datos de ejemplo (solo desarrollo)

`npm run seed:marykekas` ahora también carga, solo si la sucursal no tiene existencias ni compras: un **conteo inicial** de los 25 insumos, una **compra de ejemplo** (masa, res, queso Oaxaca, tortilla), **mínimos y pares** (solo a quien no los tiene; aguacate y empaque quedan bajo el mínimo a propósito) y el **descuento por venta activado**. Es idempotente y no vuelve a encender un descuento que alguien apagó. **`produccion.ts` nunca lo hace**: en producción el interruptor lo enciende Mary (la prueba `tests/lib/inventory-seed.test.ts` lo vigila). Las cantidades son supuestos.

## Qué falta de Mary Kekas (Etapa 2)

- [ ] **Conteo inicial real** de cada insumo (en la unidad que muestra la pantalla).
- [ ] **Mínimo y par** de cada insumo (cuándo avisar y hasta cuánto comprar).
- [ ] **Quién cuenta y cuándo**: ¿qué insumos entran al conteo semanal?
- [ ] **Proveedores** habituales y si quieren capturar folio.
- [ ] Confirmar las **recetas completas** antes de **activar el descuento**; las bebidas no tienen receta.
- [ ] Qué hacer con lo **anulado después de enviar** (hoy cuenta como merma salvo reverso manual).

## Límites de la Etapa 2

- Un reembolso no devuelve insumos; una anulación después de enviar tampoco (solo el reverso manual, una vez por línea).
- Sin traspasos entre sucursales, sin pedidos a proveedor ni cuentas por pagar, sin producción por tandas como insumo propio.
- Las promociones (3x2, 3x$100) descuentan lo que se envía; no hay ajuste por promoción.
- La existencia se calcula con el orden de registro: una compra o merma capturada tarde cuenta cuando se captura, no cuando ocurrió.
- Reportes de CMV, merma por periodo y "margen real vs de hoy": Etapa 3.
