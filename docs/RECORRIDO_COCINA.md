# Recorrido de la pantalla de cocina

Fecha: 2026-11-18 · Rama `cocina`, **pendiente de fusionar a `main`** · Diseño
`docs/superpowers/specs/2026-11-18-pantalla-de-cocina-design.md` y plan
`docs/superpowers/plans/2026-11-18-pantalla-de-cocina.md` · Guía para el dueño `docs/COCINA.md`.

## Qué se hizo
- **Modalidad por negocio** (migración 0041, `kitchen_settings`): **Impresora** (la de siempre) o
  **Tablet**. La cambian dueño o gerente con correo en `/settings/cocina`; al cambiarla, un aviso
  explica qué pasa con las rondas abiertas y con las ventas directas.
- **Puesto Cocina** (0042): rol `cook` con PIN y permiso `kitchen.manage`; el cocinero solo entra a
  `/cocina` (el proxy lo devuelve ahí desde cualquier otra ruta mientras tiene sesión).
- **Rondas de cocina** (0043, `kitchen_rounds`): una fila por cuenta y ronda enviada, creada por un
  disparador en la MISMA transacción del envío o del cobro, solo en modalidad Tablet. Estados
  Nueva → En preparación → Lista y Deshacer un paso, con versión (`stale` si otra tablet ganó).
- **Pantalla `/cocina`**: tarjetas por ronda (la más antigua primero), urgencia con texto y color,
  franja de Entregadas, pantalla completa, pantalla encendida donde el navegador lo permite, sondeo
  cada 4 s. Mesero y caja ven el estado de cada ronda en la cuenta.

## Correcciones de la revisión independiente
1. **Salida del cocinero** (G1): botón **Bloquear** en `/cocina` para empleados con PIN (la misma
   `lockAction` que "Cambiar usuario" en la caja: cierra la sesión y deja la tablet en la pantalla
   de PIN). La pantalla del cocinero ya no queda sin bloqueo: se bloquea sola tras **10 horas** sin
   actividad (`KITCHEN_IDLE_LOCK_MS`). Sin sesión, `/caja/unlock` y `/login` se abren normalmente.
   El teclado de PIN sigue listando a los cocineros en todas las computadoras del negocio: los
   equipos no tienen tipo (caja o cocina), así que no hay forma simple y segura de separarlos
   (ver `docs/PRE_PRODUCCION.md`).
2. **Sucursal en el cambio de estado** (G2, migración 0044): `set_kitchen_round_status` recibe
   `p_branch`, exige que sea del negocio y solo encuentra rondas de esa sucursal; la firma vieja se
   eliminó. La app manda la sucursal del equipo del cocinero.
3. **Impresión según lo que hizo la base** (G3): al enviar o cobrar, la comanda se imprime si la
   ronda enviada NO tiene fila en `kitchen_rounds` (o la lectura falla), en lugar de leer la
   modalidad después; si cambiaba en ese intervalo, la comanda se perdía.
4. **Rondas cobradas al cerrar el turno** (G4, migración 0045): el tablero incluye también las rondas
   que no están Listas de turnos de esa sucursal cerrados en las últimas 12 horas.
5. **Error de lectura en el proxy** (G5): si leer el puesto o el registro del equipo falla (tras un
   reintento), el proxy responde "no disponible" (503) sin cerrar la sesión del empleado; solo la
   cierra si la base confirma que no hay membresía activa o que el equipo se eliminó.
6. **Menores** (G6): si la modalidad no se puede leer pero el tablero sí, se muestran las tarjetas
   con la última modalidad conocida; el sondeo descarta un resultado viejo antes de tocar el aviso
   de "sin conexión"; `aria-live="polite"` en el contador de pendientes; hora de "Lista" en
   `text-base`.
7. **Pruebas que faltaban** (G7): anular una línea tras enviarla no dispara el gancho; ronda cobrada
   pendiente al cerrar turno; proxy con errores de lectura simulados; salida del cocinero.

## Verificado en navegador (por el orquestador, antes de la revisión)
- Modalidad **Tablet** guardada en `/settings/cocina`.
- Cocinero con PIN entra directo a `/cocina`.
- "Enviar a cocina" en modalidad Tablet no imprime y crea una ronda **Nueva**; la cuenta la muestra.
- **Empezar**, **Lista** y **Deshacer** actualizan la base.
- El cocinero que abre `/caja/ventas`, `/dashboard` o `/imprimir` vuelve a `/cocina`.

## NO verificado
- Nada de las correcciones de la revisión se probó en navegador (botón Bloquear, inactividad de
  10 h, aviso en `/settings/cocina`, respuesta 503 del proxy): solo pruebas automáticas.
- Anchos de 320 y 768 px, tema oscuro.
- Dos tablets a la vez sobre la misma ronda (cubierto solo por pruebas de base).
- Tablet real (pantalla encendida, pantalla completa, red inestable).

## Pruebas al cierre
- `npx vitest run`: **127 archivos, 3688 pruebas pasan, 120 omitidas** (antes de la revisión:
  125 archivos, 3659 pasan, 120 omitidas), con `supabase db reset` previo.
- `npx tsc --noEmit` y `npx eslint src tests` limpios; `npm run build` compila.
