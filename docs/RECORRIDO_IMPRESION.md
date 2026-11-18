# Recorrido de Impresión (comanda, cuenta y recibo)

Fecha: 2026-11-18 · Rama `impresion`, **pendiente de fusionar a `main`** · Diseño
`docs/superpowers/specs/2026-11-17-impresion-design.md` y plan `docs/superpowers/plans/2026-11-17-impresion.md` · Guía de la caja
`docs/IMPRESION_CAJA.md`.

## Qué se hizo
- **Ajustes de impresión por negocio** (migración 0039, `print_settings`): ancho de papel 58 u 80 mm,
  encabezado (hasta 60) y pie (hasta 120) sin caracteres invisibles ni de dirección de texto. Los lee
  todo miembro activo (todas las cajas imprimen); los guarda solo dueño o gerente con correo
  (`set_print_config`). Pantalla `/settings/impresion` con vista previa del ticket y botón
  **Imprimir prueba** (`/imprimir/prueba`).
- **Armado puro de los tickets** (`src/lib/print/`): comanda por ronda (sin precios), cuenta del
  cliente y recibo de venta con las cifras guardadas por el cobro; etiquetas es/en propias.
- **Vistas de ticket** `/imprimir/comanda/[orden]/[ronda]`, `/imprimir/cuenta/[orden]`,
  `/imprimir/recibo/[orden]`: leen con la sesión de caja y el mismo permiso que la pantalla que las
  abre; el ticket se arma en el navegador (hora local del equipo) y llama `window.print()`.
- **Botones**: Enviar a cocina imprime la comanda de la ronda; Imprimir cuenta; Reimprimir comanda
  por ronda (cuenta y recibo); Imprimir recibo.

## Correcciones de la revisión independiente
1. **Cola de impresión global** (`src/lib/print/queue.ts`, `src/app/imprimir/_components/print-manager.ts`):
   antes, pulsar Enviar y enseguida Cobrar o Volver (o pedir otra impresión mientras cargaba) borraba
   el marco oculto y la comanda se perdía sin aviso. Ahora hay UNA cola por pestaña, a nivel de
   módulo: los tickets se imprimen en orden, uno nuevo nunca cancela otro, desmontar la pantalla no
   toca los marcos (viven en `document.body`, fuera de React) y un ticket ya impreso deja su marco
   1,5 s antes de quitarlo. Los que fallan quedan en un **aviso global** en el layout raíz
   (`PrintNotice`: "No se pudo imprimir" con **Reintentar** y **Cerrar**), visible en cualquier
   pantalla. Tiempos: 20 s para que el ticket cargue; 120 s desde que empieza a imprimir.
2. **Comanda al cobrar**: Cobrar sin haber enviado manda las líneas pendientes como ronda nueva
   (`sent_round`); al registrarse el cobro se encola su comanda, sin esperar ni bloquear el cobro.
   El recibo de la venta ofrece **Reimprimir comanda · ronda N** para las rondas con líneas activas.
3. **Ancho en celdas** (`displayWidth` en `src/lib/print/wrap.ts`, sin dependencias): normaliza a NFC
   y mide como una terminal (emoji, CJK, hangul y ancho completo = 2; marcas combinantes, ZWJ y
   selectores de variación = 0). Ajuste, sangría, dos columnas y regla miden con ella y cortan por
   grafemas: ningún renglón pasa del ancho del papel.
4. Menores:
   - Los textos de producto, opción, nota, cliente, mesa, mesero, motivo y referencia se limpian de
     controles, ancho cero (U+200B–200F) y dirección de texto (U+202A–202E, U+2066–2069) antes de
     ajustar (`src/lib/print/clean.ts`).
   - La comanda lleva la **hora de envío** de la ronda; los botones de reimprimir la piden con
     `?reimpresa=1` y el ticket dice **REIMPRESA** (Enviar y Cobrar no la llevan).
   - El recibo para llevar ya no repite el cliente (el rótulo "Para llevar N · Cliente" lo trae).
   - Reimprimir comanda solo en rondas con líneas activas.
   - Migración **0040**: `set_print_config` rechaza las cuentas internas de empleado (PIN), igual
     que la pantalla de Ajustes.
5. Pruebas nuevas: cola (pura, sin DOM), anchos, limpieza, reimpresión, `loadTicket` contra la base
   local con sesiones reales (negocio ajeno, sin caja, sin sesión, sin permiso, ronda mal formada,
   comanda de `sent_round` tras cobrar, ticket de prueba con `?org` ajeno) y cuenta interna en
   `set_print_config`.

## Verificado
- Por el orquestador, en el navegador: `/settings/impresion` con vista previa de 58 mm y el pie
  guardado.
- Pruebas automáticas al cierre: **114 archivos, 3447 pruebas pasan, 114 omitidas**; tipos, lint y
  build limpios.

## NO verificado
- **Impresora física**: nada se ha impreso en papel. Pendiente probar con la impresora real de Mary
  (lista al final de `docs/IMPRESION_CAJA.md`).
- La cola y el aviso global en el navegador tras los arreglos (solo pruebas de lógica y de fuente).

## Hallazgo del orquestador: el modo kiosk es obligatorio en la caja
Sin `--kiosk-printing`, `window.print()` dentro del marco oculto **bloquea el hilo de la página**
hasta que se cierra el diálogo de impresión de Chrome: la pantalla de la caja queda esperando ese
diálogo. Con `--kiosk-printing` el ticket sale directo y la página no se detiene. Por eso la guía de
la caja exige abrirla siempre con el acceso directo con `--kiosk-printing`.

## Vista previa (`?vista=1`)
Las cuatro rutas de ticket aceptan `?vista=1` (solo el valor exacto `1`, ver `parseVista` en
`src/lib/print/frame.ts`; `vistaUrl` arma la ruta). Con vista el ticket se muestra al ancho del papel
sobre un fondo neutro (el ticket sigue monocromo), sin `window.print()` ni avisos `ready/done` al
marco; un botón "Imprimir" encola la ruta normal (sin vista) con `usePrint`. Se combina con
`?reimpresa=1` y `?org`. El acceso (`loadTicket`) es el mismo. No se probó en navegador.

## Límites y riesgos
- La cola vive en la pestaña: una recarga completa o cerrar la pestaña pierde los trabajos en espera
  (la navegación normal de la app no). Un ticket que se imprimió pero no avisó a tiempo (120 s) se
  marca como fallido: reintentarlo puede duplicarlo (mejor un duplicado que una comanda perdida).
- Los anchos de emoji son una aproximación: una secuencia con ZWJ que la fuente no une puede
  dibujarse más ancha. La limpieza quita los ZWJ de los textos de la venta, así que esas secuencias
  se miden como emoji separados (sin pasarse del ancho).
