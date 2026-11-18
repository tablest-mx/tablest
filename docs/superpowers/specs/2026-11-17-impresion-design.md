# Impresión (comanda, cuenta y recibo) — diseño

Fecha: 2026-11-17 · Rama `impresion` (cortada de `main`) · Estado: pendiente de aprobación de Luis.

## Intención
Mary Kekas tiene UNA impresora USB conectada a la computadora de la caja. Debe imprimir ahí tanto la comanda de cocina como
la cuenta/recibo del cliente. El mesero lleva la comanda a cocina; más adelante habrá una tablet en cocina (bloque aparte).
Hoy "Enviar a cocina" solo registra la ronda y no imprime nada. Luis: el modelo de la impresora es irrelevante; la impresora
se adecúa al formato del ticket (no al revés).

## Metas
- Comanda de cocina al enviar una ronda: solo las líneas de esa ronda, con mesa/para llevar, número de ronda, hora, quién la
  tomó, y cada producto con cantidad, opciones y nota.
- Cuenta para el cliente (precuenta) desde la pantalla de la cuenta, y recibo desde la venta cobrada (folio, productos,
  subtotal, IVA incluido, total, pagos, propina, cambio, fecha).
- Reimprimir comanda (por ronda) y recibo (por venta).
- Ancho de papel configurable por sucursal (58 u 80 mm; por defecto 80), nombre del negocio y pie del ticket.
- Impresión sin diálogo en la computadora de la caja (Chrome con `--kiosk-printing`), con guía.

## No metas / antimetas
- No hay pantalla de cocina, cajón de dinero, corte automático ni impresora de red/Bluetooth en este bloque.
- Antimeta: que un fallo de impresión bloquee o deshaga una venta o un envío a cocina. La impresión nunca cambia datos.
- Antimeta: tickets que dependan del modelo de impresora (se usa texto/CSS de ticket estándar, monoespaciado o tipografía
  simple, que cualquier impresora térmica reconocida por el sistema imprime).

## Enfoques considerados
1. **Diálogo/impresión del navegador (`window.print`) con CSS de ticket — elegido.** Funciona con cualquier impresora que el
   sistema operativo vea; con `--kiosk-printing` sale sin ventana. Cero instalación, una sola base de código.
2. WebUSB/ESC-POS directo — descartado: solo Chrome/Edge, requiere cambiar el controlador de la impresora en Windows y
   depende del modelo (contradice "el modelo es irrelevante").
3. Programa local en la caja — descartado por ahora: más robusto pero hay que instalar y mantener; se reconsidera si el
   camino 1 resulta insuficiente.

## Diseño
- **Vistas de ticket** (rutas de solo lectura, sin menús): `/imprimir/comanda/[orderId]/[ronda]`, `/imprimir/cuenta/[orderId]`,
  `/imprimir/recibo/[orderId]`. Cada una renderiza solo el ticket con CSS `@page` para el ancho configurado y lanza
  `window.print()` al cargar; luego se cierra o vuelve a la pantalla de origen. Mismas reglas de acceso que la pantalla que
  las abre (sesión de caja con permiso; reutilizar los lectores existentes `getOrderAction`/venta).
- **Disparo:** tras un envío a cocina exitoso se abre la comanda de esa ronda (iframe oculto o ventana auxiliar, sin
  interrumpir la pantalla); botones "Imprimir cuenta" (cuenta abierta), "Reimprimir comanda" (por ronda) y "Imprimir recibo"
  (venta). Si el navegador bloquea o falla, aviso con "Reintentar"; el envío queda registrado igual.
- **Contenido:** funciones puras en `src/lib/print/` que arman el ticket a partir de datos ya existentes (líneas, opciones,
  notas, importes con `formatCents`), con pruebas de contenido y de ajuste de líneas largas al ancho (58/80 mm).
- **Configuración:** tabla/columnas por sucursal para `ticket_width_mm` (58|80), `ticket_header` (nombre del negocio) y
  `ticket_footer`; pantalla simple en administración. RLS igual que otros ajustes de la sucursal (dueño/gerente).
- **Guía** `docs/IMPRESION_CAJA.md`: cómo crear el acceso directo de Chrome con `--kiosk-printing`, elegir la impresora
  predeterminada y probar con un ticket de prueba (botón "Imprimir prueba").
- Estilo D en las pantallas de configuración; los tickets son monocromos, sin colores del tema.

## Pruebas exigidas
- Contenido de comanda: solo líneas de la ronda, anuladas excluidas, opciones y notas, orden estable.
- Recibo: totales/pagos/propina/cambio coinciden con la venta; reimpresión idéntica.
- Ajuste a 32 (58 mm) y 48 (80 mm) columnas sin cortar palabras de forma ilegible; nombres largos.
- Acceso: sin sesión de caja/permiso no se puede abrir un ticket; un negocio no ve tickets de otro.
- Fallo de impresión no altera la orden (la acción de enviar a cocina no depende de imprimir).

## Para el constructor
Decidir el mecanismo exacto de disparo sin diálogo en pantalla (iframe oculto vs. ventana), el layout de ticket y el
esquema de configuración. La parte de base (columnas de sucursal y RLS) con modelo de mayor capacidad; las vistas y la
pantalla con Sonnet.
