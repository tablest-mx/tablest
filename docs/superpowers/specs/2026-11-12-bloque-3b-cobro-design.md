# Table St. — Especificación del Bloque 3B: Cobro

Fecha: 2026-11-12 · Estado: aprobada por el Sr Wayne (Luis) el 2026-11-12; las seis preguntas de la sección 7 quedaron cerradas. Plan: `docs/superpowers/plans/2026-11-12-bloque-3b-cobro.md`.
Continúa `docs/superpowers/specs/2026-11-09-table-st-design.md` (sección 3: ventas, promociones automáticas y turnos), el catálogo del Bloque 2 (`2026-11-10-bloque-2-catalogo-design.md`, reglas de promociones) y el Bloque 3A (`2026-11-11-bloque-3a-cuentas-y-turnos-design.md`). Los bloques 1, 2 y 3A están en `main` (migraciones 0001 a 0022).

## 0. Alcance, intención y criterios de éxito

- **Qué:** la segunda mitad del módulo 3 (Caja): cobrar una cuenta (efectivo con cambio, terminal, transferencia; pago dividido por monto o por partes iguales), propinas y su reparto, descuento manual con permiso o autorización, promociones automáticas, folio consecutivo, reembolsos de ventas cobradas, corte de turno con cobros, recibo en pantalla y nombre opcional del cliente.
- **Para quién:** cajero (cobra y hace el corte), mesero (toma la cuenta; por defecto no cobra), gerente y dueño (autorizan con PIN y configuran propinas).
- **Éxito del 3B:** con el negocio de prueba de Mary Kekas, en una cuenta de mesa con 3 pambazos de sección verde ($150.00), 3 quesadillas de sección verde ($120.00) y un refresco ($35.00), agregados en un día en que valen las dos promociones, el sistema aplica solo el 3x2 (−$50.00) y el 3x$100 (−$20.00): total $235.00. El cajero aplica 10 % de descuento con PIN de gerente (−$23.50, total $211.50), cobra en dos partes iguales de $105.75 (una en efectivo con $200.00 recibidos y $10.00 de propina: cambio $84.25; otra con terminal y $15.00 de propina), la venta queda cerrada con folio 1 e inmutable, se ve su recibo en pantalla, se reembolsa una parte con autorización y el corte del turno muestra lo esperado por forma de pago, las propinas y su reparto, y la diferencia. Un negocio nunca ve ni toca datos de otro.
- **Decisiones del Sr Wayne (no se reabren):** propinas configurables por negocio (todas al negocio o repartidas entre empleados, con porcentaje por área); pago dividido por monto o por partes iguales (no por productos); efectivo con cambio, terminal y transferencia sin integración bancaria; campo opcional de cliente; sin impresión (recibo solo en pantalla); funciones de Postgres para toda operación y clientes de solo lectura, con las reglas de seguridad del 3A.
- **Restricciones:** las de los bloques anteriores (Next.js App Router, TypeScript, Supabase con RLS, `org_id` y `branch_id`, es/en, tema claro/oscuro, importes en centavos enteros con IVA incluido, nombre del producto solo en `src/config/app.ts`).
- **Fuera del 3B:** impresión de ticket y comanda, cola de impresión; dividir la cuenta por productos, unir cuentas y cambiar de mesa; descuento por línea; devolución por producto (el reembolso es por monto); tabla de clientes y recompensas (Fase 3); CFDI; reportes y panel; reloj checador; Realtime; integración con terminales o bancos; apilar dos promociones sobre la misma pieza; serie de folio por sucursal; editor de zona horaria (bloque de Personalización).

## 1. Datos

Mismas reglas que el 3A: toda tabla lleva `org_id` (y `branch_id` las operativas), claves foráneas compuestas `(org_id, id)`, RLS de lectura por `auth_org_ids()`, **ningún privilegio de escritura para clientes** (`revoke all` y solo `grant select` a `authenticated`), y disparadores de inmutabilidad `security definer` con `search_path = ''` que deciden por columnas (viejo contra nuevo), valen también para `service_role` y solo dejan borrar cuando el negocio ya no existe (cascada de `orgs`).

### 1.1 Cambios a tablas existentes

