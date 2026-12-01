# Clientes y sellos: Etapa 1 (sellos) y Etapa 2 (canje en caja)

Especificación: `docs/superpowers/specs/2026-11-30-clientes-recompensas-design.md` (sección 5, E1 y E2). Planes: `docs/superpowers/plans/2026-11-30-clientes-etapa-1.md` y `docs/superpowers/plans/2026-12-01-clientes-etapa-2-canje.md`. Migraciones **0058** (`supabase/migrations/0058_customers_loyalty.sql`) y **0059** (`supabase/migrations/0059_loyalty_redeem.sql`). Aviso de privacidad (borrador): `docs/AVISO_PRIVACIDAD_CLIENTES.md`. Pasos de prueba: `docs/RECORRIDO_CLIENTES.md`.

## Qué hace la Etapa 1

Tarjeta de sellos del tipo "junta N y lleva una pieza gratis":

- La caja **identifica al cliente por teléfono**, lo registra si es nuevo (con la constancia del aviso de privacidad) y lo **liga a la cuenta abierta**.
- Al **cobrar**, la cuenta suma sellos al cliente según el programa que configura el dueño. Nunca antes de cobrar.
- Un **reembolso total** revierte los sellos que ganó esa venta. Un reembolso parcial no toca sellos.
- El **recibo** trae la línea "Sellos: 7/10" (y "Premio disponible" al juntar los requeridos).
- El dueño o gerente ve la **lista de clientes**, la **ficha** con su historial de sellos y compras, y **configura el programa**.

## Qué añade la Etapa 2 (migración 0059)

- **Canje en caja**: en la cuenta, el cajero pulsa **Canjear premio** en la línea de la pieza que se regala. Queda en la cuenta como "Recompensa: Pambazo −$70.00" y se ve en la cuenta impresa, el cobro y el recibo.
- **Al cobrar** se descuentan los sellos del canje (si algo falla, el cobro **no** se hace: falla cerrada). Los sellos que gana la venta se siguen sumando como en la Etapa 1.
- **Reembolso total** devuelve los sellos canjeados (movimiento "Canje devuelto") además de revertir los ganados.
- **Reportes**: el resumen separa las recompensas de las promociones y del descuento manual; "Por empleado" muestra "Canjes: N · $X" de quien canjeó; el CSV de cuentas trae la columna **Recompensas**.
- El canje manual del piloto (descuento con PIN + ajuste −(N+1)) **ya no se usa**: queda solo como corrección (ver más abajo).

## Configurar el programa (`/clientes/programa`)

En el menú: **Clientes → Programa de sellos**. Solo la ve un dueño o gerente **con sesión de correo** y permiso `customer.manage`.

| Campo | Qué es | Por omisión |
|---|---|---|
| **Programa encendido** | Interruptor general. Apagado, la caja no ofrece buscar clientes en cuentas sin cliente y no se suman sellos. Los sellos ya ganados se conservan. | Apagado |
| **Sellos para un premio** | Cuántos sellos junta el cliente para una pieza gratis (1 a 100). | 10 |
| **Tope de precio de la pieza gratis** | En pesos. Si la pieza cuesta más, el cliente paga la diferencia. Vacío = sin tope. Se copia al canje: cambiarlo después no altera un canje ya hecho. | Sin tope |
| **Máximo de premios por cuenta** | Cuántas piezas gratis caben en una sola cuenta (1 a 10). | 1 |
| **Máximo de sellos por venta** | Tope de sellos que puede sumar una sola cuenta (1 a 100). Evita que un pedido grande llene la tarjeta. | 10 |
| **Vigencia de los sellos (días)** | Se guarda y se anuncia en el aviso, pero **el vencimiento automático llega con la Etapa 4**. Vacío = no vencen. | Sin vencimiento |
| **Qué suma sellos** | Productos o categorías: **cada pieza pagada** de ellos suma un sello. Obligatorio para encender el programa. Por categoría cuenta la categoría vigente del producto al cobrar. | Nada |
| **Qué se regala** | Productos o categorías que se pueden dar gratis. Puede ser distinto de lo que suma. Solo esas líneas muestran **Canjear premio**. | Nada |
| **Las piezas con promoción suman sellos** | Si se apaga, las líneas de un producto que recibió una promoción (3x2, 3x$100) en esa cuenta no suman. Es una aproximación por producto: la promoción no guarda qué piezas exactas tocó. | Sí |
| **La pieza gratis también suma sello** | Encendido, la pieza regalada suma su sello al cobrar; apagado no. | No |
| **Los sellos de la venta en curso sirven para canjear en esa misma venta** | **Deshabilitado** en esta versión ("Por ahora los sellos de la venta en curso no sirven para canjear en ella."): honrarlo permitiría saldos negativos. | No |

