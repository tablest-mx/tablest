# Pantalla de cocina — diseño

Fecha: 2026-11-18 · Rama `cocina` (cortada de `main`) · Estado: APROBADO por Luis (2026-11-18) con el cambio de las dos modalidades de cocina.

## Intención
Hoy cocina trabaja con la comanda impresa que lleva el mesero (bloque Impresión, ya en `main`). Mary Kekas piensa comprar una
tablet para cocina más adelante: ver qué entra, qué llegó primero, qué hay que preparar y qué hay que entregar. Luis pidió dejar
LISTA la pantalla ahora, aunque se use después. Mientras no haya tablet, la modalidad impresora (la actual) sigue siendo el flujo real; cada negocio elige su modalidad.

## Metas
- Pantalla `/cocina` (tablet, celular o computadora, letra grande, pantalla completa) con tarjetas por ronda enviada, la más
  antigua primero: mesa o para llevar, hora y tiempo transcurrido, productos con opciones y nota, sin precios, líneas anuladas
  tachadas.
- Estados por ronda: **Nueva → En preparación → Lista**, con botones grandes (Empezar, Lista, Deshacer). Lo "Lista" pasa a una
  franja de entregadas recientes.
- Se actualiza sola (consulta cada pocos segundos, como el resto de la app).
- Rol de cocina: un empleado con PIN que solo ve esta pantalla (sin cobros, ventas, catálogo, equipo).
- **Modalidad de cocina por negocio (decisión de Luis):** `kitchen_mode` = `printer` (por defecto: la cocina solo tiene impresora; al enviar se imprime la comanda como hoy, no hay estados ni pantalla) o `screen` (la cocina tiene tablet: al enviar, la ronda llega a la pantalla /cocina y NO se imprime sola; mesero y caja ven el estado de cada ronda; la reimpresión manual sigue disponible). Cambiar de modalidad es un ajuste de dueño/gerente.

## No metas / antimetas
- En modalidad impresora nada cambia: enviar a cocina imprime igual que hoy. En modalidad pantalla la comanda deja de imprimirse sola (la reimpresión manual sigue).
- Antimeta: estados "pegados" engañosos. En modalidad impresora no se muestra ningún estado; y la
  pantalla solo lista rondas del turno abierto de la sucursal.
- Fuera de alcance: estados por platillo, sonido de alerta, tiempos por estación (plancha/bebidas), estadísticas de tiempos,
  impresión desde la pantalla.

## Restricciones
- Multi-tenant con RLS; las acciones de cocina solo las puede hacer quien tenga el permiso nuevo en ESE negocio y sucursal.
- La tablet se vincula como cualquier equipo (bloque Dispositivos); entra con PIN de un empleado de cocina; bloqueo por
  inactividad más largo (la pantalla debe quedar encendida) o sin bloqueo para ese rol — decisión del constructor, documentada.
- Estilo D, 44 px (botones de cocina más grandes), es/en, sin colores sueltos; tiempos con `tnum`.
- Cambios de estado idempotentes y con versión/orden (dos pantallas no deben pisarse).

## Enfoques considerados
1. **Estados por ronda en tabla propia + permiso y rol de cocina + modalidad por negocio (impresora o tablet) — elegido.** Coincide con lo que ya envía el
   sistema (rondas), no toca `orders`/`order_items`.
2. Solo lectura sin estados — descartado: no registra entregas y la tarjeta solo desaparecería al cobrar.
3. Estados por platillo — descartado por exceso para una cocina de este tamaño.

## Diseño
- **Base:** `kitchen_rounds(org_id, order_id, round, status in ('new','preparing','ready'), preparing_at, ready_at, updated_by,
  version)` con PK `(order_id, round)`, FK compuesta al negocio, RLS por negocio; la fila se crea al enviar a cocina (dentro de
  `send_to_kitchen`/`pay_order`, misma transacción) o se infiere "new" si no existe. Función `set_kitchen_round_status(p_org,
  p_order, p_round, p_status, p_expected_version)` (security definer, search_path fijo, exige permiso `kitchen.manage` y
  transiciones válidas new→preparing→ready y deshacer un paso). Nueva tabla por negocio
  `kitchen_settings(org_id, mode text check (mode in ('printer','screen')) default 'printer')`, escritura solo dueño/gerente por función.
- **Rol y permiso:** valor nuevo `cook` en `member_role` y permiso `kitchen.manage` (cocina, gerente, dueño). El cocinero solo
  accede a `/cocina` (rutas protegidas en `decideRoute`); cajero/mesero no cambian.
- **Pantalla:** `/cocina` con rejilla de tarjetas (1–3 columnas según ancho), color del tiempo transcurrido (normal / > 10 min /
  > 20 min, umbrales configurables en código), botón único grande por tarjeta, franja "Entregadas" con Deshacer. Modo
  pantalla completa. Estado vacío "Sin pedidos".
- **Envío a cocina y cobro directo:** el disparo de impresión de la comanda (AccountScreen y CheckoutScreen) se decide con `kitchen_mode`: `printer` → encola la comanda; `screen` → no imprime.
- **Mesero y caja:** en modalidad pantalla cada ronda en la cuenta (`OrderLines`) muestra un distintivo "Nueva / En
  preparación / Lista".
- **Datos:** lectura `listKitchenBoard(ctx)` (rondas del turno abierto de la sucursal, con líneas activas y anuladas,
  `sent_at`, estado) y funciones puras de orden/colores/tiempos en `src/lib/kitchen/`.
- **Ajustes:** selector de modalidad (Impresora / Tablet) en una pantalla de administración (junto a Impresión) y enlace; guía `docs/COCINA.md` (cómo
  vincular la tablet, crear al cocinero, abrir en pantalla completa).

## Pruebas exigidas
- Transiciones válidas/ inválidas y deshacer; versión (dos pantallas); idempotencia.
- Aislamiento: cocina de A no ve ni cambia rondas de B; cajero/mesero sin `kitchen.manage` no cambian estados; el cocinero no
  accede a cobro, ventas, catálogo ni equipo.
- Modalidad impresora: la cuenta no muestra estados y sí se imprime al enviar/cobrar; modalidad pantalla: no se imprime sola, sí hay estados; pantalla vacía sin rondas de turnos cerrados.
- Orden: la ronda más antigua primero; tiempos y colores por umbral; líneas anuladas tachadas.
- Cobrar sin enviar (ronda creada por `pay_order`) también aparece en cocina.

## Para el constructor
Decidir: si la fila de `kitchen_rounds` se crea en `send_to_kitchen` y `pay_order` o se calcula al leer; alta del valor `cook`
en el enum (migración aparte) y su alta en la pantalla de empleados; el bloqueo por inactividad del rol de cocina; el
intervalo de consulta. Base, permisos y rol con modelo de mayor capacidad; pantalla y ajustes con Sonnet.
