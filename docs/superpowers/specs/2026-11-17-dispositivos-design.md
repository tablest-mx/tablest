# Dispositivos (versión ligera con eliminar) — diseño

Fecha: 2026-11-17 · Aprobado por Luis en el chat el mismo día · Rama `dispositivos-https` (cortada de `main`).

## Intención
Mary Kekas (y quien administre una sucursal) necesita ver qué computadoras/tabletas están vinculadas como caja, ponerles
nombre y poder eliminar una (equipo perdido, reemplazado o que ya no se usa). Hoy la vinculación es solo una cookie firmada
(`caja_device`, `src/lib/auth/device.ts`): no hay lista, nombre ni forma de quitar un equipo desde otro lado.

## Metas
- Pantalla "Dispositivos" para dueño/gerente con: nombre, sucursal, quién vinculó y cuándo, última vez en uso.
- Renombrar un equipo.
- **Eliminar** un equipo: deja de funcionar de verdad (no muestra empleados, no acepta PIN, la caja lo trata como no vinculado).
- Al vincular, pedir un nombre (por defecto "Caja N").

## No metas / antimetas
- No distinguir caja de tableta de mesero, no límite de equipos por sucursal.
- Antimeta: una lista que mienta. Eliminar un equipo SIN cortar su acceso está prohibido.
- No tocar ventas, turnos ni checadas ya hechas desde el equipo eliminado.

## Restricciones
- Multi-tenant: un negocio solo ve y edita sus equipos; solo dueño/gerente activo con sesión de correo (las cuentas internas de
  empleado no).
- Las cookies actuales (formato v1, sin identificador) dejan de valer: hay que volver a vincular cada equipo una vez
  (Mary aún no está en producción, costo nulo). Acordado con Luis.
- Mismas convenciones del proyecto: migraciones numeradas (siguiente 0037), RLS, pruebas de base, es/en, estilo D, 44 px.

## Enfoques considerados
1. Solo registro (lista y nombre) sin cortar acceso — descartado por Luis al pedir el botón de eliminar.
2. **Elegido:** tabla `devices` + cookie v2 con el id del equipo; cada lectura del dispositivo comprueba que la fila exista.
   Una consulta indexada por petición; eliminar = borrar la fila.
3. Lista de revocación (cookie válida salvo que esté en lista negra) — descartado: crece sin límite y los equipos sin
   registro seguirían valiendo.

## Diseño
- **Base:** `devices(id uuid pk, org_id, branch_id, name text 1..60, linked_by_membership_id, linked_at, last_seen_at)`.
  RLS: lectura y actualización de `name` solo para dueño/gerente activo del negocio; inserción y borrado por servidor
  (service role) o por función `security definer` con la misma verificación. Comprobación de existencia del equipo por función
  de servidor que no filtra datos de otros negocios.
- **Cookie v2:** `{v:2, o, b, d(deviceId), t}`. `verifyDevice` sigue sin lanzar; v1 devuelve `null`. `readDevice` (src/lib/auth/session.ts)
  además confirma en la base que el equipo existe y pertenece a ese negocio/sucursal; si no, la computadora se trata como
  no vinculada (misma salida que hoy para "sin vincular").
- **Vincular:** `linkDeviceAction` crea la fila con el nombre del formulario, firma la cookie v2 y registra `device_linked`.
  `unlinkDeviceAction` (desde la propia computadora) borra su fila y su cookie.
- **Última vez en uso:** se actualiza al desbloquear con PIN, como máximo cada 10 minutos por equipo.
- **Pantalla** `/dispositivos` (ruta de administración, enlace desde el tablero): lista, renombrar en línea, "Eliminar" con
  confirmación ("Este equipo dejará de funcionar y habrá que volver a vincularlo"); eliminar registra `device_removed`
  en `access_log`.
- **Qué pasa con un equipo eliminado:** su siguiente petición lo manda a `/caja/link`; no puede listar empleados ni probar PIN.

## Pruebas exigidas
- Equipo eliminado: `readDevice` devuelve no vinculado; el PIN no se acepta; la lista de empleados no se muestra.
- Aislamiento: dueño de A no ve, renombra ni elimina equipos de B; empleado con PIN no puede administrar equipos.
- Cookie v1 y cookies alteradas/vencidas/con id de otro negocio: no valen.
- Nombre: vacío, > 60, espacios; por defecto "Caja N" sin repetir.
- `last_seen_at` no se actualiza más de una vez por 10 minutos.

## Para el constructor
Decidir el detalle de la función de comprobación y su costo (consulta indexada por petición; evitar N consultas por request),
la ubicación exacta de la pantalla y los textos es/en. Migración, cookie y `readDevice` deben ir juntos y con modelo de mayor
capacidad (acceso y seguridad); la pantalla puede ir en otro paso.
