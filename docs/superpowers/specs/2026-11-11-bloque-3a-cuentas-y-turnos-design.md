# Table St. — Especificación del Bloque 3A: Cuentas y turnos

Fecha: 2026-11-11 · Estado: pendiente de revisión por el Sr Wayne (Luis).
Continúa `docs/superpowers/specs/2026-11-09-table-st-design.md` (sección 3: ventas y turnos) y el catálogo del Bloque 2 (`docs/superpowers/specs/2026-11-10-bloque-2-catalogo-design.md`). Los bloques 1 y 2 están en `main`.

## 0. Alcance, intención y criterios de éxito

- **Qué:** el módulo 3 (Caja) del alcance aprobado se parte en dos bloques. **Este es el 3A: turnos de caja, mesas, cuentas abiertas con productos y modificadores, totales, envío a cocina y anulación de líneas.** El 3B (cobro, propinas, descuentos, promociones automáticas, cancelaciones y reembolsos de ventas cobradas, folio e inmutabilidad de ventas cerradas) tendrá su propia especificación.
- **Para quién:** cajero y mesero en la computadora de caja de Mary Kekas; gerente y dueño para autorizar.
- **Éxito del 3A:** con el negocio de prueba de Mary Kekas, un cajero abre turno con fondo, un mesero abre una cuenta de mesa y otra para llevar, agrega una quesadilla de sección verde con guisado extra y crema (total $58.00), la envía a cocina, anula una línea enviada con autorización de gerente, y el turno se puede cerrar con corte una vez que no queden cuentas abiertas; un negocio nunca ve ni toca datos de otro.
- **Decisiones del Sr Wayne en este brainstorming:**
  - Dos bloques (3A y 3B).
  - Un turno de caja por sucursal, compartido; cada línea y cada movimiento guardan quién los hizo; un solo corte del cajón.
  - Una línea ya enviada a cocina no se borra: se anula con motivo y, si quien anula no tiene `sale.cancel`, con autorización de gerente por PIN.
  - Mesas definidas por nombre; cuenta para llevar con número del día y nombre opcional del cliente.
  - Todos ven y editan todas las cuentas abiertas de la sucursal (`order.manage`); cada línea guarda quién la agregó.
  - Dividir cuentas (mover líneas a una cuenta nueva, como Loyverse) no se construye ahora, pero el modelo queda preparado.
  - Enfoque A de arquitectura: funciones de Postgres para cada operación, con capa delgada en TypeScript.
- **Restricciones:** las del Bloque 1 y 2 (Next.js App Router, TypeScript, Supabase con RLS, `org_id` y `branch_id` en tablas operativas, es/en, importes en centavos enteros con IVA incluido, nombre del producto solo en `src/config/app.ts`).

## 1. Datos

Todas las tablas llevan `org_id` y `branch_id`, **salvo `order_items` y `order_item_modifiers`**: no llevan `branch_id` y la sucursal se hereda de su cuenta (`orders.branch_id`, que es inmutable). Las referencias entre tablas son claves compuestas `(org_id, id)`. **Los miembros del negocio solo leen** (RLS de lectura por `auth_org_ids()`); **ningún cliente tiene permiso de insertar, modificar ni borrar**: toda escritura pasa por las funciones de la sección 2. Excepción: las mesas las edita quien tenga `catalog.manage` con las políticas habituales.

- `dining_tables(id, org_id, branch_id, name, sort_order, active)`; nombre único por sucursal.
- `shifts(id, org_id, branch_id, opened_by, opened_at, opening_cash_cents, status 'open'|'closed', closed_by, closed_at, expected_cash_cents, counted_cash_cents, difference_cents, note)`. Índice único parcial: un solo turno `open` por sucursal.
- `cash_movements(id, org_id, branch_id, shift_id, kind 'in'|'out', amount_cents > 0, reason, created_by, created_at)`. Solo con turno abierto; no se edita ni se borra.
- `orders(id, org_id, branch_id, shift_id, kind 'dine_in'|'takeout', table_id null, takeout_number null, customer_name null, customer_id null, split_from_order_id null, status 'open'|'cancelled'|'closed', version int, subtotal_cents, tax_cents, total_cents, opened_by, opened_at, closed_at, cancelled_by, cancel_reason)`. En 3A solo existen los estados `open` y `cancelled`; `closed` y el folio llegan en 3B. **No hay índice único de una cuenta por mesa**: esa regla vive en `open_order`, para que dividir cuentas pueda crear cuentas hermanas en la misma mesa más adelante.
- `order_items(id, org_id, order_id, product_id, name_snapshot, base_price_cents, tax_rate_bps, tax_kind, qty >= 1, note, status 'active'|'void', round int null, sent_at, added_by, line_total_cents, tax_cents, voided_by, void_reason, authorized_by, voided_at)`. Copia el nombre, el precio base y la tasa de impuesto del producto al agregarlos.
- `order_item_modifiers(id, org_id, item_id, modifier_id, name_snapshot, section_name_snapshot, price_cents)`. Copia el nombre, la sección y el precio efectivo de cada opción elegida.

