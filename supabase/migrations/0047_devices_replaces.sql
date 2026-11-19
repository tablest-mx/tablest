-- Dispositivos: un re-vínculo solo puede reemplazar una vez a un mismo equipo.
--
-- Al re-vincular una computadora, la acción borra la fila anterior y crea la nueva. Si el
-- formulario se envía dos veces a la vez desde el mismo navegador, las dos peticiones llevan
-- la MISMA cookie vieja: la segunda llega cuando la fila vieja ya no existe, la toma por una
-- computadora sin vincular y crearía una segunda fila (una huérfana). `replaces_device_id`
-- guarda el id del equipo que la fila nueva reemplazó (sin llave foránea: la fila vieja ya no
-- existe) y un índice único parcial por negocio hace que solo UNA fila pueda reemplazarlo.
-- La segunda inserción choca con el índice (23505) y la app la trata como duplicado.
--
-- Solo el servidor (`service_role`) lo escribe y lo lee; `authenticated` conserva su
-- `select` por columnas de 0037, que no incluye esta columna.

alter table public.devices add column replaces_device_id uuid;

create unique index devices_replaces_device_uniq
  on public.devices (org_id, replaces_device_id)
  where replaces_device_id is not null;