- `branches.timezone text not null default 'America/Cancun'`: zona horaria con la que se evalúan días y horarios de las promociones. Sin escritura para clientes; su editor llega con el bloque de Personalización.
- `orders`: columnas nuevas `gross_cents` (suma de las líneas activas antes de descuentos), `discount_cents` (promociones más descuento manual), `tip_cents`, `folio integer`, `closed_by`, `payment_request_id uuid`. Desde este bloque `total_cents = gross_cents − discount_cents`, `tax_cents` es la suma del impuesto de las líneas activas ya con descuento y `subtotal_cents = total_cents − tax_cents`. Índices únicos `(org_id, branch_id, folio)` y `(org_id, payment_request_id)` parciales (no nulos). `orders_status_ck` se amplía: `closed` exige `folio`, `closed_at`, `closed_by` y `payment_request_id`; `open` y `cancelled` los llevan nulos.
- `order_items.discount_cents integer not null default 0` con `discount_cents <= line_total_cents`: la parte de los descuentos de la cuenta que le toca a la línea. `tax_cents` pasa a calcularse sobre `line_total_cents − discount_cents`. `order_items_guard` se ajusta: en una línea activa de una cuenta abierta, `discount_cents` y `tax_cents` pueden cambiar aunque la línea ya esté enviada (lo hace el recálculo); `qty`, `note`, `line_total_cents` y las copias siguen congeladas como en el 3A. Una línea anulada conserva sus valores y no cuenta.
- `shifts`: columnas de cierre `expected_card_cents`, `counted_card_cents`, `difference_card_cents`, `expected_transfer_cents`, `counted_transfer_cents`, `difference_transfer_cents`, `tips_cents`; `shifts_open_closed_ck` las exige nulas en un turno abierto y completas en uno cerrado. Los turnos cerrados antes de esta migración se rellenan con 0.
- `memberships.tip_area_id uuid null` con clave compuesta `(org_id, tip_area_id)` hacia `tip_areas`.
- `pin_authorizations`: `subject_reason text null` (máximo 200) y `subject_amount_cents integer null`; solo pueden existir junto a `subject_id`.

### 1.2 Tablas nuevas

- `order_adjustments(id, org_id, order_id, kind 'promotion'|'discount'|'promotion_removed', promotion_id null, name_snapshot, amount_cents >= 0, percent_bps null, value_cents null, reason null, created_by null, authorized_by null, created_at)`. `promotion`: una fila por promoción aplicada, con el nombre copiado y el importe descontado; `promotion_id` es referencia histórica **sin clave foránea** (como `subject_id`), para que borrar una promoción del catálogo no choque con ventas cerradas. `discount`: el descuento manual; como máximo uno por cuenta (índice único parcial); guarda lo pedido (`percent_bps` o `value_cents`), el importe efectivo, motivo, autor y autorizador. `promotion_removed`: promoción quitada a mano de esa cuenta (importe 0, con motivo, autor y autorizador); como máximo una por cuenta y promoción. Solo se insertan, cambian o borran con la cuenta `open`; después son inmutables.
- `payments(id, org_id, branch_id, shift_id, order_id, method 'cash'|'card'|'transfer', amount_cents >= 0, tip_cents >= 0, received_cents null, change_cents not null default 0, reference null, created_by, created_at)` con `amount_cents + tip_cents > 0`. `amount_cents` es lo aplicado a la venta; la propina va aparte en la misma fila. Efectivo: `received_cents >= amount_cents + tip_cents` y `change_cents = received_cents − amount_cents − tip_cents`. Terminal y transferencia: `received_cents` nulo, cambio 0, `reference` opcional (hasta 60 caracteres: autorización de la terminal o clave de rastreo). Solo inserción, con la cuenta `open` y el turno abierto de la misma sucursal; nunca se edita ni se borra.
- `folio_counters(org_id, branch_id, last_folio integer not null)` con clave primaria `(org_id, branch_id)`. Solo lo escribe `pay_order`.
- `refunds(id, org_id, branch_id, shift_id, order_id, method, amount_cents >= 0, tip_cents >= 0, tax_cents >= 0, reason, request_id uuid, created_by, authorized_by null, created_at)` con `amount_cents + tip_cents > 0` y único `(org_id, request_id)`. `shift_id` es el turno abierto **en el que sale el dinero**, que puede no ser el de la venta. Solo inserción, sobre una cuenta `closed`; nunca se edita ni se borra.
- `tip_settings(org_id pk, mode 'business'|'staff' not null default 'business')`. Un negocio sin fila equivale a `business` (todas las propinas son del negocio).
- `tip_areas(id, org_id, name, share_bps between 0 and 10000, sort_order, active)`; nombre único por negocio. Con `mode = 'staff'` las áreas activas suman exactamente 10000.
- `shift_tip_shares(id, org_id, branch_id, shift_id, area_id, area_name_snapshot, share_bps, membership_id null, amount_cents >= 0)`: el reparto de propinas congelado al cerrar el turno. Solo inserción.

### 1.3 Dinero: redondeo, descuentos e IVA

Todo en centavos enteros, aritmética en `bigint` y `invalid` si algo no cabe en un entero (como en el 3A). El orden del cálculo, siempre desde las líneas (nunca incremental), vive en `_recalc_order`:

