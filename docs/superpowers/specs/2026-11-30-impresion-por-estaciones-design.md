# Impresión por estaciones — diseño

Fecha: 2026-11-30. Estado: **borrador para aprobación de Luis**. Nada está construido.

## 1. Intención y el porqué
Hoy el ticket se imprime en el mismo aparato donde se toca el botón (`AccountScreen.tsx`: `print(comandaUrl(...))` en un marco oculto). Solo la computadora de la caja con Chrome en `--kiosk-printing` imprime directo; un celular o tablet de mesero muestra el aviso "sitio bloqueado para imprimir automáticamente" y la comanda nunca llega a cocina. Luis quiere que **el mesero, desde un celular o tablet, mande las comandas a la estación que corresponda (Barra, Cocina, Parrilla) y que la cuenta la imprima solo el cajero, gerente o dueño.**

## 2. Metas, no-metas, anti-metas
**Metas**
- Las comandas llegan solas a la impresora de la estación correcta, sin importar desde qué aparato se envíen.
- Cada producto se manda a una estación (Barra, Cocina, Parrilla u otra que el negocio cree); una comanda con productos de varias estaciones se divide y cada estación imprime solo lo suyo.
- Si una impresora no está disponible, el ticket queda en espera y se reintenta; nada se pierde ni bloquea la venta.
- La cuenta (precuenta) y el recibo los imprime solo quien tiene `payment.take` (cajero, gerente, dueño).

**No-metas (v1)**
- Impresión de cuenta/recibo en una impresora distinta a la del aparato del cajero (siguen locales, con el flujo actual; solo cambia quién puede pedirlos).
- Impresoras de red por IP/ESC-POS directo, impresión desde el servidor sin navegador, pantalla de cocina como sustituto (ya existe aparte), reimpresión masiva.

**Anti-metas**
- La impresión **nunca** cambia ventas, cuentas ni cobros ni los bloquea; si falla, aviso y reintento.
- Ningún ticket se imprime dos veces por duplicado de red o doble clic (idempotencia).
- Un mesero no ve ni pide imprimir cuentas ni recibos.

## 3. Alternativas consideradas
**Transporte hacia la estación**
- **A (elegida): cola en la base de datos + estación que la consulta** (Supabase Realtime con respaldo de consulta cada 5 s, como ya hace la app). Funciona en la infraestructura actual (Vercel + Supabase, sin servidor propio), sobrevive a caídas cortas y deja historial.
- B: servidor de impresión propio o agente instalado en la PC. Más robusto pero exige instalar software y un servidor 24/7: descartado para el piloto.
- C: Web Push o WebSocket directo al navegador de la estación sin cola. Si la estación está cerrada se pierde el ticket: descartado.

**Qué se guarda en la cola:** el **identificador** de lo que se imprime (cuenta, ronda, estación), no el texto. La estación abre el ticket con las rutas de impresión que ya existen (`/imprimir/comanda`, etc.) y reutiliza todo el armado actual de tickets. Al imprimir, el ticket de una ronda refleja la cuenta tal como quedó enviada (las líneas enviadas son inmutables).

## 4. Diseño
### 4.1 Estaciones
- Tabla `print_stations` (por negocio y sucursal): nombre ("Cocina", "Barra", "Parrilla"…), activa, y **estación por omisión** de la sucursal. Alta y baja por dueño/gerente (`settings.manage`) en **Inicio > Impresión de tickets**.
- Una computadora o tablet se **vincula** a una o varias estaciones (pantalla `/estacion`, ruta nueva; requiere un equipo ya vinculado a la sucursal, como la caja). `/estacion` debe abrirse en Chrome con `--kiosk-printing` y la impresora predeterminada correcta (se documenta en `docs/IMPRESION_CAJA.md`).
- Estado visible: "En línea / última actividad", cola pendiente, último ticket impreso, botón de reintentar y de impresión de prueba.

**Tipos de estación (por indicación de Luis):** una estación es una **impresora** (computadora o tablet con impresora y Chrome `--kiosk-printing`, imprime el ticket) o una **pantalla** (una tablet que muestra las comandas de esa estación en pantalla, sin papel; reutiliza la pantalla de cocina `/cocina` filtrada por estación). Una misma estación puede tener las dos. El ruteo (4.2) y la cola (4.3) son iguales para ambos tipos: la pantalla consume los mismos trabajos y los marca como "listos".

