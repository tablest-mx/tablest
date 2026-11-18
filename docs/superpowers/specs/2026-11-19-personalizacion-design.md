# Personalización del negocio y marca Table St. — diseño

Fecha: 2026-11-19 · Rama `personalizacion` (cortada de `main`) · Estado: pendiente de aprobación de Luis.

## Intención
Dos marcas conviven: la de la plataforma (**Table St.**, con logo y eslogan elegidos por Luis) y la de cada restaurante (nombre y logo que
sube el dueño). Hoy el nombre "Table St." es provisional (`src/config/app.ts`) y el negocio solo guarda su nombre.

## Marca de la plataforma (decidido por Luis)
- Logo: `public/brand/table-st-logo.webp` (mesa turquesa con tablet y señal, "Table St." en tinta y turquesa).
- Eslogan: **"Tu restaurante, bajo control."**
- Colores de marca (muestreados del logo): turquesa `#08B1AA`, tinta `#20272B`. Son del logo y de detalles grandes (el turquesa
  sobre blanco no cumple contraste para texto pequeño). La interfaz conserva el verde del estilo D (`#186D5A`, contraste verificado),
  de la misma familia: decisión mía, a confirmar con Luis. `accent-bright` puede alinearse al turquesa de marca.
- Dónde aparece: inicio de sesión, registro de dueños, pantalla de entrada (`/`), ícono de pestaña (favicon) y pie discreto
  "Table St. · Tu restaurante, bajo control." en pantallas de administración. `APP_NAME` pasa a "Table St." con eslogan en
  `src/config/app.ts` (`APP_TAGLINE`).

## Marca del restaurante (la sube el dueño)
- **Datos:** nombre comercial del restaurante (por defecto el nombre del negocio) y logo opcional.
- **Dónde se ve:** título de la pestaña (nombre del restaurante), tablero y encabezado de las pantallas de caja y de PIN (logo +
  nombre), y encabezado de los tickets (comanda no; cuenta y recibo sí, con nombre y logo).
- **Precedencia del encabezado del ticket:** nombre comercial > encabezado definido en Impresión > nombre del negocio (la vista previa de `/settings/impresion` muestra el mismo resultado).
- **Logo:** PNG/JPG/WebP/SVG hasta 2 MB; el servidor lo valida y normaliza con `sharp` (máx. 512 px de lado) a WebP para pantalla y
  a una versión **monocroma 1 bit** (blanco/negro con umbral y tramado) para la impresora térmica, de ancho máximo = 384 puntos
  (58 mm) / 576 (80 mm) según el papel configurado.
- **Dónde se configura:** pantalla `/settings/negocio` (dueño/gerente con correo) con nombre, subir/quitar logo y vista previa en
  pantalla y en ticket; reutiliza el patrón de `/settings/impresion`.

## Metas
- La app muestra la marca Table St. donde la gente entra y la del restaurante donde trabaja.
- Los tickets imprimen nombre y logo del negocio sin romper el ancho del papel ni la impresión de texto.

## No metas / antimetas
- Colores propios por restaurante, dominio propio y temas personalizados: fuera de alcance.
- Antimeta: logos que rompan el diseño o la impresión (tamaños enormes, SVG con scripts, imágenes corruptas).
- Antimeta: un logo ajeno accesible a otros negocios.

## Restricciones y seguridad
- Almacenamiento: bucket nuevo `business-logos` (lectura pública solo por ruta no adivinable por negocio, escritura solo por
  servidor), siguiendo `0013_catalog_storage.sql`; límites de tamaño/tipos en base y servidor.
- SVG se rasteriza con `sharp` (nunca se sirve SVG del cliente) para evitar scripts.
- Tabla `business_profile(org_id pk, display_name text 1..60, logo_path text null, logo_mono_path text null, updated_at)` con RLS:
  lectura para miembros activos del negocio, escritura solo por función (dueño/gerente sin cuenta interna), patrón de `0039`/`0040`.
- Sin Realtime; es/en; estilo D; 44 px; pruebas guardia de `tests/lib/design/*`.

## Enfoques considerados
1. **Tabla `business_profile` + bucket de logos + versión monocroma generada al subir — elegido.**
2. Guardar el logo en base64 dentro de la fila — descartado: engorda consultas y la sesión de caja lo leería siempre.
3. Convertir a monocromo al imprimir en el navegador — descartado: resultado distinto por equipo y más lento.

## Impresión del logo en el ticket
La vista de ticket (`/imprimir/*`) muestra el logo monocromo centrado sobre el nombre, con `image-rendering: pixelated` y ancho
exacto en puntos; en la vista previa (`?vista=1`) también. Si no hay logo o falla la carga, se imprime solo el texto.

## Pruebas exigidas
- Subida: tipos y tamaños válidos/ inválidos, SVG con script, imagen corrupta, imagen muy grande, doble subida y quitar.
- Aislamiento: un negocio no lee ni cambia el perfil/logo de otro; empleado con PIN no escribe.
- Conversión: la versión monocroma solo tiene píxeles blancos/negros y respeta el ancho de 58/80 mm.
- Textos: nombre del restaurante en título, tablero y ticket; sin nombre cae al del negocio.

## Para el constructor
Decidir el mecanismo de la ruta pública del logo (URL firmada vs. ruta no adivinable), el algoritmo de umbral/tramado, y generar el
favicon (`app/icon.png` / `favicon.ico`) a partir del logo. Base y subida con modelo de mayor capacidad; pantallas con Sonnet.