1. `gross_cents` = suma de `line_total_cents` de las líneas activas.
2. **Promociones** (sección 2.2): cada una produce un importe y lo asigna a las líneas que lo generaron.
3. **Descuento manual** sobre la base `gross_cents − promociones`: porcentaje con redondeo al centavo, mitades hacia arriba (`(base × bps + 5000) / 10000`), o monto fijo topado a la base. Se reparte entre las líneas activas en proporción a `line_total_cents −` su parte de promociones. Si la base queda en 0, la fila del descuento se elimina.
4. `order_items.discount_cents` = parte de promociones + parte del descuento manual; `tax_cents = _line_tax(line_total_cents − discount_cents, tax_rate_bps, tax_kind)` (la fórmula del 3A, sin cambios).
5. Totales de la cuenta según 1.1. El impuesto de la cuenta es la suma del de sus líneas: con tasas distintas el descuento baja el impuesto de cada tasa en su proporción, y el desglose por línea queda listo para CFDI.

**Reparto proporcional** (`_prorate(p_amount bigint, p_weights bigint[]) returns bigint[]`, interna): `floor(amount × peso / suma)` a cada uno y los centavos sobrantes, de uno en uno, a los de mayor residuo; empates por posición (las líneas van ordenadas por `created_at, id`). Lo usan el descuento manual, el `n_for_price` y el reparto de propinas. La suma de las partes es siempre exactamente el importe.

**Congelado:** la cuenta guarda en cada cambio sus importes ya calculados; `pay_order` no recalcula nada y cobra el total de la versión que el cajero vio. Al cerrar, cuenta, líneas, ajustes y pagos quedan inmutables.

## 2. Operaciones (funciones de Postgres)

Igual que en el 3A: `security definer`, `search_path = ''`, `revoke all ... from public, anon, authenticated` y `grant execute ... to authenticated` solo en las públicas; identifican al que llama con `_caller_membership(p_org)`, comprueban el permiso con `has_permission`, devuelven `jsonb` y levantan los mismos errores exactos: `forbidden` (42501), `invalid`, `not_found`, `stale`, `conflict`, `no_open_shift`, `open_orders` (P0001). **No hay errores nuevos.** Las que cambian una cuenta abierta reciben `p_expected_version` y suben la versión.

**Sucursal (requisito heredado):** todas las funciones nuevas que operan sobre una cuenta o un turno reciben `p_branch` después de `p_org` (como `open_shift` y `open_order`), llaman a `_assert_branch_in_org` y exigen que la cuenta o el turno sean de esa sucursal (`not_found` si no). La configuración de propinas (`set_tip_config`, `set_member_tip_area`) es del negocio, no de una sucursal, y no lo recibe. Las funciones del 3A que no cambian de firma siguen pendientes en `docs/PRE_PRODUCCION.md`.

**Orden de bloqueo:** turno, después cuenta, después contador de folio. Las funciones que tocan dinero toman primero el turno `for share` (un `close_shift` concurrente, que lo toma `for update`, espera o gana completo), luego la cuenta `for update` y, solo `pay_order`, al final la fila de `folio_counters`.

### 2.1 Comprobante de gerente: motivo e importe atados en la base

Cierra el pendiente de `docs/PRE_PRODUCCION.md` (el motivo solo lo comparaba la pantalla).

- `pin_authorize(p_org, p_requester, p_membership, p_pin_hash, p_permission, p_subject default null, p_subject_version default null, p_subject_reason default null, p_subject_amount_cents default null)`: se borra la firma de la 0022 y se crea esta, con lo mismo de siempre (solo `service_role`). Guarda el motivo (recortado) y el importe que el gerente vio.
- `_consume_subject_authorization(p_org, p_requester, p_authorization, p_permission, p_subject, p_version, p_version_required, p_reason, p_amount_cents)` (interna): generaliza la de la 0022 (ya no fija `sale.cancel`). Además del sujeto y la versión, exige `subject_reason = p_reason` y `subject_amount_cents is not distinct from p_amount_cents`. Devuelve la membresía que autorizó o null, sin distinguir la causa; el canje ocurre dentro de la transacción de la operación y un rechazo no gasta el comprobante.
- `void_item` y `cancel_order` conservan su firma y pasan `'sale.cancel'`, su motivo y un importe nulo: un comprobante sin el mismo motivo ya no sirve. `authorizeWithManagerPin` y el diálogo envían el motivo (y el importe cuando aplica).

| Operación | Permiso propio | Comprobante (sujeto, versión, importe) |
|---|---|---|
| `void_item` / `cancel_order` | `sale.cancel` | línea o cuenta; versión como en la 0022; sin importe |
| `apply_discount` | `discount.apply` | cuenta; versión exigida; importe efectivo del descuento |
| `remove_promotion` | `promotion.remove` | cuenta; versión exigida; importe de esa promoción en la cuenta |
| `refund_order` | `sale.refund` | cuenta; versión exigida (la de la venta cerrada, que la función lee de la cuenta: no recibe `p_expected_version`); `amount + tip` |

### 2.2 Promociones automáticas

`_recalc_order(p_org, p_order, p_version)` conserva su firma y se redefine: borra las filas `promotion` de la cuenta, evalúa, inserta las nuevas y hace los pasos de 1.3. Como `add_item`, `update_item`, `remove_item`, `void_item` y `cancel_order` ya la llaman, **la promoción aparece y desaparece sola con cada cambio de la cuenta**, sin que nadie la pida.

