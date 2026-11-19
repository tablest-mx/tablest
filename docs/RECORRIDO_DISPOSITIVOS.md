# Recorrido de Dispositivos (lista, nombre y eliminar)

Fecha: 2026-11-17 · Fusionado a `main` · Spec
`docs/superpowers/specs/2026-11-17-dispositivos-design.md`, plan `docs/superpowers/plans/2026-11-17-dispositivos.md`.

## Qué se hizo
- **Tabla `devices`** (migración 0037): una fila por computadora o tableta vinculada como caja, con negocio,
  sucursal, nombre (1 a 60 caracteres), quién la vinculó, cuándo y la última vez en uso. RLS: leer y renombrar
  solo el dueño o gerente activo con correo del negocio; crear y borrar solo el servidor.
- **Cookie de vinculación v2**: además de negocio y sucursal lleva el id del equipo. `readDevice` comprueba en la
  base (`device_exists`) que el equipo siga registrado: eliminar la fila corta el acceso del equipo en la siguiente
  petición (no hay lista de empleados ni PIN).
- **Vincular con nombre** (`/caja/link`): campo de nombre con "Caja N" sugerido (el menor N libre de la sucursal);
  desvincular borra la fila y la cookie; la última vez en uso se anota al desbloquear con PIN (máximo cada 10 min).
- **Pantalla `/dispositivos`**: lista con sucursal, quién vinculó y última vez en uso; renombrar y eliminar (con
  diálogo de confirmación).
- **Migración 0038**: el nombre no admite caracteres de control, de ancho cero ni de dirección de texto
  (U+0000–U+001F, U+007F, U+200B–U+200F, U+202A–U+202E, U+2066–U+2069). La app aplica la misma regla
  (`normalizeDeviceName`). Antes de añadir el check se limpian los nombres que ya los tuvieran.

## Decisiones del agente anterior (Tareas 1 a 4)
- **`is_device_manager`**: función de la base que dice si quien pide es dueño o gerente activo con cuenta de correo
  del negocio (las cuentas internas de empleado, que entran con PIN, no cuentan). La usan las políticas de RLS.
- **Disparador `devices_guard`**: vale también para el servidor; un equipo no cambia de id, negocio, sucursal ni fecha
  de vinculación, y `linked_by` solo puede quedar en nulo. Desde el cliente solo se edita el nombre.
- **Re-vincular borra la fila anterior**: un equipo físico es una sola fila en la lista.
- **Cookies v1 invalidadas**: las vinculaciones de antes de esta rama ya no valen. **Hay que re-vincular cada equipo
  una vez** después de desplegar.
- **`cache` de React por petición** en `device_exists`: una página que llama varias veces a `readDevice` hace una
  sola consulta.

## Correcciones de la revisión independiente
1. **Sesión de empleado en un equipo eliminado**: antes, una sesión abierta con PIN seguía viva tras eliminar su
   equipo (el proxy solo revisaba la firma de la cookie). Ahora el proxy consulta `device_exists` para una sesión de
   empleado en la caja de su negocio y, si el equipo ya no existe, cierra la sesión (en todos lados) y manda a
   `/login`. Las sesiones de dueño o gerente con correo no dependen del equipo ni se consulta la base para ellas.
2. **Bloqueo por inactividad**: `DeviceIdleLock` sigue montando el bloqueo para una sesión de empleado aunque el
   equipo se haya eliminado; en ese caso cierra la sesión de inmediato (`lockAction`). Cubre la pantalla que ya
   estaba abierta antes de la siguiente petición.
3. **Re-vincular sin huérfanas**: la fila anterior se borra antes de crear la nueva; un envío simultáneo que ya no la
   encuentra no crea nada. El botón se desactiva mientras envía y React encola los envíos del mismo formulario.
4. **Bitácora**: `device_linked`, `device_unlinked`, `device_removed` y `device_renamed` guardan en `detail` el id y
   el nombre del equipo (recortado a 200 caracteres).
5. **Nombres sin caracteres invisibles** (migración 0038, arriba).

## Límites conocidos
- **Computadora vinculada a un negocio que quien vincula no administra**: si alguien de otro negocio vuelve a vincular
  esa computadora, la fila anterior **se queda** en la lista del primer negocio (quien vincula no tiene autoridad para
  borrarla). La cookie ya apunta al nuevo negocio, así que esa fila no da acceso; el dueño o gerente del primer
  negocio la ve con su "última vez en uso" detenida y debe eliminarla desde `/dispositivos`.
- **(Re-vincular con doble envío: resuelto en la rama `piloto`, migración 0047, `replaces_device_id` único.)**
- **Primer vínculo con doble envío desde dos pestañas a la vez**: sin fila anterior no hay nada que reclamar, así que
  dos pestañas que envían exactamente a la vez pueden crear dos filas (una queda sin cookie). Desde un mismo
  formulario no pasa (botón desactivado y envíos encolados; tras el primero la sesión ya se cerró). La fila sobrante
  se elimina desde `/dispositivos`.
- **Si falla crear la fila nueva al re-vincular**, la anterior ya se borró: la computadora queda sin vincular y se
  muestra "no se pudo"; se vuelve a intentar.
- Si la consulta a `device_exists` falla, para una sesión de empleado cuenta como equipo eliminado (se cierra la
  sesión), igual que `readDevice` trata la falla como "no vinculado".

## Verificado
En el navegador (por el orquestador, base de prueba local):
- Una cookie v1 se rechaza (la computadora queda sin vincular).
- Vincular con nombre; el equipo aparece en la lista.
- Renombrar, con el error de nombre vacío.
- Eliminar con diálogo de confirmación; el equipo eliminado queda sin vincular.

Con pruebas automáticas (Supabase local en Docker): RLS y guardia de `devices`, `device_exists`/`touch_device`,
vincular/desvincular/renombrar/eliminar, doble envío al re-vincular, bitácora con id y nombre, nombres con
caracteres invisibles (en la app y en la base), reglas del proxy para una sesión de empleado con equipo eliminado y
qué bloqueo monta `DeviceIdleLock`.

Cifras al cierre: **103 archivos de prueba, 3292 pruebas pasan, 111 omitidas**; `npx tsc --noEmit` y
`npx eslint src tests` sin errores.

## NO verificado
- La pantalla `/dispositivos` a 320 px.
- "Última vez en uso" a ojo (solo con pruebas automáticas).
- El cierre de la sesión de empleado tras eliminar su equipo (correcciones 1 y 2) no se probó en el navegador; solo
  con pruebas de las reglas.

## Pendiente
- Probar la cámara del checador con HTTPS en la tableta real: `docs/PRUEBA_CAMARA_HTTPS.md`.
- Re-vincular una vez cada equipo tras desplegar (cookies v1 invalidadas).
- (Hecho) Fusionado a `main`.
