# Impresión en la caja (Windows + Chrome)

Guía para que la computadora de la caja imprima la comanda de cocina, la cuenta y el recibo **sin
ventana de impresión**, en una impresora térmica USB (cualquier modelo que Windows reconozca).

> **Estado:** esta guía y el ticket de prueba están hechos, pero **no se han probado con una
> impresora física**. Mary debe probarlo con su impresora antes de depender de ello (ver el último
> apartado). La impresión nunca cambia ventas ni cuentas: si falla, solo aparece un aviso con
> "Reintentar".

## Cómo funciona

TableSt abre el ticket en un marco oculto y le pide a Chrome que imprima. Normalmente Chrome muestra
la ventana de impresión; con la opción `--kiosk-printing` imprime directo en la **impresora
predeterminada** de Windows, sin preguntar. Los tickets van en fila, en el orden en que se pidieron:
puedes enviar a cocina y pasar enseguida a cobrar o volver a las mesas, y la comanda se imprime igual.

> **El modo kiosk (`--kiosk-printing`) es OBLIGATORIO en la caja.** Sin él, mientras la ventana de
> impresión de Chrome está abierta **la pantalla de la caja se queda esperando** (no responde) hasta
> que la cierras, y cada ticket vuelve a abrirla. Con el modo kiosk el ticket sale directo y la
> caja sigue funcionando. Abre la caja siempre desde el acceso directo del paso 3.

## 1. Instalar la impresora y dejarla como predeterminada

1. Conecta la impresora por USB e instala su controlador (el del fabricante). En Windows 11 debe
   verse en **Configuración > Bluetooth y dispositivos > Impresoras y escáneres**.
2. En esa misma pantalla, apaga **"Permitir que Windows administre la impresora predeterminada"**.
   Si está encendido, Windows cambia la predeterminada por la última que usaste y la caja imprimiría
   en otra.
3. Entra a la impresora térmica y pulsa **"Establecer como predeterminada"**.

## 2. Ancho del papel y márgenes en el controlador

1. En la misma pantalla de la impresora abre **Preferencias de impresión** (o **Propiedades de la
   impresora > Preferencias**).
2. **Tamaño de papel:** elige el del rollo que usas: algo como "80 mm" / "Roll Paper 80mm" para
   rollo de 80 mm, o "58 mm" para rollo de 58 mm. Si no existe, crea un tamaño personalizado con
   ese ancho y alto automático (o 297 mm).
3. **Márgenes:** déjalos en 0 (o "sin márgenes"). El ticket ya trae su propio margen.
4. **Escala:** 100 %. Sin "ajustar a la página".
5. En TableSt, **Inicio > Impresión de tickets** (`/settings/impresion`) elige el **mismo ancho**
   que el papel (58 o 80 mm). Si no coinciden, el ticket sale cortado o muy chico.

## 3. Acceso directo de Chrome con `--kiosk-printing`

1. En el escritorio: clic derecho > **Nuevo > Acceso directo**.
2. En "Ubicación del elemento" pega (ajusta la dirección de TableSt por la tuya):

   ```
   "C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk-printing --app=https://tu-dominio.com/caja
   ```

   - Si Chrome está en otra carpeta, usa esa ruta. Rutas comunes:
     `C:\Program Files\Google\Chrome\Application\chrome.exe` o
     `C:\Program Files (x86)\Google\Chrome\Application\chrome.exe`.
   - `--app=...` abre TableSt como aplicación, sin barra de direcciones. Si prefieres una ventana
     normal de Chrome, quita `--app=...` y escribe la dirección al final: `... --kiosk-printing
     https://tu-dominio.com/caja`.
3. Ponle un nombre (por ejemplo "TableSt Caja") y termina. Siempre abre la caja **desde este
   acceso directo**.
4. Si ya tienes un acceso directo de la caja: clic derecho > **Propiedades**, y en **Destino** agrega
   ` --kiosk-printing` (con un espacio antes) **después** de las comillas de la ruta.

**Importante:** si Chrome ya estaba abierto, ignora la opción. **Cierra todas las ventanas de Chrome**
(y, si sigue en la bandeja del sistema junto al reloj, sal desde su icono) y vuelve a abrirlo con el
acceso directo.

## 4. Primer ticket de prueba

1. Abre TableSt desde el acceso directo, entra como dueño o gerente (con correo) y ve a
   **Inicio > Impresión de tickets**.
2. Elige el ancho, escribe el encabezado y el pie, y pulsa **Guardar**. Si el negocio tiene nombre
   comercial (**Ajustes > Negocio**), la cuenta y el recibo imprimen ese nombre arriba y el encabezado
   solo se usa cuando no hay nombre comercial; la vista previa muestra lo mismo que saldrá.
