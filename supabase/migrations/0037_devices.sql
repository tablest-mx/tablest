-- Dispositivos: cada computadora/tableta vinculada como caja es una fila de `devices`.
--
-- La cookie firmada `caja_device` (v2) lleva el id de esta fila; en cada petición el
-- servidor comprueba con `device_exists` que la fila siga existiendo para ese negocio y
-- sucursal. Borrar la fila corta el acceso del equipo de verdad.
--
-- Reglas:
--   * `org_id` con FK a `orgs` en cascada; `branch_id` con FK compuesta a
--     `branches (org_id, id)` (nunca la sucursal de otro negocio) y en cascada: un equipo
--     de una sucursal borrada deja de valer. `linked_by` con FK compuesta a
--     `memberships (org_id, id)`: si se borra esa membresía, el equipo se conserva sin el dato.
--   * RLS: leer y renombrar (solo la columna `name`) para el dueño o gerente ACTIVO del
--     negocio con cuenta de correo (`is_device_manager`; las cuentas internas de empleado,
--     que entran con PIN, no). Insertar y borrar: solo el servidor (`service_role`).
--   * Guardia (vale también para `service_role`): un equipo no cambia de id, negocio,
--     sucursal ni fecha de vinculación; `linked_by` solo puede quedar en null.
--   * `device_exists` y `touch_device`: `security definer`, `search_path = ''`, solo
--     `service_role`. `device_exists` no revela nada de otros negocios (solo verdadero/falso
--     para la terna exacta).
--   * Bitácora: `access_log.event` es texto libre (sin lista cerrada), así que
--     `device_removed` y `device_renamed` caben sin cambios.

-- ---------------------------------------------------------------------------
-- Tabla
-- ---------------------------------------------------------------------------

create table public.devices (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  branch_id    uuid not null,
  name         text not null
    check (char_length(btrim(name)) between 1 and 60 and char_length(name) <= 60),
  linked_by    uuid,
  linked_at    timestamptz not null default now(),
  last_seen_at timestamptz,
  unique (org_id, id),
  foreign key (org_id, branch_id) references public.branches (org_id, id) on delete cascade,
  foreign key (org_id, linked_by)
    references public.memberships (org_id, id)
    on delete set null (linked_by)
);
create index devices_org_branch_idx on public.devices (org_id, branch_id);

-- ---------------------------------------------------------------------------
-- Guardia
-- ---------------------------------------------------------------------------

create function public.devices_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.id <> old.id
     or new.org_id <> old.org_id
     or new.branch_id <> old.branch_id
     or new.linked_at <> old.linked_at
     or (new.linked_by is not null and new.linked_by is distinct from old.linked_by) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger devices_guard
  before update on public.devices
  for each row execute function public.devices_guard();

revoke all on function public.devices_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- ¿Quien tiene la sesión administra equipos de este negocio?
-- Dueño o gerente activo, y su cuenta no es una cuenta interna de empleado (dominio
-- reservado `@staff.invalid`; basta el dominio: más estricto que la app, que además
-- exige la marca `app_metadata.staff`). SECURITY DEFINER para leer memberships y
-- auth.users sin pasar por su RLS; solo dice algo de la propia sesión.
-- ---------------------------------------------------------------------------

create function public.is_device_manager(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.memberships m
      join auth.users u on u.id = m.user_id
     where m.user_id = (select auth.uid())
       and m.org_id = p_org
       and m.active
       and m.role in ('owner', 'manager')
       and not public.is_staff_email(u.email)
  )
$$;

revoke all on function public.is_device_manager(uuid) from public, anon;
grant execute on function public.is_device_manager(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Privilegios y RLS
-- ---------------------------------------------------------------------------

revoke all on table public.devices from public, anon, authenticated;
grant all on table public.devices to service_role;
grant select (id, org_id, branch_id, name, linked_by, linked_at, last_seen_at)
  on public.devices to authenticated;
grant update (name) on public.devices to authenticated;

alter table public.devices enable row level security;

create policy devices_select on public.devices
  for select to authenticated
  using (public.is_device_manager(org_id));

create policy devices_update on public.devices
  for update to authenticated
  using (public.is_device_manager(org_id))
  with check (public.is_device_manager(org_id));

-- ---------------------------------------------------------------------------
-- Funciones del servidor
-- ---------------------------------------------------------------------------

-- ¿Existe el equipo `p_device` y es de ese negocio y esa sucursal? Una consulta por
-- llave primaria. Con cualquier argumento nulo, falso.
create function public.device_exists(p_device uuid, p_org uuid, p_branch uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select true
       from public.devices d
      where d.id = p_device
        and d.org_id = p_org
        and d.branch_id = p_branch),
    false)
$$;

-- Anota la última vez en uso del equipo, como máximo una vez cada 10 minutos (evita
-- una escritura por cada desbloqueo). Un id inexistente no hace nada.
create function public.touch_device(p_device uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.devices d
     set last_seen_at = now()
   where d.id = p_device
     and (d.last_seen_at is null or d.last_seen_at < now() - interval '10 minutes')
$$;

revoke all on function public.device_exists(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.touch_device(uuid)              from public, anon, authenticated;
grant execute on function public.device_exists(uuid, uuid, uuid) to service_role;
grant execute on function public.touch_device(uuid)              to service_role;