Reglas que conviene saber:

- Los sellos se calculan con el programa **vigente al cobrar**. Cambiar los productos que suman o apagar el programa después **no cambia** los sellos ya ganados.
- Una línea anulada no suma. Una venta sin cliente ligado no suma.
- El saldo puede quedar **negativo** solo por reversas o ajustes; en pantalla se muestra 0.
- Sin configuración guardada, el programa está apagado con los valores por omisión de la tabla.

## Lista y ficha de clientes (`/clientes`)

- **Lista**: búsqueda por nombre o por al menos 4 cifras del teléfono, 50 por página, ordenada por última visita. Columnas: nombre, teléfono completo, sellos, última visita e insignia "Personal".
- **Ficha** (`/clientes/<id>`): teléfono, sellos, constancia del aviso (fecha y versión), alta y última visita; **Datos del cliente** (nombre de pila y la marca "Es del personal del negocio"); **Ajustar sellos** (el dueño o gerente no necesita PIN); **Historial de sellos** (Ganados, Revertidos, Ajuste, Canje, Canje devuelto; con folio, motivo, quién y quién autorizó) y **Compras** cobradas. Abrir una ficha queda en la bitácora (`customer_viewed`).
- Marcar a alguien como **personal** no le quita sellos: sirve para revisar abusos.

## Cómo opera el cajero (cuenta abierta)

El panel **Cliente frecuente** aparece en la cuenta abierta (junto al nombre de la cuenta) cuando el programa está encendido o la cuenta ya tiene cliente. Lo usan cajero y mesero (`order.manage`).

1. **Buscar**: un solo campo de teléfono; Enter busca. Se acepta como lo diga el cliente: `998 123 4567`, `+52 1 998 123 4567`, `044 998 123 4567`, `52 998 123 4567`… todos son el mismo cliente.
2. **Encontrado**: muestra nombre de pila, `••••4567` (nunca el teléfono completo), "Sellos 7/10", "Premio disponible" si ya juntó, "Personal" si está marcado. **Ligar a la cuenta**.
3. **No encontrado**: **Registrar a este cliente**, con nombre de pila opcional y la casilla obligatoria **"El cliente conoce el aviso de privacidad"** (sin ella no se habilita Registrar). Al registrarse queda ligado. Si el teléfono ya existía, dice "Ese teléfono ya está registrado: búscalo".
4. **Ligado**: resumen con "Disponibles para canjear: N" (saldo menos lo ya reservado en cuentas abiertas; nunca negativo), **Quitar** (desliga, conserva el nombre de la cuenta) y **Ajustar sellos** (motivo y ± sellos). Sin permiso `loyalty.adjust`, el ajuste pide **PIN de gerente** (el gerente ve cliente, sellos y motivo). Con un canje en la cuenta, **Quitar** queda deshabilitado con "Quita el canje para cambiar de cliente."
5. En **Cobrar** se ve "Cliente: Ana ••••4567 · Sellos 7/10", sin acciones. Al cobrar se suman los sellos (y se descuentan los del canje) y el recibo trae "Sellos: X/N" con el saldo ya actualizado.

