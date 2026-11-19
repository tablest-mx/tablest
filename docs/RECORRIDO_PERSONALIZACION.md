# Recorrido de Personalización (nombre comercial y logo del restaurante)

Fecha: 2026-11-18 · Rama `personalizacion`, **pendiente de fusionar a `main`** · Diseño
`docs/superpowers/specs/2026-11-19-personalizacion-design.md` y plan
`docs/superpowers/plans/2026-11-19-personalizacion.md` (el plan dice que la versión de ticket se
genera a 384 o 576 puntos según el papel: ya no es así, ver hallazgo 4).

## Qué se hizo
- **Perfil del negocio** (migración **0046**, `business_profile`): nombre comercial opcional (1..60,
  sin caracteres invisibles ni de dirección de texto) y las rutas del logo en dos versiones. Lo lee
  todo miembro activo; lo escribe solo dueño o gerente con correo (`set_business_profile`). Bucket
  PRIVADO `business-logos` (solo WebP y PNG, 2 MB), sin escritura de clientes: sube y borra solo el
  servidor con la clave de servicio.
- **Logo** (`src/lib/branding/images.ts`): PNG, JPG, WebP o SVG. Se decodifica y se reencodea:
  color WebP de a lo sumo 512 px (pantallas) y monocromo PNG de 1 bit de a lo sumo 384 × 256 puntos
  con tramado de Atkinson (tickets). El SVG nunca se guarda ni se sirve: se rasteriza.
- **Pantalla `/settings/negocio`** (dueño/gerente) con vista previa en pantalla y en ticket.
- **Marca en pantallas**: tablero, caja y pantalla de PIN muestran logo y nombre del restaurante;
  el título de la pestaña lleva el nombre en las pantallas del negocio.
- **Tickets**: la cuenta, el recibo y el ticket de prueba llevan el logo monocromo arriba (la
  comanda nunca); encabezado = nombre comercial > encabezado de Impresión > nombre del negocio.
- Marca de la plataforma Table St. (logo, íconos) en las pantallas públicas.

## Hallazgos de la revisión independiente (corregidos)
1. **DoS con SVG (importante).** Un SVG comprimido con gzip (svgz, firma `1f 8b`) saltaba la
   revisión de entidades y se expandía dentro de librsvg (68 KB → 28 MB: ~18 s y ~3,5 GB).
   Corrección: se rechazan sin abrirlos los contenedores comprimidos (gzip, zip, bzip2, xz, zstd,
   7z); un SVG debe ser texto que empieza con `<` (tras BOM UTF-8 y espacios); tope de 512 KB para
   SVG (2 MB sigue siendo el tope de raster). **Hallazgo propio al medir:** el `timeout` de sharp NO
   detiene a librsvg mientras dibuja (con `timeout` de 2 s, un SVG de 144 KB con filtros siguió 23 s;
   uno de 2 KB con `<use>` anidados no terminó nunca). Por eso el SVG se dibuja en un **proceso hijo**
   de Node (`src/lib/branding/svg-raster.ts`) que se mata a los 5 s (`too_big`); un hilo no sirve
   porque terminarlo no detiene el trabajo nativo. Los raster usan `timeout` de 5 s de sharp. La
   imagen se decodifica UNA vez (a 512 px, EXIF aplicado) y de ese mapa salen color y mono. El
   servicio procesa como mucho 2 logos a la vez (`createLimiter(2)`). Pruebas:
   `tests/lib/branding-dos.test.ts` (svgz bomba, svgz con entidades, zip/bzip2/xz/zstd, UTF-16, SVG
   de más de 512 KB, SVG de 15 000 elementos, `<use>` anidado cortado a los 5 s, semáforo).
2. **Pantalla de PIN.** Firmaba con la clave de servicio el perfil completo (color y mono) por 15
   min. Ahora `getDeviceBrand(admin, orgId)` lee solo nombre y ruta del logo de color y firma solo
   ese archivo por **120 s**. El comentario de `service.ts` se corrigió; el de 0046 (líneas 20-22)
   no se editó (migración aplicada): la excepción queda anotada en `docs/PRE_PRODUCCION.md`.