- **Vigencia por línea:** una línea participa en una promoción si la promoción está activa y el momento en que se agregó la línea (`order_items.created_at`, inmutable), llevado a la zona horaria de la sucursal, cae en sus días (ISO 1 a 7), en su horario (`time_from` inclusive, `time_to` exclusivo) y en sus fechas (ambas inclusivas). Así el resultado no depende de la hora a la que se cobra: lo pedido el miércoles conserva la promoción aunque se pague pasada la medianoche.
- **Qué línea califica:** su producto está en `promotion_targets` y, si el objetivo trae sección, la línea tiene una opción cuya opción de catálogo pertenece a esa sección. No participan las promociones con fila `promotion_removed` en la cuenta.
- **Precio promocionable de una pieza:** precio base más las opciones de grupos obligatorios (`min_select >= 1` en el catálogo vigente), es decir, el guisado. Los extras opcionales (guisado extra, complementos) siempre se cobran completos. Cada línea aporta `qty` piezas.
- **Cálculo:** las piezas se ordenan por precio promocionable de mayor a menor (empates por `created_at, id` de la línea) y se agrupan de corrido. `x_for_y`: en cada grupo completo de `buy_qty` piezas, las `buy_qty − pay_qty` más baratas del grupo son gratis. `n_for_price`: cada grupo completo de `qty` piezas cuesta `price_cents`; el descuento del grupo es `max(0, suma − price_cents)` (una promoción nunca sube el precio) y se reparte entre sus piezas con `_prorate`. Las piezas que no completan grupo pagan precio normal.
- **Competencia entre reglas (cierra el pendiente de `priority` y `combinable`):** una pieza recibe como máximo una promoción. Las promociones vigentes se aplican en orden de `priority` descendente; a igual prioridad, primero la que por sí sola da más descuento sobre las piezas disponibles (la más favorable al cliente); empate final por `id`. Las piezas que una promoción no consumió quedan disponibles para la siguiente. `combinable` se conserva en el catálogo pero **no se usa en 3B** (apilar dos promociones sobre la misma pieza queda fuera). El descuento manual sí se suma siempre a las promociones.
- `remove_promotion(p_org, p_branch, p_order, p_expected_version, p_promotion, p_reason, p_authorization default null)` (`order.manage` más `promotion.remove` o comprobante): inserta la fila `promotion_removed` y recalcula. `conflict` si esa promoción no está aplicada en la cuenta. Devuelve `{version, subtotal_cents, tax_cents, total_cents, discount_cents}`.

### 2.3 Descuento manual

- `apply_discount(p_org, p_branch, p_order, p_expected_version, p_kind, p_value, p_reason, p_authorization default null)` (`order.manage` más `discount.apply` o comprobante). `p_kind` es `'percent'` (`p_value` en puntos base, 1 a 10000) o `'amount'` (`p_value` en centavos, mayor que 0). Por cuenta, uno a la vez: aplicar otro reemplaza al anterior. `invalid` si la base es 0 o el monto fijo supera la base; motivo obligatorio (1 a 200). El importe efectivo se calcula con la cuenta ya bloqueada y es el que debe traer el comprobante: la pantalla se lo muestra al gerente con la misma fórmula (`discountAmount` en `payments.ts`, solo para mostrar) y la base lo verifica; si no coincide, `forbidden`. Devuelve lo mismo que `remove_promotion`.
- `remove_discount(p_org, p_branch, p_order, p_expected_version)` (`order.manage`): quitar un descuento no requiere autorización. `conflict` si no hay.
- Una cortesía es un descuento de 100 %: la cuenta queda en $0.00 y se cierra con `pay_order` sin pagos, con folio.

### 2.4 Cobro

`pay_order(p_org, p_branch, p_order, p_expected_version, p_payments jsonb, p_request_id uuid)` (permiso nuevo `payment.take`). **Cobra y cierra la cuenta en una sola transacción: no existe el pago parcial guardado.** El pago dividido se arma en la pantalla y se confirma una sola vez con todos sus pagos.