Límites contra abuso: cada empleado puede fallar **20 búsquedas** (o altas de teléfonos ya registrados) en 10 minutos, o hacer 120 en total; luego ve "Demasiadas búsquedas; espera unos minutos". Cajero y mesero **no pueden listar clientes** ni ver teléfonos completos.

## Canjear un premio en la caja (Etapa 2)

Cuando el cliente junta los sellos:

1. Con el cliente ligado a la cuenta, agregar la pieza que se regala **a precio normal**, con su guisado.
2. En la línea aparece **Canjear premio** con el importe ("Gratis −$70.00"). Solo aparece si el producto (o su categoría) está en "Qué se regala", si al cliente le alcanzan los sellos **disponibles**, si la cuenta no llegó al máximo de premios y si canjear esa pieza **baja** el total de la cuenta.
3. **Con permiso `reward.redeem`** (dueño, gerente y cajero): confirma "¿Regalar 1 Pambazo? Usa 10 sellos" → **Regalar**.
   **Sin el permiso** (mesero): pide **Motivo del canje** → **Pedir autorización** → el gerente o dueño ve la pieza, el importe, los sellos, la mesa y el motivo, y teclea su **PIN de autorización**. El comprobante queda atado a la cuenta, su versión, el motivo y el importe, y se usa una sola vez.
4. La cuenta muestra "Recompensa: Pambazo −$70.00" con **Quitar canje** (cualquiera con `order.manage` puede quitarlo; los sellos vuelven a quedar disponibles).
5. Cobrar. Al cobrar se descuentan los sellos; el recibo trae "Recompensa: Pambazo −$70.00" y "Sellos: X/N" ya descontados.

Reglas del canje:

- **Qué se regala**: la pieza a su precio base más las opciones de grupos **obligatorios** (el guisado). Los **extras** (grupos opcionales) se cobran. Con **tope**, se regala hasta el tope y el cliente paga la diferencia.
- **Antes de las promociones**: la pieza regalada sale primero; las promociones (3x2…) se calculan con las piezas que quedan, y el descuento manual se calcula sobre lo que queda después de ambos.
- **Canjear nunca hace pagar más**: un canje solo vale si el total de la cuenta queda **por debajo** del que tendría sin canjear. Si no ahorraría nada (3 pambazos en 3x2: la promoción ya regala uno) o subiría el total (tope bajo que saca la pieza de un 3x$100), **Canjear premio** no aparece en esa línea y, si se intenta, se rechaza sin gastar sellos. La regla se revisa en **cada** cambio posterior de la cuenta (agregar o quitar piezas, cambiar cantidades, quitar promociones): si un canje deja de ahorrar, pasa a "sin efecto" ($0, se cobra lo mismo que sin canje y **no** descuenta sellos al cobrar); si la cuenta vuelve a cambiar y el canje vuelve a ahorrar, recupera su importe solo. Mientras está "sin efecto" sigue **reservando** sus sellos y ocupando el cupo de premios de la cuenta (así puede volver a valer sin dejar al cliente en negativo): para liberarlos, **Quitar canje**.
- **Reserva**: mientras la cuenta está abierta, los sellos del canje quedan **reservados**: el mismo cliente en otra cuenta no ve el botón si ya no le alcanzan. Dos cajas a la vez con saldo para un solo premio: solo una gana.
- **Lo copiado al canjear manda**: si el dueño cambia los sellos requeridos, el tope o apaga el programa después de canjear, la cuenta se cobra con lo copiado.
- **Si la pieza cambia**: cambiar el guisado ajusta el importe; anular o quitar la línea deja el canje "sin efecto" ($0, no descuenta sellos al cobrar). Una cuenta solo con la pieza gratis se cobra en **$0** sin pagos y con folio.
- **No se cambia de cliente** con un canje en la cuenta (la base lo rechaza aunque se intente por fuera de la pantalla).
- **Los sellos de la venta en curso no sirven para canjear en ella.**
- La bitácora registra `reward_redeemed` / `reward_removed` con el id del canje, nunca el teléfono.