3. Pulsa **Imprimir prueba**. Debe salir un ticket con el encabezado, una fila de números del 1 al 0
   y los bordes `<` y `>`. Si ves los dos bordes completos, el ancho y los márgenes están bien.
4. Prueba también una comanda (envía una ronda a cocina), una cuenta y un recibo.

## Ver un ticket sin imprimirlo (`?vista=1`)
Para revisar cómo queda un ticket sin gastar papel, abre su ruta con `?vista=1` al final (por ejemplo
`/imprimir/recibo/<id>?vista=1`, `/imprimir/comanda/<id>/<ronda>?reimpresa=1&vista=1` o
`/imprimir/prueba?org=<negocio>&vista=1`). El ticket se ve en pantalla al ancho exacto configurado
(58 u 80 mm) sobre un fondo gris que deja ver el borde del papel, con el rótulo "Vista previa — no se
imprime". No llama a la impresora. El botón **Imprimir** manda el ticket normal a la cola de impresión.
Pide el mismo acceso que sin `?vista`. Solo vale `vista=1`; cualquier otro valor imprime como siempre.

## Si no imprime

- **No pasa nada y aparece "No se pudo imprimir"** (abajo de la pantalla, en cualquier pantalla):
  revisa que la impresora esté encendida, con papel y la tapa cerrada, y pulsa **Reintentar** (vuelve
  a mandar los tickets que fallaron). **Cerrar** los descarta.
- **Sale la ventana de impresión de Chrome y la caja deja de responder**: la opción no se aplicó.
  Cierra o cancela esa ventana (la caja vuelve a responder), cierra todo Chrome y ábrelo de nuevo
  desde el acceso directo con `--kiosk-printing` (paso 3). No trabajes así: cada ticket detiene la
  caja hasta cerrar la ventana.
- **Imprime en otra impresora (o en PDF)**: la predeterminada de Windows no es la térmica
  (paso 1). Apaga "Permitir que Windows administre la impresora predeterminada".
- **La cola de impresión está detenida**: **Configuración > Impresoras y escáneres > la impresora >
  Abrir cola de impresión**; cancela los trabajos atascados y quita "Pausar impresión" o "Usar
  impresora sin conexión" del menú **Impresora**.
- **Se enciende la impresora pero no sale nada**: prueba otro cable o puerto USB y revisa que el
  controlador sea el del fabricante (no uno genérico).
- Mientras se resuelve, vender y mandar a cocina siguen funcionando: la impresión nunca los
  bloquea. La comanda se puede reimprimir por ronda (desde la cuenta o desde la venta, sale marcada
  **REIMPRESA** con la hora en que se envió) y el recibo desde la venta.

## Si sale cortado o chico

- **Cortado a la derecha o a la izquierda**: el ancho de TableSt (58/80 mm) es mayor que el papel
  real o el controlador tiene márgenes. Confirma el ancho del papel (paso 2) y márgenes en 0.
- **Muy chico o pegado a un lado**: el tamaño de papel del controlador es más ancho que el rollo.
  Escoge el tamaño de 58/80 mm correcto.
- **Salen hojas en blanco o mucho papel de más**: el alto del papel en el controlador es fijo.
  Usa alto automático, "rollo continuo" o el tamaño 80 mm x 297 mm.
- **Si el ticket de prueba pierde los bordes `<` `>` o los números 1 al 0**, el problema es el papel
  o los márgenes, no TableSt. Corrige y vuelve a imprimir la prueba.
- Si Chrome muestra "Márgenes" o "Escala" propios (solo al imprimir sin `--kiosk-printing`):
  márgenes **Ninguno**, escala **100**, y apaga **Encabezados y pies de página**. Chrome recuerda
  lo último usado.

## Pendiente: prueba con la impresora de Mary

Esto no se ha podido comprobar sin la impresora real. Mary debe probar, con su impresora y su rollo:

1. Que **Imprimir prueba** salga completo (con los bordes `<` y `>`) en 58 u 80 mm, según su rollo.
2. Que **Enviar a cocina** saque la comanda de la ronda sin ventana de impresión, también si pasa
   enseguida a **Cobrar**; y que **Cobrar** sin haber enviado saque la comanda de lo pendiente.
3. Que **Imprimir cuenta** y **Imprimir recibo** salgan legibles, con acentos y el signo de pesos.
4. Que **Reimprimir comanda** funcione desde la cuenta.
5. Si el texto sale desalineado o los acentos no salen bien, anotar el modelo de la impresora y una
   foto del ticket para ajustarlo.