**Precio de una línea** = (precio base + suma de las opciones) × cantidad, con la misma regla de `priceLine`: precio de la sección para ese producto, o precio fijo de la opción si no tiene sección.
**IVA incluido:** `tax_cents = (2 × line_total × rate_bps + D) / (2 × D)` con `D = 10000 + rate_bps`, división entera (redondeo al centavo, mitades hacia arriba); tasa 0 y exento dan 0. El impuesto de la cuenta es la suma del de sus líneas activas; `total_cents` es la suma de los `line_total_cents` activos. Los totales de la cuenta se actualizan en la misma transacción que cada cambio.

**Permisos nuevos** (datos editables por negocio): `order.manage` (dueño, gerente, cajero, mesero) y `shift.manage` (dueño, gerente, cajero). Migración con relleno explícito para los negocios existentes y actualización de la siembra para los nuevos.

## 2. Operaciones (funciones de Postgres)

Todas son `security definer` con `search_path = ''`, `revoke ... from public, anon` y `grant execute ... to authenticated`. Toman el negocio y la sucursal de la **caja vinculada** (los pasa el servidor, nunca el navegador; la función verifica que la sucursal pertenezca al negocio), identifican al que llama por `auth.uid()` mediante su membresía activa en ese negocio y comprueban el permiso con `has_permission`. Cada una corre en una sola transacción. Las que cambian una cuenta reciben `expected_version`; si no coincide responden `stale` sin escribir; si coincide, la versión sube.

- `open_shift(org, branch, opening_cash)` (`shift.manage`): falla si ya hay uno abierto.
- `close_shift(org, shift, counted_cash, note)` (`shift.manage`): **falla si hay cuentas abiertas**. `expected_cash = fondo + entradas − salidas`; en 3B se suman los cobros en efectivo. Guarda la diferencia.
- `add_cash_movement(org, shift, kind, amount, reason)` (`shift.manage`).
- `open_order(org, branch, kind, table_id, customer_name)` (`order.manage`): exige turno abierto. Mesa: si ya hay una cuenta abierta en esa mesa devuelve esa cuenta (no crea otra). Para llevar: asigna `takeout_number` consecutivo dentro del turno, con bloqueo.
- `add_item(order, expected_version, product, qty, note, modifier_ids[])` (`order.manage`): calcula el precio dentro de la transacción leyendo el catálogo; exige producto y opciones activas, que las opciones pertenezcan a grupos del producto, que se cumplan `min_select`/`max_select` por grupo y que no falte ningún precio de sección. **El navegador nunca manda un precio.**
- `update_item` y `remove_item`: solo líneas activas **aún no enviadas**; recalculan. Cambiar la cantidad de una línea enviada se hace agregando una línea nueva.
- `send_to_kitchen(order, expected_version)`: las líneas activas sin enviar reciben el número de ronda siguiente y la hora; devuelve las líneas enviadas (la impresión será un bloque aparte). Falla si no hay nada pendiente.
- `void_item(order, item, expected_version, reason, authorization_id null)`: anula una línea **enviada**. Exige `sale.cancel` o un comprobante de PIN de gerente que se **consume dentro de la misma transacción**.
- `cancel_order(order, expected_version, reason, authorization_id null)`: una cuenta sin líneas enviadas se cancela libremente; con líneas enviadas pide la misma autorización y anula todas sus líneas.

**Comprobante atado al objetivo.** Se añade `subject_id` (uuid, opcional) a `pin_authorizations`; `authorizeWithManagerPin` acepta un sujeto y la función de consumo se amplía con él (`consume_pin_authorization(org, requester, authorization, permission, subject)`): si el comprobante tiene sujeto, solo sirve para ese sujeto. `void_item` y `cancel_order` usan como sujeto la línea o la cuenta. Esto cierra el pendiente "recibo no atado a la venta objetivo" de `docs/PRE_PRODUCCION.md` y lo hace dentro de la transacción de la operación.

**Inmutabilidad.** Disparadores: una cuenta `cancelled` o `closed` no se modifica; una línea enviada no se edita ni se borra (solo pasa a `void` mediante `void_item`); `cash_movements` y turnos cerrados no se modifican; `round`, `sent_at` y las copias de nombre y precio no cambian nunca.

## 3. Pantallas y capa de aplicación

- **Capa en TypeScript** (`src/lib/orders/`): llama a las funciones con la sesión del que llama, traduce sus errores (`stale`, `no_open_shift`, `forbidden`, `invalid`, `not_found`, `conflict`, `failed`) a un resultado tipado y expone ayudantes puros (vista previa de precio con `priceLine`, solo para mostrar; el servidor es la autoridad). Acciones de servidor que re-validan toda entrada y toman negocio y sucursal de la sesión y de la caja vinculada.
- **Rutas nuevas bajo `/caja`:** mesas y cuentas para llevar (cuadrícula con estado de cada mesa); la cuenta (selector de productos por categoría con foto, configurador de opciones con precio en vivo —guisado por sección, guisado extra, complementos—, lista de líneas, enviar a cocina, anular línea con motivo y autorización de gerente); turno (abrir con fondo, movimientos, corte).
- **Mesas:** se administran en una pestaña nueva del Catálogo, con `catalog.manage`.
- **Refresco:** consulta periódica cada pocos segundos (sin Realtime todavía) y aviso de "la cuenta cambió" cuando una acción recibe `stale`.
- **Idioma, tema y acceso:** es/en con las mismas llaves, tema claro y oscuro, bloqueo por inactividad ya existente; un empleado con PIN solo opera en la caja vinculada.