### Corrección manual (solo si algo salió mal)

**Ajustar sellos** (cuenta o ficha) sigue disponible para corregir: por ejemplo, un canje que se hizo a mano con descuento manual antes de tener la Etapa 2, o una venta de **$0** (solo la pieza gratis) que hay que deshacer: un reembolso por monto no aplica a una venta de $0, así que los sellos se devuelven con un ajuste (+N, motivo "Canje devuelto").

## Reconciliación

La suma y la reversa de sellos (también la devolución del canje en un reembolso total) **nunca frenan el cobro ni el reembolso**; la única excepción es el **descuento de los sellos de un canje al cobrar**, que si falla impide el cobro (la cuenta sigue abierta y se puede reintentar o quitar el canje): si algo falla (programa roto, base ocupada…), la venta se cobra igual y la falla se anota en `loyalty_failures`. En `/clientes/programa` aparece entonces el aviso "N ventas no sumaron o no revirtieron sus sellos" con el botón **Reconciliar**, que inserta lo que faltó **sin duplicar** (se puede pulsar varias veces) y limpia el aviso. La reconciliación usa el programa vigente en el momento de reconciliar.

## Permisos

| Permiso | Quién lo tiene | Para qué |
|---|---|---|
| `customer.manage` | Dueño y gerente, **solo con sesión de correo** (la base impide darlo a cajero, mesero o cocina; una cuenta de PIN no lee nada aunque lo tenga) | Lista, ficha, configurar el programa, reconciliar |
| `loyalty.adjust` | Dueño y gerente | Ajustar sellos sin pedir PIN; los demás piden PIN de gerente |
| `reward.redeem` | Dueño, gerente y cajero (no mesero) | Canjear premio sin pedir PIN; los demás (con `order.manage`) piden PIN de gerente y motivo |

Los negocios que ya existían reciben estos permisos al aplicar la migración (relleno idempotente).

## Privacidad

- El cliente es: teléfono (E.164), nombre de pila opcional y la constancia de consentimiento (fecha, versión del aviso, quién lo registró). Nada más.
- El teléfono **nunca** va a la bitácora (`access_log` guarda el id del cliente o nada), reportes, CSV, recibo ni a las respuestas de la caja (solo los últimos 4 dígitos).
- **No registrar clientes reales sin el aviso revisado** y el cartel en caja (`docs/PRE_PRODUCCION.md`). La versión del aviso que guarda cada cliente es `CUSTOMER_NOTICE_VERSION` (`src/lib/customers/notice.ts`, hoy `2026-11-30`).
- No se borra a un cliente: se anonimiza (la herramienta llega con la Etapa 4; mientras, solicitudes ARCO a mano).

## Despliegue

Las migraciones **0058** y **0059** **no están aplicadas en producción**. Se aplican **solo con autorización explícita de Luis**, **después de revisar el aviso de privacidad**, **fuera de horario** y con respaldo previo, en orden (0058 y luego 0059). Son compatibles con la app actual (base primero, luego interfaz). Sin migración de bajada: se corrige hacia adelante o con el interruptor del programa.

## Límites (Etapas 1 y 2)

- Sin tarjeta QR ni lector (Etapa 3), sin exportar/anonimizar ni vencimiento automático (Etapa 4).
- "Los sellos de la venta en curso sirven para canjear" está deshabilitado.
- Con "piezas con promoción no suman", la exclusión es por producto (aproximación).
- Una venta de $0 (solo la pieza gratis) no se reembolsa por monto: los sellos se devuelven con un ajuste.
- El reembolso total no devuelve los sellos de un canje **manual** hecho con descuento + ajuste (solo los de un canje en caja).
- Programa por negocio (no por sucursal).