- `p_payments`: arreglo de 1 a 20 objetos `{method, amount_cents, tip_cents, received_cents, reference}` (vacío solo si el total es 0). Reglas por pago, las de 1.2. **La suma de `amount_cents` debe ser exactamente `orders.total_cents`**; si no, `invalid`. Pagar de más solo existe en efectivo y sale como cambio; con terminal o transferencia lo que exceda del importe es propina y se manda como `tip_cents`.
- Pasos: valida la entrada; toma el turno `for share` y la cuenta `for update`; **idempotencia:** si la cuenta ya está `closed` y su `payment_request_id` es `p_request_id`, devuelve el mismo resultado sin escribir (doble clic o reintento de red), aunque su turno ya se haya cerrado; un `p_request_id` ya usado en otra cuenta, `conflict`; cerrada con otro identificador o cancelada, `conflict`; versión distinta, `stale`; sin líneas activas, `conflict` (se cancela, no se cobra). Después: envía a cocina las líneas activas pendientes con la ronda siguiente (igual que `send_to_kitchen`, porque una venta cerrada ya no se puede enviar), inserta los pagos con el turno de la cuenta, toma el folio y pasa la cuenta a `closed` con `folio`, `closed_at`, `closed_by`, `tip_cents`, `payment_request_id` y versión + 1.
- **Folio:** `insert into folio_counters ... on conflict (org_id, branch_id) do update set last_folio = last_folio + 1 returning last_folio`, dentro de la misma transacción: consecutivo por sucursal, desde 1, sin duplicados (el candado de la fila serializa los cobros de la sucursal) y sin huecos (si el cobro falla, el contador se deshace con él). Las cuentas canceladas no consumen folio; una venta reembolsada conserva el suyo.
- **Invariante en la base:** `orders_guard` solo permite `open → closed` si los pagos de la cuenta suman su `total_cents`, hay folio, `tip_cents` es la suma de las propinas de esos pagos y no cambia ningún importe de la venta (`gross_cents`, `discount_cents`, `subtotal_cents`, `tax_cents`, `total_cents`) en esa misma actualización. `payments_guard` rechaza pagos sobre cuentas que no estén `open`.
- Devuelve `{order_id, folio, version, total_cents, tip_cents, change_cents, sent_round, closed_at}`.
- Tras pagar: la mesa queda libre (ya no hay cuenta abierta en ella), y la cuenta, sus líneas, opciones, ajustes y pagos no se modifican nunca; cualquier corrección es un reembolso.

`set_order_customer(p_org, p_branch, p_order, p_expected_version, p_customer_name)` (`order.manage`): fija o borra el nombre del cliente de una cuenta abierta (mesa o para llevar). Es el "campo opcional de cliente" de este bloque; `orders.customer_id` sigue reservado para la tabla de clientes de la Fase 3.

### 2.5 Reembolsos de ventas cobradas

`refund_order(p_org, p_branch, p_order, p_amount_cents, p_tip_cents, p_method, p_reason, p_request_id uuid, p_authorization default null)` (`payment.take` más `sale.refund` o comprobante).

- Parcial o total, **por monto**. `p_amount_cents` no puede superar `total_cents −` lo ya reembolsado y `p_tip_cents` no puede superar `tip_cents −` la propina ya reembolsada; si supera (por ejemplo por otro reembolso simultáneo), `conflict`. Importes negativos o ambos en 0, `invalid`. El método de devolución es libre (se puede devolver en efectivo lo cobrado con terminal).
- Exige turno abierto en la sucursal (`no_open_shift`); el reembolso se registra en **ese** turno aunque la venta sea de uno anterior, y resta de su esperado. Solo sobre cuentas `closed` (otra, `conflict`).
- Bloqueo: turno abierto `for share`, luego la cuenta `for update` (bloquear una venta cerrada no la modifica) y suma de reembolsos previos. Idempotente por `p_request_id`: repetirlo devuelve el mismo reembolso.
- `tax_cents` del reembolso: proporcional (`amount × tax_cents / total_cents`, mitades hacia arriba); el reembolso que completa el total se lleva el residuo, de modo que una venta reembolsada entera devuelve exactamente su impuesto.
- La venta no cambia de estado (sigue `closed`, inmutable). "Reembolsada parcial o totalmente" se deriva de `refunds`. Una "cancelación de venta cobrada" es un reembolso total (importe y propina restantes), que la pantalla ofrece con un botón.
- Devuelve `{refund_id, order_id, refunded_cents, refunded_tip_cents, remaining_cents}`.

### 2.6 Propinas y su reparto

- La propina se captura por pago (`payments.tip_cents`); `orders.tip_cents` es su suma. No entra en `total_cents` ni en el impuesto.
- Configuración (permiso `settings.manage`, por defecto solo el dueño):
  - `set_tip_config(p_org, p_mode, p_areas jsonb)`: guarda en una transacción el modo y la lista completa de áreas `{id|null, name, share_bps, active}`. Con `'staff'` exige al menos un área activa y que las activas sumen 10000. Un área usada no se borra, se desactiva.
  - `set_member_tip_area(p_org, p_membership, p_area)`: asigna (o quita, con null) el área de un empleado.
- Reparto, al cerrar el turno: propinas del turno = propinas de sus pagos − propinas reembolsadas en él (mínimo 0). Con `business` no se reparte: solo se guarda `shifts.tips_cents`. Con `staff`: el total se divide entre las áreas activas con `_prorate` según `share_bps`; dentro de cada área, a partes iguales (`_prorate` con pesos iguales, orden por nombre) entre los empleados de esa área **marcados como presentes en el corte**; un área sin presentes (por ejemplo cocina sin usuarios en el sistema) queda como una sola fila sin empleado, para que el dueño la entregue en bloque. Todo se congela en `shift_tip_shares`.
- Pagar las propinas en efectivo a los empleados se registra, como hoy, con una salida de efectivo (`add_cash_movement`).

