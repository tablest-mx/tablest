# Table St. — Especificación de diseño técnico (Bloque 1: base de la plataforma)

Fecha: 2026-11-09 · Estado: pendiente de revisión por el Sr Wayne (Luis).
Alcance de producto: ver `PROJECT_CONTEXT.md` (3 fases, 10 módulos, aprobado por el cliente). Este documento fija la arquitectura de la base, el acceso, el modelo de datos de Fase 1 (catálogo, ventas, turnos) y la impresión.

## 0. Intención y criterios de éxito

- **Qué:** POS web multi-negocio para restaurantes. Primer cliente: Mary Kekas (Cancún), con una computadora y una impresora térmica USB.
- **Éxito de Fase 1:** un negocio puede registrarse, configurar su catálogo, abrir turno, tomar cuentas (mesa o para llevar), enviar a cocina, cobrar con pago dividido, imprimir comanda y ticket, y hacer corte de caja, sin ver datos de otro negocio.
- **Restricciones:** Next.js (App Router) + TypeScript + Tailwind; Supabase (PostgreSQL, Auth, RLS). Local primero, luego publicar. Español e inglés, tema claro/oscuro. Nombre provisional.

## 1. Base multi-negocio

- **Una sola base de datos.** Toda tabla de negocio lleva `org_id` y tiene RLS activado. Ninguna consulta confía en filtros de la aplicación para el aislamiento.
- **`branch_id` desde el inicio** en tablas operativas (mesas, cuentas, turnos, reloj checador, movimientos). Fase 1 usa una sola sucursal; la multi-sucursal (Fase 3) no requiere rehacer tablas.
- **Membresías con rol.** Un usuario pertenece a un negocio mediante una membresía con rol: dueño, gerente, cajero o mesero. Los **permisos finos** (por ejemplo cancelar venta, reembolsar, dar descuento, quitar promoción automática) son una lista editable por negocio, asignada a cada rol.
- **Ventas cerradas inmutables.** Un disparador en la base impide editar o borrar una venta cerrada y sus líneas, pagos y ajustes, incluso con rol de dueño. Las correcciones se hacen con cancelación o reembolso (`order_adjustments`) que registran motivo, quién lo hizo y quién lo autorizó.
- **Folio consecutivo por negocio**, asignado por una función de la base de datos con bloqueo al cerrar o cobrar la venta. Sin huecos ni duplicados.
- **Nombre del producto en una sola constante** más archivos de traducción. Nunca fijo en componentes ni en nombres de tablas.
- **Pruebas de aislamiento antes de las pantallas.** Un conjunto de pruebas crea dos negocios y comprueba que cada usuario no puede leer, insertar ni modificar datos del otro en todas las tablas. Si fallan, no se avanza.

## 2. Roles y acceso

- **Dueño y gerente:** inicio de sesión con correo (Supabase Auth, contraseña o enlace al correo).
- **Vinculación de la computadora de caja:** una sola vez, el dueño o gerente inicia sesión con correo y la computadora queda ligada al negocio y a la sucursal.
- **Cajeros y meseros:** PIN de 4 a 6 dígitos. En la pantalla de caja eligen su nombre y teclean el PIN. El PIN se guarda solo como hash y es único por empleado dentro del negocio.
- **Cada empleado es un usuario real de Supabase Auth** (identificador interno, sin correo real). El servidor verifica el PIN y abre una sesión corta para ese usuario, de modo que RLS y permisos usan `auth.uid()` igual que para el dueño. No hay un segundo sistema de identidad.
- **Protección de PIN:** tras 5 intentos fallidos el empleado se bloquea 5 minutos. El dueño puede restablecer cualquier PIN.
- **Bloqueo automático** de la caja por inactividad y botón "cambiar usuario". Cada venta y turno queda a nombre de quien la hizo.
- **Acciones sensibles** (cancelar, reembolsar, descuentos grandes, quitar promoción automática): si el empleado no tiene el permiso, un gerente o dueño autoriza tecleando su PIN. La venta guarda quién la hizo y quién la autorizó.
- **Bitácora de accesos:** entradas, bloqueos y cambios de PIN.

## 3. Modelo de datos (Fase 1)

Importes en centavos enteros. Todas las tablas llevan `org_id`; las operativas, también `branch_id`.

### Catálogo
- `categories`: nombre, orden, activa.
- `products`: categoría, nombre, precio, impuesto, clave SAT, activo. Se oculta, no se borra.
- `modifier_groups` y `modifiers`: grupos con mínimo y máximo de opciones; cada opción puede sumar precio. Se ligan a productos en una tabla intermedia.
- `taxes`: nombre y tasa.
- `promotions`: reglas por días de la semana, horario y fechas de vigencia opcionales, producto o categoría, tipo (por ejemplo 3x2, N por precio fijo), prioridad y bandera "combinable".

