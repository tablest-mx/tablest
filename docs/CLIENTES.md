# Clientes y sellos: Etapa 1 (sin tocar el dinero)

Especificación: `docs/superpowers/specs/2026-11-30-clientes-recompensas-design.md` (sección 5, E1). Plan: `docs/superpowers/plans/2026-11-30-clientes-etapa-1.md`. Migración **0058** (`supabase/migrations/0058_customers_loyalty.sql`). Aviso de privacidad (borrador): `docs/AVISO_PRIVACIDAD_CLIENTES.md`. Pasos de prueba: `docs/RECORRIDO_CLIENTES.md`.

## Qué hace la Etapa 1

Tarjeta de sellos del tipo "junta N y lleva una pieza gratis":

- La caja **identifica al cliente por teléfono**, lo registra si es nuevo (con la constancia del aviso de privacidad) y lo **liga a la cuenta abierta**.
- Al **cobrar**, la cuenta suma sellos al cliente según el programa que configura el dueño. Nunca antes de cobrar.
- Un **reembolso total** revierte los sellos que ganó esa venta. Un reembolso parcial no toca sellos.
- El **recibo** trae la línea "Sellos: 7/10" (y "Premio disponible" al juntar los requeridos).
- El dueño o gerente ve la **lista de clientes**, la **ficha** con su historial de sellos y compras, y **configura el programa**.

**No hay canje en caja todavía** (llega en la Etapa 2, migración 0059). En el piloto el canje es manual: ver "Canje manual del piloto" abajo.

## Configurar el programa (`/clientes/programa`)

En el menú: **Clientes → Programa de sellos**. Solo la ve un dueño o gerente **con sesión de correo** y permiso `customer.manage`.

| Campo | Qué es | Por omisión |
|---|---|---|
| **Programa encendido** | Interruptor general. Apagado, la caja no ofrece buscar clientes en cuentas sin cliente y no se suman sellos. Los sellos ya ganados se conservan. | Apagado |
| **Sellos para un premio** | Cuántos sellos junta el cliente para una pieza gratis (1 a 100). | 10 |
| **Tope de precio de la pieza gratis** | En pesos. Si la pieza cuesta más, el cliente paga la diferencia. Vacío = sin tope. (Se aplica en el canje de la Etapa 2.) | Sin tope |
| **Máximo de premios por cuenta** | Cuántas piezas gratis caben en una sola cuenta (1 a 10). (Etapa 2.) | 1 |
| **Máximo de sellos por venta** | Tope de sellos que puede sumar una sola cuenta (1 a 100). Evita que un pedido grande llene la tarjeta. | 10 |
| **Vigencia de los sellos (días)** | Se guarda y se anuncia en el aviso, pero **el vencimiento automático llega con la Etapa 4**. Vacío = no vencen. | Sin vencimiento |
| **Qué suma sellos** | Productos o categorías: **cada pieza pagada** de ellos suma un sello. Obligatorio para encender el programa. Por categoría cuenta la categoría vigente del producto al cobrar. | Nada |
| **Qué se regala** | Productos o categorías que se pueden dar gratis. Puede ser distinto de lo que suma. (Etapa 2.) | Nada |
| **Las piezas con promoción suman sellos** | Si se apaga, las líneas de un producto que recibió una promoción (3x2, 3x$100) en esa cuenta no suman. Es una aproximación por producto: la promoción no guarda qué piezas exactas tocó. | Sí |
| **La pieza gratis también suma sello** | (Etapa 2.) | No |
| **Los sellos de la venta en curso sirven para canjear en esa misma venta** | (Etapa 2.) | No |

Reglas que conviene saber:

- Los sellos se calculan con el programa **vigente al cobrar**. Cambiar los productos que suman o apagar el programa después **no cambia** los sellos ya ganados.
- Una línea anulada no suma. Una venta sin cliente ligado no suma.
- El saldo puede quedar **negativo** solo por reversas (por ejemplo, se canjeó a mano y luego se reembolsó la venta); en pantalla se muestra 0.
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
4. **Ligado**: resumen, **Quitar** (desliga, conserva el nombre de la cuenta) y **Ajustar sellos** (motivo y ± sellos). Sin permiso `loyalty.adjust`, el ajuste pide **PIN de gerente** (el gerente ve cliente, sellos y motivo).
5. En **Cobrar** se ve "Cliente: Ana ••••4567 · Sellos 7/10", sin acciones. Al cobrar se suman los sellos y el recibo trae "Sellos: X/N".

