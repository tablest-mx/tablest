# Impresión en la caja (Windows + Chrome)

Guía para que la computadora de la caja imprima la comanda de cocina (enviada desde cualquier aparato,
ver "Estación de impresión"), la cuenta y el recibo **sin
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

## Estación de impresión (comandas desde cualquier aparato)

Desde la Etapa 1 de impresión por estaciones (migración 0057), **la comanda ya no se imprime en el
aparato donde se toca "Enviar a cocina"**. El mesero la manda desde su celular o tablet, la base crea un
trabajo de impresión en una cola y la **estación** (la computadora de la caja con la impresora) lo toma
e imprime. Así el mesero no necesita impresora ni Chrome en modo kiosk.

> **No probado con la impresora física.** Todo lo de esta sección se verificó con pruebas automáticas y
> en el navegador contra la base local (la cola, el reclamo, los estados y los avisos). **Nunca se ha
> impreso un ticket real con la impresora de Mary**; ver "Pendiente" al final.

### Qué hace falta en la caja
1. La impresora térmica de 80 mm de Mary Kekas (modelo de ele-gate.com: USB, LAN y Bluetooth) conectada
   **por USB** a la computadora de la caja, instalada y **predeterminada** (pasos 1 y 2). Los puertos LAN y
   Bluetooth no se usan en esta etapa.
2. Chrome abierto con `--kiosk-printing` (paso 3). Es obligatorio también para la estación: sin él Chrome
   pide confirmar cada comanda.
3. Abrir `/estacion` en esa computadora (por ejemplo en una pestaña o ventana junto a la caja:
   `https://tu-dominio.com/estacion`) con la sesión del cajero, gerente o dueño, y **dejarla abierta**
   durante el servicio. La computadora debe estar vinculada a la sucursal (como para usar la caja). En
   esta etapa hay una sola estación por sucursal, **"Cocina"** (la crea la migración; no hay que
   configurarla).
4. **No ocultes la pestaña**: si `/estacion` queda en segundo plano (otra pestaña al frente o la ventana
   minimizada) se pone **"En pausa"**, no imprime y no cuenta como en línea. Lo más simple es una ventana
   propia (`--app=https://tu-dominio.com/estacion`) visible junto a la caja. La pantalla no se bloquea por
   inactividad corta (queda encendida como la tableta de cocina).

La pantalla muestra: **En línea** / **Sin conexión con el servidor**, **Esperando comandas** o
**Imprimiendo…**, los pendientes, cuántas imprimió, el último ticket y, si algo falló, **"No se
imprimieron"** con **Reintentar**. Dueño y gerente con correo también ven **Imprimir prueba**.

### Qué ve el mesero
En la cuenta, bajo cada ronda enviada aparece **Impresión:** con su estado, que se actualiza solo cada 5 s:
- **En cola**: la comanda espera a que la estación la tome.
- **Estación sin conexión**: la estación no ha dado señal en unos 45 s (pestaña cerrada u oculta, PC
  apagada, sin internet). **La ronda sí quedó enviada** y la comanda se imprimirá sola cuando la estación
  vuelva. Avisa a la caja.
- **Imprimiendo** y **Impreso**: todo bien.
- **Falló** con **Reintentar**: tras 3 intentos sin imprimir. Pulsar **Reintentar** la vuelve a poner en
  cola. También puede reimprimir una ronda (sale marcada **REIMPRESA**).

La impresión nunca cambia ventas, cuentas ni cobros ni los bloquea.

### Si la estación está sin conexión o falla
1. Revisa en la computadora de la caja que `/estacion` siga abierta, visible y que diga **En línea**. Si la
   cerraron, ábrela de nuevo: **las comandas en espera se imprimen solas** al volver (no se pierden).
2. Revisa la impresora (encendida, con papel, tapa cerrada, predeterminada; ver "Si no imprime").
3. Si la pantalla muestra **No se imprimieron**, pulsa **Reintentar** ahí o en la cuenta.
4. Si no se arregla pronto, dicta la comanda a cocina y resuelve después; la venta no se detiene.
5. Si sale la ventana de impresión de Chrome en la estación, no se aplicó `--kiosk-printing` (paso 3).

### Cuenta y recibo siguen locales y solo con permiso de cobro
**Imprimir cuenta** e **Imprimir recibo** se siguen imprimiendo en el aparato de quien los pide, con el
flujo de siempre (marco oculto), así que sirven en la computadora de la caja con su impresora. Cambia
quién puede: solo con **`payment.take`** (cajero, gerente, dueño). El mesero **no ve** esos botones y
abrir `/imprimir/cuenta/<id>` o `/imprimir/recibo/<id>` sin ese permiso se rechaza. La comanda
(`/imprimir/comanda`) sigue pidiendo `order.manage`. Es normal: un celular de mesero no imprime cuentas.

### Pendiente: prueba con la impresora de Mary
Además de la lista del final de esta guía, con la impresora real hay que comprobar:
1. Que `/estacion` en la PC de la caja (con `--kiosk-printing` y la impresora de 80 mm predeterminada)
   imprima sola la comanda enviada desde el celular de un mesero, sin ventana de impresión.
2. Que al cerrar `/estacion` el mesero vea **Estación sin conexión** y que al reabrirla se imprima lo que
   quedó en espera, sin duplicados.
3. Que **Reintentar** funcione tras apagar la impresora o quitarle el papel.
4. Que la comanda y la cuenta salgan en el mismo rollo sin que se mezclen cuando coinciden.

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
2. Que **Enviar a cocina** (desde la caja y desde el celular de un mesero) saque la comanda de la ronda
   por la estación `/estacion` sin ventana de impresión, también si pasa enseguida a **Cobrar**; y que **Cobrar** sin haber enviado saque la comanda de lo pendiente.
3. Que **Imprimir cuenta** y **Imprimir recibo** salgan legibles, con acentos y el signo de pesos.
4. Que **Reimprimir comanda** funcione desde la cuenta.
5. Si el texto sale desalineado o los acentos no salen bien, anotar el modelo de la impresora y una
   foto del ticket para ajustarlo.