### 2.7 Corte de turno con cobros

- `_shift_totals(p_org, p_shift)` (interna) calcula por forma de pago: ventas (`amount_cents`), propinas, reembolsos y esperado. Efectivo esperado = fondo + entradas − salidas + pagos en efectivo (`amount + tip`, que es lo que queda en el cajón tras dar el cambio) − reembolsos en efectivo. Terminal y transferencia esperados = pagos (`amount + tip`) − reembolsos de ese método.
- `get_shift_summary(p_org, p_branch, p_shift)` (`shift.manage`): devuelve esos totales para el pre-corte en pantalla, de una sola lectura consistente.
- `close_shift(p_org, p_branch, p_shift, p_counted_cash_cents, p_counted_card_cents, p_counted_transfer_cents, p_note, p_tip_members uuid[])`: se borra la firma del 3A y se crea esta. Mismas reglas (candado `for update` del turno, `open_orders` si quedan cuentas abiertas, tope de 100,000,000 centavos por importe contado, todo en `bigint`). Guarda esperado, contado y diferencia por cada forma de pago, `tips_cents` y el reparto. `p_tip_members` son las membresías activas del negocio presentes en el turno (`invalid` si alguna no lo es); se ignora con `business`.

## 3. Permisos

- **Nuevo:** `payment.take` (cobrar y registrar reembolsos). Por defecto: dueño, gerente y cajero; el mesero no cobra (el dueño puede dárselo).
- **Ya existentes, ahora con uso:** `discount.apply`, `promotion.remove`, `sale.refund` (dueño y gerente; cajero y mesero piden PIN de gerente), `sale.cancel` (sin cambios), `settings.manage` (configurar propinas), `shift.manage` (corte), `order.manage` (cliente, quitar descuento).
- **Siembra:** la migración inserta `payment.take` en `permissions`, redefine `seed_role_permissions` (el cajero recibe `order.manage`, `shift.manage` y `payment.take`; el gerente lo recibe por la regla "todo menos `settings.manage`") y hace el relleno explícito, una sola vez y con `on conflict do nothing`, para dueño, gerente y cajero de los negocios existentes. Las pruebas con conteos exactos de permisos se actualizan a los nuevos valores, sin aflojarlas.

## 4. Pantallas y capa de aplicación

- **Capa TypeScript** (`src/lib/orders/`): `service.ts` gana `payOrder`, `applyDiscount`, `removeDiscount`, `removePromotion`, `setOrderCustomer`, `refundOrder`, `getShiftSummary`, la nueva `closeShift`, y las lecturas `getSale` (cuenta cerrada con líneas, ajustes, pagos y reembolsos), `listShiftSales` y `findSaleByFolio` (búsqueda por folio en la sucursal de la caja); `getOrder` devuelve además los ajustes y los importes nuevos. Mismo patrón: `OrderResult`, `mapRpcError`, lecturas con `readAll` filtradas por negocio y sucursal de la caja. Módulo puro nuevo `payments.ts`, probado: `splitEqual(total, n)` (partes iguales; los centavos del residuo van a las primeras partes: $100.00 entre 3 = 33.34, 33.33, 33.33), `remaining(total, pagos)`, `cashChange(importe, propina, recibido)`, `tipFromPercent(importe, porcentaje)`, `discountAmount(base, tipo, valor)` (la fórmula de 1.3, solo para mostrar el importe al gerente) y `validateDraft`. Propinas: `src/lib/orders/tips.ts` con `setTipConfig` y `setMemberTipArea`.
- **Acciones de servidor** (`src/app/caja/checkout-actions.ts` y `src/app/settings/tips/actions.ts`): revalidan toda entrada, toman negocio y sucursal de la sesión y de la caja vinculada, y nunca calculan importes: la base es la autoridad. `authorizeWithManagerPin` acepta `reason` y `amountCents` y los pasa a `pin_authorize`.
- **Cuenta** (`/caja/cuenta/[id]`): muestra cada promoción aplicada como renglón propio ("3x2 en pambazos tradicionales −$50.00", con "Quitar" bajo permiso o PIN), el descuento manual (aplicar por porcentaje o monto con motivo; quitar), el nombre del cliente editable y el botón "Cobrar" (solo con `payment.take`).
- **Cobro** (`/caja/cuenta/[id]/cobrar`): total a pagar; modo "un solo pago", "dividir por monto" (cada pago con su importe; el último propone lo que falta) o "partes iguales" (número de partes, con `splitEqual`); por cada pago: forma, propina (botones 10 %, 15 %, 20 % o importe), y en efectivo lo recibido con el cambio calculado en vivo. Un solo botón "Confirmar cobro" manda todo con un `request_id` generado al abrir la pantalla; el botón se desactiva al enviar. El borrador vive en `sessionStorage` atado a cuenta y versión, para sobrevivir a una recarga; si la cuenta cambió (`stale`) se descarta y se avisa.
- **Recibo en pantalla** (`/caja/venta/[id]`): folio, fecha y hora local, mesa o para llevar, cliente, líneas con opciones, promociones y descuento, subtotal, IVA, total, pagos con propina y cambio, y reembolsos. Sin impresión. Desde aquí, "Reembolsar" (monto o total, forma de devolución, motivo, PIN de gerente si falta `sale.refund`).
- **Ventas del turno** (`/caja/ventas`): lista de ventas cerradas del turno abierto y búsqueda por folio para llegar a ventas de turnos anteriores.
- **Turno** (`/caja/turno`): pre-corte con ventas, propinas, reembolsos y esperado por forma de pago; el corte pide lo contado en efectivo, terminal y transferencia, la lista de presentes para el reparto (solo con modo `staff`; todos marcados por defecto) y confirma mostrando la diferencia por forma de pago y el reparto de propinas.
- **Propinas** (`/settings/tips`, con `settings.manage`): modo, áreas con porcentaje (la pantalla muestra la suma y no deja guardar si no da 100 %) y área de cada empleado.
- **Sin cambios de reglas:** es/en con las mismas llaves, tema claro y oscuro, responsivo desde 375 px con botones de 44 px, sin `revalidatePath` en acciones de cuenta, y **ninguna acción nueva de sondeo** (el cobro se protege con la versión, no consultando).

