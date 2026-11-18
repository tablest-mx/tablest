# Pantalla de cocina

Guía para dueño o gerente. La cocina de cada negocio trabaja de una de dos maneras (modalidad):

| Modalidad | Qué pasa al enviar a cocina o cobrar | Pantalla y estados |
|---|---|---|
| **Impresora** (la de siempre, por defecto) | La comanda se imprime. | No hay pantalla de cocina ni estados. |
| **Tablet** | La ronda llega a la pantalla `/cocina`; la comanda **no** se imprime sola. | Cada ronda pasa por **Nueva → En preparación → Lista**; el mesero y la caja ven el estado en la cuenta. |

En cualquiera de las dos, **Reimprimir comanda** sigue disponible en la cuenta.

## 1. Elegir la modalidad

1. Entra con tu correo (dueño o gerente) y abre **Cocina: impresora o tablet** en el inicio (`/settings/cocina`).
2. Elige **Impresora** o **Tablet** y pulsa **Guardar**. Vale de inmediato para ese negocio.

Al cambiar de **Impresora** a **Tablet** solo llegan a la pantalla las rondas que se envíen **a partir de ese momento**; lo que ya salió impreso no aparece. Al cambiar de **Tablet** a **Impresora**, las rondas que sigan en la pantalla se pueden terminar de marcar, pero las nuevas se imprimen y ya no tienen estado. La pantalla de ajustes muestra este aviso antes de guardar.

Las **ventas directas** (cobrar sin haber enviado antes) también crean una ronda: en Tablet llega a la pantalla de cocina; en Impresora sale su comanda.

Qué decide si una comanda se imprime: lo que hizo la base **en el momento del envío**. Si la ronda llegó a la pantalla de cocina no se imprime; si no (se envió en Impresora) o la caja no pudo comprobarlo, se imprime. Así un cambio de modalidad justo en ese instante no pierde ninguna comanda.

La modalidad es **por negocio**: todas las sucursales usan la misma.

## 2. Vincular la tablet

La tablet se vincula como cualquier otra computadora de caja:

1. Abre la aplicación en la tablet e inicia sesión con tu correo (dueño o gerente).
2. Entra a **Vincular esta computadora como caja** (`/caja/link`) y elige la sucursal de la cocina.
3. Cierra tu sesión de correo. La tablet queda lista para que entre el cocinero con su PIN.

Puedes ver o eliminar los equipos en **Dispositivos**. Si eliminas la tablet, su sesión se cierra y hay que volver a vincularla.

## 3. Crear al cocinero con PIN

1. En **Empleados** (`/staff`) agrega un empleado con el puesto **Cocina** y un PIN de 4 a 6 dígitos.
2. En la tablet, el cocinero elige su nombre e ingresa su PIN. Entra directo a `/cocina`.

El puesto **Cocina** solo ve esa pantalla: no tiene acceso a cobros, ventas, catálogo ni equipo. Cualquier otra dirección lo regresa a `/cocina`. El permiso `kitchen.manage` lo tienen Cocina, Gerente y Dueño; Cajero y Mesero no entran a la pantalla (pero sí ven el estado de cada ronda en la cuenta).

## 4. Usar la pantalla

- Cada tarjeta es una **ronda enviada**: mesa o "Para llevar", hora, tiempo transcurrido, productos con sus opciones y la nota. Las líneas anuladas salen tachadas y con la palabra **Anulada**. No se ven precios.
- La más antigua va primero. El tiempo cambia de color **y de texto**: **A tiempo** (menos de 10 min), **Tarde** (10 a 19 min) y **Muy tarde** (20 min o más).
- Botón grande de cada tarjeta: **Empezar** (pasa a En preparación) y luego **Lista** (pasa a la franja **Entregadas**). **Deshacer** regresa un paso.
- La franja **Entregadas** muestra las últimas 20 rondas listas, con **Deshacer** por si se marcó por error.
- La pantalla se actualiza sola cada 4 segundos. Si dos tablets cambian la misma ronda a la vez, gana la primera: la otra recibe un aviso y se actualiza.
- Aparecen las rondas del **turno abierto** de la sucursal y, además, las que **aún no están Listas** de turnos de esa sucursal cerrados en las **últimas 12 horas** (por ejemplo, una venta directa cobrada justo antes del corte). Nunca las de cuentas canceladas. Pasadas 12 horas del cierre, una ronda pendiente deja de aparecer.
- Cada tablet ve y cambia **solo las rondas de la sucursal de su equipo** (la sucursal con la que se vinculó).
- Una cuenta con todas sus líneas anuladas deja de aparecer.

### Pantalla completa y pantalla encendida

- Pulsa **Pantalla completa** (arriba a la derecha). Donde el navegador no lo permite (por ejemplo iPhone) el botón no aparece; en la tablet puedes instalar la página en la pantalla de inicio para quitar la barra del navegador.
- Para el cocinero en su equipo vinculado el bloqueo por inactividad es **largo: 10 horas** sin tocar la pantalla (en la caja son 2 minutos). La tablet puede quedar encendida durante el servicio, y esa pantalla no maneja dinero, pero una sesión olvidada no queda abierta para siempre. Si eliminas el equipo en **Dispositivos**, la sesión se cierra de inmediato. Para dueño y gerente en una caja vinculada el bloqueo sigue igual que en el resto de la aplicación.
- **Salir o cambiar de cocinero:** pulsa **Bloquear** (arriba a la derecha). La sesión se cierra y la tablet vuelve a la pantalla de PIN, donde puede entrar otro empleado; el dueño o gerente entra con su correo desde ahí.
- La pantalla pide al navegador que **no se apague** (donde lo soporta). Además, en la tablet conviene poner en Ajustes del sistema el apagado de pantalla en "Nunca" y dejarla conectada al cargador.

### Dueño o gerente

Con tu correo puedes abrir `/cocina` (enlace **Pantalla de cocina** en el inicio) y elegir negocio y sucursal si tu computadora no está vinculada o quieres ver otra. Los cambios de estado los hace quien tiene el permiso de cocina en ese negocio.

## Si algo falla

- **"Esta computadora no está vinculada como caja"**: vincula la tablet (paso 2).
- **"Este negocio usa impresora"**: la modalidad es Impresora; cámbiala en **Cocina: impresora o tablet**.
- **"Sin conexión con el servidor"**: la pantalla sigue mostrando lo último que recibió y reintenta sola. Si la base no responde un momento, la sesión del cocinero **no** se cierra: la página puede mostrar "Servicio no disponible por un momento" y basta con recargar. La tablet sin red no recibe rondas nuevas: ten a mano **Reimprimir comanda** en la caja.
- Prueba siempre con la tablet real antes de usarla en servicio.