### Ventas
- `tables`: mesas del salón.
- `orders`: tipo (mesa o para llevar), mesa, mesero, estado (abierta, cerrada, cancelada), folio, `customer_id` opcional (Fase 3), totales, turno.
- `order_items`: una línea por producto, con **copia** de nombre, precio e impuesto al momento de la venta; estado de envío a cocina.
- `order_item_modifiers`: opciones elegidas, con copia del precio.
- `payments`: varias filas por venta (pago dividido); forma de pago (efectivo, terminal, transferencia), monto, recibido, cambio. Propina en campo propio.
- `order_adjustments`: descuentos, cancelaciones, reembolsos y promociones automáticas; cada uno con tipo, motivo, autor y autorizador (nulo en promociones automáticas, que registran la regla que las generó).
- `folio_counters`: contador por negocio, usado por la función de asignación de folio.

### Promociones automáticas
- Cada vez que cambia la cuenta, el cobro evalúa las promociones vigentes del día y aplica el descuento sin que nadie lo pida.
- Se muestra como línea propia en pantalla y en el ticket y se guarda como ajuste de tipo "promoción automática".
- Si dos reglas compiten por los mismos productos, se aplica la más favorable al cliente, salvo que ambas sean combinables.
- Quitar una promoción automática requiere permiso de gerente y motivo.
- Se recalcula hasta el cierre; al cerrar la venta queda congelada.

### Turnos
- `shifts`: apertura (fondo inicial, quién abre) y cierre (efectivo contado). El corte calcula lo esperado por forma de pago y guarda la diferencia.
- `cash_movements`: entradas y salidas de efectivo con motivo.
- `time_clock`: entradas y salidas del reloj checador por empleado.
- Sin turno abierto no se puede cobrar; todo pago y venta cerrada pertenece a un turno.

## 4. Impresión (módulo separado)

- **Interfaz mínima:** caja solo solicita "imprimir comanda de la cuenta X" o "imprimir ticket de la venta Y". El método de impresión se puede cambiar sin tocar ventas.
- **Comanda de cocina:** mesa o para llevar, mesero, hora, productos con modificadores y notas, sin precios. Se imprime al enviar a cocina y solo con lo agregado desde el último envío.
- **Ticket del cliente:** datos del negocio, folio, productos, promociones aplicadas, impuestos, propina, formas de pago y cambio.
- **Desde el navegador:** cada documento es una página HTML con estilos de impresión de 80 mm de ancho y sin márgenes. Chrome en modo quiosco (`--kiosk-printing`) imprime sin diálogo.
- **Impresora:** una sola al inicio; el modelo está pendiente de compartir y definirá el ancho de texto y la tipografía. Si se agrega otra impresora para cocina, se asigna por tipo de documento.
- **Reimpresión:** el ticket se reimprime con la marca "COPIA" y registro de quién la pidió. Reenviar la comanda requiere permiso.
- **Plantillas por negocio:** encabezado, pie, logo y leyendas como datos de configuración.
- **Fallos:** la venta nunca se bloquea por un error de impresión; se muestra aviso con botón "reintentar".
- **Límites conocidos:** el navegador no detecta falta de papel ni impresora apagada, ni garantiza corte automático o cajón de dinero. Si se necesitan, se agregan como un segundo método dentro del mismo módulo (por ejemplo un programa pequeño en la computadora).

## 5. Pruebas

- Aislamiento entre negocios en todas las tablas (primera prueba, antes de las pantallas).
- Inmutabilidad: ninguna venta cerrada se puede editar ni borrar.
- Folio: ventas concurrentes no generan huecos ni duplicados.
- Permisos y autorización con PIN de gerente.
- Cálculo de promociones (3x2, N por precio fijo, vigencia, prioridad, combinables).
- Corte de caja: esperado y diferencia por forma de pago.

## 6. Fuera de este bloque

Inventario, reportes, CFDI, clientes y recompensas, multi-sucursal real y modo sin conexión quedan para Fases 2 y 3. El Bloque 1 construye solo la base: proyecto, esquema multi-negocio con RLS, pruebas de aislamiento, autenticación (correo y PIN), roles y permisos, constante de nombre, idiomas y tema. Catálogo, caja, turnos e impresión se planifican en bloques siguientes, con esta especificación como referencia.