## 5. Pruebas, datos de prueba y recorrido

- **Base de datos (lo más importante):**
  - Promociones: 3x2 y 3x$100 con los ejemplos de Mary Kekas; piezas en varias líneas y con `qty > 1`; extras que no entran; grupo incompleto; `n_for_price` que no sube el precio; vigencia por día, horario y fechas en la zona de la sucursal (línea agregada a las 23:59 y a las 00:00); prioridad y más favorable; promoción quitada; reaparece o desaparece al agregar, quitar y anular líneas.
  - Descuento e IVA: porcentaje y monto, mitades hacia arriba, reparto con residuo, suma de partes exacta, `Σ tax` de líneas = impuesto de la cuenta, dos tasas en la misma cuenta, descuento de 100 %.
  - Cobro: permisos; suma distinta del total rechazada; efectivo con cambio; propina por pago; 20 pagos; total 0 sin pagos; `stale`; doble llamada con el mismo `request_id` devuelve el mismo folio y no duplica pagos; dos llamadas simultáneas con distinto `request_id` (una gana, la otra `conflict`); líneas pendientes enviadas al cobrar; cuenta, líneas, ajustes y pagos inmutables tras cerrar (también para `service_role`).
  - Folio: 20 cobros concurrentes en una sucursal dan 1 a 20 sin huecos ni duplicados; un cobro fallido no consume folio; dos sucursales llevan series independientes.
  - Comprobantes: motivo distinto, importe distinto, versión distinta, otro sujeto u otro permiso se rechazan sin gastar el comprobante; `void_item` y `cancel_order` con motivo distinto del autorizado, rechazados.
  - Reembolsos: parcial, total, exceso (`conflict`), dos simultáneos que juntos exceden, idempotencia, sin turno abierto, venta de un turno anterior, impuesto proporcional con residuo.
  - Corte: esperado por forma de pago con pagos, propinas, movimientos y reembolsos; diferencia por método; reparto de propinas (modo `business`, modo `staff`, área sin presentes, residuo de centavos, suma exacta); cuentas abiertas rechazadas.
  - Sucursal: una cuenta o turno de otra sucursal del mismo negocio responde `not_found` en todas las funciones nuevas. Aislamiento entre negocios.