**Situación inicial de Mary Kekas:** una sola impresora térmica de 80 mm (modelo de ele-gate.com: USB, LAN y Bluetooth) que sirve para la comanda de cocina y para la cuenta. Conectada por USB a la computadora de la caja: esa computadora es la estación "Cocina" (impresora) y además imprime la cuenta y el recibo del cajero (local, mismo papel de 80 mm). Los puertos LAN y Bluetooth quedan para el futuro (impresión sin computadora o desde una tablet) y **no** se usan en v1.

### 4.2 Ruteo por producto
- Cada **categoría** y, opcionalmente, cada **producto** tiene una estación de comanda (`print_station_id`; el producto sobrescribe a su categoría). Sin asignación va a la estación por omisión de la sucursal.
- Se configura en el catálogo (formulario de producto/categoría) y se muestra en la tabla de productos.

### 4.3 La cola
- Tabla `print_jobs` (negocio, sucursal, estación, tipo `comanda`, cuenta, ronda, `request_id`, estado `pending|printing|printed|failed|cancelled`, intentos, error acotado, marcas de tiempo). Solo-inserción para el contenido; el estado cambia solo por funciones.
- Al **enviar a cocina** (`send_to_kitchen`/envío implícito de `pay_order`), la base crea **un trabajo por estación** con las líneas de esa ronda que le tocan (disparador al enviar, mismo patrón que la pantalla de cocina; **no** reescribe funciones de dinero ni puede hacerlas fallar: errores capturados y registrados).
- La estación reclama un trabajo de forma atómica (`print_claim`) con un plazo; si imprime avisa `print_done`/`print_failed`; si el plazo vence sin aviso, otro intento lo toma (mínimo 2 reintentos automáticos y luego queda en `failed` con botón **Reintentar** en la estación y en la cuenta).
- Reimpresión manual de una ronda: crea un trabajo nuevo marcado como reimpresión.
- Sin ninguna estación en línea para una comanda: el mesero ve el aviso "La estación X no está en línea; la comanda quedó en espera" y la ronda sigue enviada.

### 4.4 Quién puede qué
- Enviar comandas: quien ya puede (`order.manage`). No cambia.
- **Imprimir cuenta y recibo: solo `payment.take`** (cajero, gerente, dueño); el botón "Imprimir cuenta" no aparece al mesero y la ruta `/imprimir/cuenta` y `/imprimir/recibo` se rechaza sin ese permiso (ahora cualquiera con sesión puede abrirlas).
- Administrar estaciones y ruteo: `settings.manage` / `catalog.manage`.
- Estaciones: solo ven y reclaman sus trabajos (RLS y funciones con el equipo vinculado; sin acceso a costos ni ventas).

### 4.5 Compatibilidad
- El equipo de la caja que hoy imprime la comanda localmente pasa a ser una **estación** más (puede ser "Cocina" si es la única impresora). Se elimina la impresión local automática de comandas para evitar duplicados y se mantiene el botón de reimpresión.
- Si el negocio no define estaciones: una estación implícita "Cocina" por sucursal que la caja reclama automáticamente (comportamiento actual).

## 5. Etapas
1. **Cola y estación única** (base de datos, disparador, `/estacion`, estación por omisión, permiso de cuenta/recibo, reintentos): resuelve el celular del mesero hoy.
2. **Estaciones múltiples y ruteo por producto/categoría** (Barra, Cocina, Parrilla), pantalla de administración y división de comandas.

## 6. Pruebas
Pruebas de base de datos (disparador por estación, división por producto/categoría, reclamo atómico sin duplicados con dos estaciones simultáneas, vencimiento y reintentos, idempotencia, RLS/privilegios, **envío y cobro sin cambios aunque el disparador falle**), de librería (ruteo, estados, reintentos) y de componentes (pantalla de estación, estados, mensajes). Recorrido manual con impresora real **pendiente de hardware** (como la guía actual: la impresión nunca se ha probado con impresora física).

## 7. Lo que aporta Mary Kekas
Para el arranque: la impresora de 80 mm conectada por USB a la computadora de la caja, con Chrome `--kiosk-printing` y la impresora como predeterminada (guía en `docs/IMPRESION_CAJA.md`). Más adelante, si hay más estaciones (Barra, Parrilla) o tablets: cuántas,  qué productos van a cada estación, y una computadora o tablet por impresora que pueda dejarse abierta con Chrome `--kiosk-printing`.

## 8. Decisiones por Claude (revisables)
Cola en base de datos con respaldo de consulta cada 5 s; estaciones con ruteo por categoría y producto; cuenta/recibo siguen locales pero solo con `payment.take`; reintentos automáticos (2) y luego manual; una estación implícita "Cocina" si no hay configuración; etapas 1 y 2 como arriba.