## 4. Pruebas y alcance

- **Pruebas de base de datos (las más importantes):** permisos de cada función; un turno abierto por sucursal; cierre con cuentas abiertas rechazado; `open_order` devuelve la cuenta existente; precio calculado igual que `priceLine` con los ejemplos de Mary Kekas (quesadilla verde $40 + guisado extra verde $10 + crema $8 = $58.00; pambazo negra $75.00; bebida $35.00); mínimos y máximos; producto o precio de sección faltante; `stale` con dos adiciones simultáneas con la misma versión (solo una gana); `void_item` sin permiso ni comprobante rechazada y con comprobante de otro sujeto rechazada; el comprobante se consume una sola vez; cuenta cancelada o línea enviada inmutables; el redondeo del IVA; aislamiento entre negocios.
- **Compuerta de aislamiento del Bloque 1:** las tablas nuevas entran por descubrimiento; cada una necesita fila de siembra, y ahí **toda escritura directa debe fallar con 42501**. Las funciones nuevas se registran en las listas del gate.
- **Datos de prueba:** `npm run seed:marykekas` agrega sus mesas ("Mesa 1" a "Mesa 6" y "Barra").
- **Recorrido manual** en el navegador integrado y revisión final de la rama, como en el Bloque 2.
- **Fuera del 3A:** cobro, propinas, descuentos, promociones automáticas, folio, cancelación y reembolso de ventas cobradas, corte con cobros (3B); impresión de comanda y ticket; reloj checador; dividir, unir y cambiar de mesa (el modelo ya lo admite); Realtime; pantalla de cocina; clientes y recompensas.

## 4b. Preparación para varios dispositivos e impresoras

El Sr Wayne quiere poder integrar tabletas, teléfonos y otras impresoras. Eso se construye en bloques posteriores (registro de dispositivos y impresión), pero este bloque **no debe cerrarles el camino**:

- **Varios dispositivos a la vez:** el turno es por sucursal y las cuentas tienen versión, así que dos o más dispositivos pueden operar la misma sucursal; una edición simultánea recibe `stale` en vez de pisar la otra.
- **Pantallas de `/caja` responsivas desde el inicio:** deben funcionar en computadora, tableta y teléfono (diseño táctil, sin desplazamiento horizontal a 375 px, botones de al menos 44 px). Se verifica en el recorrido manual con la vista de teléfono y de tableta.
- **Refresco:** la consulta periódica se aísla en un solo módulo para cambiarla por Realtime de Supabase más adelante sin tocar las pantallas.
- **Envío a cocina como fuente de trabajos de impresión:** `send_to_kitchen` ya deja las líneas enviadas con ronda y hora y las devuelve. El bloque de impresión añadirá una **cola de trabajos de impresión** alimentada en la misma transacción, de modo que una tableta o un teléfono pueda mandar a cocina y la impresora la atienda otra máquina o la propia impresora.
- **Dispositivo que opera:** nada del 3A depende de qué dispositivo sea; la identidad de la persona (`auth.uid()` y su membresía) y la sucursal de la caja vinculada son lo único que usan las funciones.

**Impresoras y marca del negocio (decisiones del Sr Wayne, aún sin modelo de impresora definido):** la impresión debe servir para cualquier impresora de tickets que el dueño agregue, sin depender de un modelo. El dueño sube el **logo** de su negocio y escribe un **eslogan**; el logo personaliza la plataforma y se imprime arriba del ticket, con el eslogan debajo. Eso exige un bloque pequeño de **Personalización del negocio** (nombre comercial, logo, eslogan, dirección, teléfono, pie de ticket) antes del de Impresión; al subir el logo se generará una versión en blanco y negro del ancho del ticket, apta para papel térmico. Nada de esto cambia el 3A.

Bloques siguientes propuestos: **3B** cobro; **Personalización del negocio**; **Dispositivos** (registro de dispositivos con baja individual, perfiles por tipo —por ejemplo teléfono o tableta solo para tomar cuentas, sin cobrar ni abrir turno—, y Realtime); **Impresión** (impresoras por sucursal, enrutado comanda/ticket por estación, cola de trabajos, y un agente de impresión en la computadora o impresoras que consultan la cola por red).

## 5. Pendientes que este bloque hereda y debe respetar

De `docs/PRE_PRODUCCION.md`: las escrituras de varios pasos deben ser atómicas (aquí lo son); el comprobante atado al objetivo (aquí se hace); el crecimiento de `access_log` y de fallos de autorización sigue pendiente; ningún negocio puede ver otro (compuerta de aislamiento). Los días de las promociones son ISO 1 a 7 y no tienen zona horaria: su aplicación es del bloque 3B.