Límites contra abuso: cada empleado puede fallar **20 búsquedas** (o altas de teléfonos ya registrados) en 10 minutos, o hacer 120 en total; luego ve "Demasiadas búsquedas; espera unos minutos". Cajero y mesero **no pueden listar clientes** ni ver teléfonos completos.

## Canje manual del piloto (hasta la Etapa 2)

Cuando el cliente junta los sellos ("Premio disponible"):

1. Con el cliente ligado a la cuenta, agregar la pieza que se regala a precio normal.
2. En **Cobrar**, aplicar un **descuento manual con PIN de gerente** por el precio de esa pieza (respetando el tope que haya decidido el dueño), con motivo "Canje de sellos".
3. En la cuenta, **Ajustar sellos** con **−(N+1)** (los sellos del premio más uno, por ejemplo −11 si el premio cuesta 10) y motivo **"Canje"**. El "+1" es porque en la Etapa 1 la pieza regalada sigue contando como una pieza elegible y al cobrar suma su propio sello; el canje real de la Etapa 2 ya no la cuenta. Sin `loyalty.adjust` lo autoriza el gerente con su PIN; el comprobante queda atado al cliente, al motivo y a los sellos **con su signo** (el de −10 no sirve para +10) y se usa una sola vez. También se puede hacer desde la ficha del cliente en `/clientes`.
4. Cobrar. El recibo muestra los sellos que le quedan.

Si la venta se reembolsa completa después, se revierten los sellos que ganó esa venta, pero **el ajuste del canje no se devuelve solo**: si corresponde, hacer otro ajuste (+N, motivo "Canje devuelto por reembolso").

## Reconciliación

La suma y la reversa de sellos **nunca frenan el cobro ni el reembolso**: si algo falla (programa roto, base ocupada…), la venta se cobra igual y la falla se anota en `loyalty_failures`. En `/clientes/programa` aparece entonces el aviso "N ventas no sumaron o no revirtieron sus sellos" con el botón **Reconciliar**, que inserta lo que faltó **sin duplicar** (se puede pulsar varias veces) y limpia el aviso. La reconciliación usa el programa vigente en el momento de reconciliar.

## Permisos

| Permiso | Quién lo tiene | Para qué |
|---|---|---|
| `customer.manage` | Dueño y gerente, **solo con sesión de correo** (la base impide darlo a cajero, mesero o cocina; una cuenta de PIN no lee nada aunque lo tenga) | Lista, ficha, configurar el programa, reconciliar |
| `loyalty.adjust` | Dueño y gerente | Ajustar sellos sin pedir PIN; los demás piden PIN de gerente |
| `reward.redeem` | Dueño, gerente y cajero (no mesero) | Canje en caja (lo usa la Etapa 2) |

Los negocios que ya existían reciben estos permisos al aplicar la migración (relleno idempotente).

## Privacidad

- El cliente es: teléfono (E.164), nombre de pila opcional y la constancia de consentimiento (fecha, versión del aviso, quién lo registró). Nada más.
- El teléfono **nunca** va a la bitácora (`access_log` guarda el id del cliente o nada), reportes, CSV, recibo ni a las respuestas de la caja (solo los últimos 4 dígitos).
- **No registrar clientes reales sin el aviso revisado** y el cartel en caja (`docs/PRE_PRODUCCION.md`). La versión del aviso que guarda cada cliente es `CUSTOMER_NOTICE_VERSION` (`src/lib/customers/notice.ts`, hoy `2026-11-30`).
- No se borra a un cliente: se anonimiza (la herramienta llega con la Etapa 4; mientras, solicitudes ARCO a mano).

## Despliegue

La migración **0058** se aplica a producción **solo con autorización explícita de Luis** y **después de revisar el aviso de privacidad** (y con respaldo previo). Es compatible con la app actual (base primero, luego interfaz). Sin migración de bajada: se corrige hacia adelante o con el interruptor del programa.

## Límites de la Etapa 1

- Sin canje en caja (Etapa 2), sin tarjeta QR ni lector (Etapa 3), sin exportar/anonimizar ni vencimiento automático (Etapa 4).
- Con "piezas con promoción no suman", la exclusión es por producto (aproximación).
- El reembolso total no devuelve los sellos de un canje manual (solo revierte lo ganado).
- Programa por negocio (no por sucursal).