3. **Título de la pestaña.** `generateMetadata` leía el perfil y firmaba dos URLs en cada página,
   incluidas `/`, `/login`, `/register`, `/caja/unlock` e `/imprimir/*`. Ahora el proxy pone la ruta
   en la cabecera `x-ts-pathname` (siempre la pisa) y `resolveTitle` (`src/lib/branding/title.ts`)
   devuelve "Table St." sin consultar en esas rutas y en `/dev`; en las demás lee solo el nombre
   (`getBusinessDisplayName`, sin Storage). Sin cabecera: lectura de nombre, como antes.
4. **Versión de ticket siempre a 384 puntos.** Se generaba al ancho del papel al subir (576 a 80
   mm) y al cambiar a 58 mm se remuestreaba con muaré. Ahora se genera siempre a lo sumo 384 puntos
   (48 mm): cabe en 58 y 80 mm y en 80 mm sale centrada a su ancho natural. **Decisión para logos
   ya subidos a 576:** no se regeneran (el original no se guarda); `logoWidthMm` los limita a 48 mm
   y se dibujan pixelados, sin suavizar. Se ven más chicos: volver a subir el logo. Solo existen en
   bases locales de esta rama (no fusionada).
5. **UI.** El logo del restaurante va sobre `rounded-lg bg-logo-bg p-1` (token nuevo `logo-bg`,
   blanco en los dos temas) en `BusinessMark` y en la vista previa del formulario: un logo oscuro
   con transparencia ya no desaparece en tema oscuro. `BusinessMark` usa `alt=""` (el nombre va al
   lado); la vista previa conserva `alt` con el nombre. El campo del formulario se llena con
   `commercialName` (antes quedaba vacío si era igual al nombre del negocio).
6. **Huérfanos.** `scripts/brand/sweep-orphans.mjs` lista (y con `--delete` borra) archivos del
   bucket que ninguna fila apunta o de negocios que ya no existen; no toca archivos de menos de 60
   min (subidas en curso) y se puede acotar con `--org`. No hay flujo de borrado de negocio: queda
   pendiente en `docs/PRE_PRODUCCION.md`. **Lectura del bucket:** se mantiene para todo miembro
   activo (cajero y mesero firman el logo con su sesión en caja y tickets); restringirla a
   dueño/gerente obligaría a firmar con la clave de servicio en esas pantallas. Prueba de cajero,
   mesero y otro negocio en `tests/db/brand_sweep.test.ts`.
7. **Pruebas de comportamiento.** La espera del logo del ticket pasó a una función pura
   (`src/lib/print/logo-wait.ts`): sin logo, carga, `onError`, 5 s con temporizadores simulados y
   eventos tardíos; cambio de papel 80 → 58 mm con `TicketView` renderizado; `BusinessMark` y
   `BusinessForm` renderizados (contenedor claro, `alt`, nombre comercial igual al del negocio).

Al cierre de las correcciones: **3866 pruebas pasan, 123 omitidas (138 archivos)**; `tsc`, `eslint`
y `npm run build` limpios. Sin migraciones nuevas (no hizo falta 0047).

## Verificado en navegador
TODO (orquestador): completar con lo probado en navegador tras estas correcciones.

## No verificado aún
- **Impresora real**: el logo monocromo no se ha impreso en papel (ni a 58 ni a 80 mm).
- El proceso hijo del SVG en el alojado: necesita poder lanzar `node` y encontrar `sharp` en
  `node_modules` del directorio de trabajo (si no, todo SVG sale `not_image`; PNG/JPG/WebP siguen).
- La cabecera `x-ts-pathname` del proxy solo se probó por código y compilación, no en navegador.

## Límites
- Las URLs firmadas del logo duran 15 min (2 min en la pantalla de PIN): una pantalla abierta más
  tiempo conserva la imagen ya cargada, pero una carga nueva falla y queda solo el texto.
- Archivos huérfanos posibles si falla un borrado en Storage: barrido manual o programado.
- Cualquier miembro activo puede listar la carpeta `<org_id>/` de su negocio (ver hallazgo 6).