- **Compuerta del Bloque 1:** las tablas nuevas entran por descubrimiento, con fila de siembra en `seedOrgData`, entradas en `PROBE_ROWS` y `OWN_ROW_CLEANUP`, y en `IMMUTABLE_TABLES` (`payments`, `refunds`, `order_adjustments`, `shift_tip_shares`, `folio_counters`); toda escritura directa debe fallar con 42501. `AUTHENTICATED_FUNCTIONS` gana `pay_order`, `apply_discount`, `remove_discount`, `remove_promotion`, `set_order_customer`, `refund_order`, `get_shift_summary`, `set_tip_config` y `set_member_tip_area`; las internas (`_prorate`, `_shift_totals`, `_consume_subject_authorization`) quedan solo para `service_role`.
- **Lógica pura:** `payments.ts` (partes iguales, residuo, cambio, propina por porcentaje, validación del borrador) y el estado del cobro.
- **Datos de prueba:** `npm run seed:marykekas` agrega la configuración de propinas de ejemplo (modo `staff`: Servicio 60 %, Cocina 30 %, Caja 10 %). Las promociones ya existen; para el recorrido se editan sus días en el Catálogo para incluir el día de la prueba.
- **Recorrido manual** (`docs/RECORRIDO_BLOQUE_3B.md`) con el caso de la sección 0 más: pago único en efectivo, tres partes iguales de $100.00, dividir por monto, cortesía, doble clic en "Confirmar cobro", reembolso con PIN, corte con diferencia por forma de pago, mesero sin botón de cobrar, inglés, 375 px y 768 px, y un negocio nuevo que no ve nada. Cierre como en el 3A: revisión final de la rama, `PROJECT_CONTEXT.md`, `docs/PRE_PRODUCCION.md` y bitácora.
- **Migraciones:** 0023 permiso, zona horaria y propinas (configuración); 0024 comprobante con motivo e importe; 0025 ajustes, descuento manual, IVA con descuento y cliente; 0026 promociones automáticas; 0027 pagos, folio y `pay_order`; 0028 reembolsos; 0029 corte con cobros y reparto.

## 6. Riesgos, diferidos y requisitos heredados

- **Sucursal:** las funciones nuevas y `close_shift` ya verifican `p_branch`. Siguen sin hacerlo `add_cash_movement`, `add_item`, `update_item`, `remove_item`, `send_to_kitchen`, `void_item` y `cancel_order` (requisito previo a multi-sucursal, ya anotado).
- **Folio multi-sucursal:** el número es por sucursal y se repite entre sucursales; la serie o prefijo que las distinga se define con multi-sucursal y CFDI. La unicidad en la base ya incluye la sucursal.
- **Concurrencia:** los cobros de una sucursal se serializan un instante en la fila del contador de folio; suficiente para una caja y varias tabletas. El orden turno, cuenta, folio evita interbloqueos; `close_shift` nunca bloquea cuentas.
- **Cobro atómico:** si el navegador se cierra a mitad de un pago dividido no queda nada registrado (el borrador se recupera de `sessionStorage` en la misma pestaña). El cajero puede haber pasado ya una tarjeta: el sistema no lo sabe porque no hay integración bancaria.
- **Promociones evaluadas en SQL:** no hay réplica en TypeScript; la pantalla solo muestra lo que la base calculó. Una promoción editada en el catálogo afecta a las cuentas abiertas en su siguiente cambio, nunca a las cerradas. Una opción movida de sección en el catálogo cambia qué líneas abiertas califican.
- **Reembolso por monto:** no devuelve productos ni inventario y prorratea el IVA; la devolución por producto llega con inventario o CFDI. No se valida que haya efectivo suficiente en el cajón.
- **Propinas:** "presentes en el turno" lo marca el cajero a mano hasta que exista el reloj checador; el reparto por atención individual (propina de cada mesero) no se construye.
- **Heredados que no cambian:** comprobante no canjeado legible con `staff.manage`; selección de negocio para usuarios en varios negocios (`orgId` opcional en acciones); crecimiento de `access_log`; sondeo de tres acciones; sin pruebas de componentes; nombre del grupo y posición de opciones sin copia en la línea (lo decidirá Impresión); `combinable` sin uso.
- **Resueltos por este bloque en `docs/PRE_PRODUCCION.md`:** motivo de anulación atado en la base; folio e inmutabilidad de ventas; promociones aplicadas; días ISO y zona horaria; semántica de `priority`.

## 7. Decisiones cerradas (2026-11-12)

Luis respondió a las seis preguntas abiertas con "todo como recomiendas". Quedan como decisión y no se reabren en este bloque:

1. **Cobro en una sola confirmación.** No se guardan pagos parciales: el pago dividido se arma en pantalla y se confirma completo (sección 2.4). Que un comensal pague y se vaya mientras la mesa sigue pidiendo es dividir la cuenta por productos (bloque posterior).
2. **Descuento manual por cuenta,** uno a la vez, por porcentaje o monto, siempre con `discount.apply` o PIN de gerente y con motivo; la cortesía es 100 % (sección 2.3). El descuento por línea queda fuera.
3. **Los extras no entran en la promoción.** La promoción cubre la pieza con su guisado; guisado extra y complementos se cobran completos. La promoción vale según el día y la hora en que se pidió cada producto, no según cuándo se paga (sección 2.2).
4. **Se puede reembolsar una venta de un turno ya cerrado,** sin límite de días, siempre con `sale.refund` o PIN de gerente; el dinero sale del turno abierto en ese momento y aparece en su corte. La venta original no se toca (sección 2.5).
5. **La propina de un área se reparte a partes iguales** entre los empleados de esa área que el cajero marca como presentes al hacer el corte; un área sin presentes queda como un solo importe (sección 2.6). Que cada mesero conserve la propina de sus cuentas no se construye.
6. **El corte pide contar también terminal y transferencia** y guarda la diferencia de cada forma de pago (sección 2.7).
