-- Bloque 4, Tarea 1: reloj checador. Permisos del reloj, personas que checan
-- (`staff_members`), registros de entrada y salida (`time_entries`), reglas de asistencia
-- por sucursal (`attendance_settings`), fallos de PIN de checada (`clock_pin_failures`),
-- bucket privado de fotos (`clock-photos`) y las funciones `clock_punch`, `staff_upsert`,
-- `staff_set_active` y `staff_set_pin`.
--
-- Reglas (especificación del Bloque 4, secciones 1, 2 y 5; plan, Global Constraints):
--   * Tablas con `org_id` (FK a `orgs` en cascada), `branch_id` con FK compuesta a
--     `branches (org_id, id)`, RLS activado, `revoke all` y solo `grant select` a
--     `authenticated` (por columnas en `staff_members`: el hash del PIN no se lee).
--   * Lectura de personas y checadas solo con `clock.view` (o `staff.manage` para
--     personas): son datos personales, un mesero no los ve por la API.
--   * Disparadores de guardia `security definer`, por columnas (viejo contra nuevo), que
--     valen también para `service_role` y solo dejan borrar cuando el negocio ya no
--     existe (cascada de `orgs`). `time_entries` es solo inserción: lo único que se
--     puede cambiar es quitar la ruta de la foto.
--   * Toda escritura pasa por funciones `security definer`, `search_path = ''`. Las de
--     sesión comprueban `_caller_membership` + `has_permission` y la sucursal; la de
--     dispositivo (`clock_punch`) y la interna (`_attendance_settings`) son solo de
--     `service_role`.
--   * Errores (message exacto): forbidden (42501); invalid, not_found, conflict (P0001).
--     `clock_punch` no lanza por PIN: devuelve `{status}` para que el fallo quede contado.
--   * Bloqueo: candado de sucursal (`clock_punch`) → persona (`for update`) → registros.

-- ---------------------------------------------------------------------------
-- Permisos del reloj
-- ---------------------------------------------------------------------------

insert into public.permissions (key) values
  ('clock.view'),
  ('clock.correct'),
  ('clock.export'),
  ('schedule.manage');

-- Mismo cuerpo y propiedades que en 0023: el dueño recibe todo y el gerente todo menos
-- `settings.manage` (así reciben los cuatro permisos nuevos); cajero y mesero, no.
create or replace function public.seed_role_permissions()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into public.role_permissions (org_id, role, permission_key)
  select new.id, 'owner'::public.member_role, p.key
    from public.permissions p
  union all
  select new.id, 'manager'::public.member_role, p.key
    from public.permissions p
   where p.key <> 'settings.manage'
  union all
  select new.id, 'cashier'::public.member_role, k.key
    from (values ('order.manage'), ('shift.manage'), ('payment.take')) as k (key)
  union all
  select new.id, 'waiter'::public.member_role, 'order.manage';
  return new;
end;
$$;

-- Relleno de los negocios que ya existen: UNA sola vez, aquí, cuando las claves nacen
-- (dueño y gerente). `tests/db/clock_staff.test.ts` ejecuta este bloque tal cual.
-- relleno:inicio
insert into public.role_permissions (org_id, role, permission_key)
select o.id, g.role, k.key
  from public.orgs o
 cross join (values ('owner'::public.member_role), ('manager'::public.member_role)) as g (role)
 cross join (values ('clock.view'), ('clock.correct'), ('clock.export'), ('schedule.manage')) as k (key)
on conflict do nothing;
-- relleno:fin

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

-- La persona que checa (con o sin cuenta). Nunca se borra: se desactiva.
create table public.staff_members (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.orgs (id) on delete cascade,
  branch_id      uuid not null,
  name           text not null
    check (name = btrim(name) and length(name) between 1 and 80 and name !~ '[[:cntrl:]]'),
  role_title     text
    check (role_title is null
           or (role_title = btrim(role_title) and length(role_title) between 1 and 60
               and role_title !~ '[[:cntrl:]]')),
  -- Hash de `hashClockPin` (determinista por negocio): la unicidad sirve de búsqueda.
  clock_pin_hash text not null check (length(clock_pin_hash) between 20 and 255),
  membership_id  uuid,
  active         boolean not null default true,
  created_at     timestamptz not null default clock_timestamp(),
  created_by     uuid,
  unique (org_id, id),
  -- Para que una checada no apunte a una persona de otra sucursal (FK de time_entries).
  unique (org_id, branch_id, id),
  unique (org_id, clock_pin_hash),
  unique (org_id, membership_id),
  foreign key (org_id, branch_id) references public.branches (org_id, id),
  foreign key (org_id, membership_id)
    references public.memberships (org_id, id) on delete set null (membership_id),
  foreign key (org_id, created_by)
    references public.memberships (org_id, id) on delete set null (created_by)
);

-- Reglas de asistencia por sucursal. Sin fila valen los valores por omisión
-- (`_attendance_settings`).
create table public.attendance_settings (
  org_id                 uuid not null references public.orgs (id) on delete cascade,
  branch_id              uuid not null,
  late_tolerance_min     integer not null default 10 check (late_tolerance_min between 0 and 120),
  daily_hours_limit      integer not null default 8 check (daily_hours_limit between 1 and 24),
  weekly_hours_limit     integer not null default 48 check (weekly_hours_limit between 1 and 168),
  early_clock_in_min     integer not null default 30 check (early_clock_in_min between 0 and 240),
  stale_open_hours       integer not null default 16 check (stale_open_hours between 1 and 48),
  week_starts_on         integer not null default 1 check (week_starts_on between 1 and 7),
  overtime_outside_shift boolean not null default false,
  updated_at             timestamptz not null default clock_timestamp(),
  updated_by             uuid,
  primary key (org_id, branch_id),
  foreign key (org_id, branch_id) references public.branches (org_id, id),
  foreign key (org_id, updated_by)
    references public.memberships (org_id, id) on delete set null (updated_by)
);

-- Entradas y salidas. Solo inserción: una corrección es otra fila (Tarea 2).
create table public.time_entries (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references public.orgs (id) on delete cascade,
  branch_id         uuid not null,
  staff_id          uuid not null,
  kind              text not null check (kind in ('in', 'out', 'void')),
  -- Hora de la checada (la del servidor; en una corrección, la corregida).
  occurred_at       timestamptz not null,
  -- Hora en que se escribió la fila.
  recorded_at       timestamptz not null default clock_timestamp(),
  photo_path        text,
  photo_status      text not null check (photo_status in ('taken', 'none', 'declined', 'failed')),
  source            text not null check (source in ('pin', 'correction')),
  corrects_entry_id uuid,
  reason            text
    check (reason is null
           or (reason = btrim(reason) and length(reason) between 1 and 200 and reason !~ '[[:cntrl:]]')),
  corrected_by      uuid,
  authorized_by     uuid,
  request_id        uuid not null,
  unique (org_id, id),
  unique (org_id, request_id),
  -- Una fila se corrige una sola vez.
  unique (org_id, corrects_entry_id),
  foreign key (org_id, branch_id) references public.branches (org_id, id),
  -- La persona es de la misma sucursal que la checada.
  foreign key (org_id, branch_id, staff_id) references public.staff_members (org_id, branch_id, id),
  foreign key (org_id, corrects_entry_id) references public.time_entries (org_id, id),
  foreign key (org_id, corrected_by) references public.memberships (org_id, id),
  foreign key (org_id, authorized_by) references public.memberships (org_id, id),
  constraint time_entries_source_ck check (
    (source = 'pin'
      and kind in ('in', 'out')
      and corrects_entry_id is null and reason is null
      and corrected_by is null and authorized_by is null)
    or
    (source = 'correction'
      and reason is not null and corrected_by is not null and authorized_by is not null
      and photo_status = 'none')
  ),
  constraint time_entries_void_ck check (kind <> 'void' or corrects_entry_id is not null),
  -- Con ruta, la foto se tomó; y la ruta es exactamente org/branch/request_id.webp.
  constraint time_entries_photo_ck check (
    photo_path is null
    or (photo_status = 'taken'
        and photo_path = org_id::text || '/' || branch_id::text || '/' || request_id::text || '.webp')
  )
);
create index time_entries_org_branch_occurred_idx on public.time_entries (org_id, branch_id, occurred_at);
create index time_entries_org_staff_occurred_idx on public.time_entries (org_id, staff_id, occurred_at desc);

-- Fallos de PIN de checada por sucursal (límite: 10 en 15 minutos).
create table public.clock_pin_failures (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs (id) on delete cascade,
  branch_id  uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (org_id, id),
  foreign key (org_id, branch_id) references public.branches (org_id, id)
);
create index clock_pin_failures_branch_created_idx
  on public.clock_pin_failures (org_id, branch_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Disparadores de guardia (decisión por columnas, valen para service_role)
-- ---------------------------------------------------------------------------

-- Una persona no se borra ni cambia de id, negocio, sucursal ni fecha de alta.
create function public.staff_members_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if new.id <> old.id
     or new.org_id <> old.org_id
     or new.branch_id <> old.branch_id
     or new.created_at <> old.created_at then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger staff_members_guard
  before update or delete on public.staff_members
  for each row execute function public.staff_members_guard();

-- Las reglas no se borran ni cambian de negocio o sucursal.
create function public.attendance_settings_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if new.org_id <> old.org_id or new.branch_id <> old.branch_id then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger attendance_settings_guard
  before update or delete on public.attendance_settings
  for each row execute function public.attendance_settings_guard();

-- Un registro no se edita ni se borra. La ÚNICA actualización permitida es quitar la
-- ruta de la foto (privacidad o subida fallida): `photo_path` de no nulo a nulo con todas
-- las demás columnas iguales y `photo_status` igual o de `taken` a `failed`.
create function public.time_entries_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if (to_jsonb(new) - 'photo_path' - 'photo_status') = (to_jsonb(old) - 'photo_path' - 'photo_status')
     and old.photo_path is not null
     and new.photo_path is null
     and (new.photo_status = old.photo_status
          or (old.photo_status = 'taken' and new.photo_status = 'failed')) then
    return new;
  end if;
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

create trigger time_entries_guard
  before update or delete on public.time_entries
  for each row execute function public.time_entries_guard();

-- Un fallo no se edita ni se borra (el límite cuenta solo los de los últimos 15 minutos).
create function public.clock_pin_failures_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
  end if;
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

create trigger clock_pin_failures_guard
  before update or delete on public.clock_pin_failures
  for each row execute function public.clock_pin_failures_guard();

-- ---------------------------------------------------------------------------
-- Privilegios y RLS: los clientes solo leen
-- ---------------------------------------------------------------------------

revoke all on table public.staff_members, public.attendance_settings,
                    public.time_entries, public.clock_pin_failures
  from public, anon, authenticated;
grant all on table public.staff_members, public.attendance_settings,
                   public.time_entries, public.clock_pin_failures
  to service_role;

-- Todas las columnas de la persona menos el hash del PIN de checada.
grant select (id, org_id, branch_id, name, role_title, membership_id, active, created_at, created_by)
  on public.staff_members to authenticated;
grant select on public.attendance_settings, public.time_entries, public.clock_pin_failures
  to authenticated;

alter table public.staff_members enable row level security;
alter table public.attendance_settings enable row level security;
alter table public.time_entries enable row level security;
alter table public.clock_pin_failures enable row level security;

create policy staff_members_select on public.staff_members
  for select to authenticated
  using (public.has_permission(org_id, 'clock.view') or public.has_permission(org_id, 'staff.manage'));

create policy attendance_settings_select on public.attendance_settings
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy time_entries_select on public.time_entries
  for select to authenticated
  using (public.has_permission(org_id, 'clock.view'));

-- Solo lectura para quien ve las checadas (como `pin_authorize_failures` con
-- `staff.manage`): la compuerta de aislamiento exige que toda tabla de un negocio sea
-- legible para su dueño; no tiene datos sensibles (sucursal y hora).
create policy clock_pin_failures_select on public.clock_pin_failures
  for select to authenticated
  using (public.has_permission(org_id, 'clock.view'));

-- ---------------------------------------------------------------------------
-- Bucket privado de fotos de checada
-- ---------------------------------------------------------------------------

-- Privado: sin URL pública; se lee con URL firmada de corta vida que emite el servidor.
-- Sin políticas sobre storage.objects: anon y authenticated no suben, leen ni borran
-- nada; solo el servidor con la clave de servicio. Solo WebP de hasta 2 MB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('clock-photos', 'clock-photos', false, 2097152, array['image/webp'])
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Ayudante interno (solo service_role)
-- ---------------------------------------------------------------------------

-- Reglas de la sucursal: su fila o, sin fila, los valores por omisión de la tabla.
create function public._attendance_settings(p_org uuid, p_branch uuid)
returns public.attendance_settings
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r public.attendance_settings;
begin
  select * into r
    from public.attendance_settings s
   where s.org_id = p_org and s.branch_id = p_branch;
  if not found then
    -- Mismos valores que los `default` de la tabla.
    r.org_id := p_org;
    r.branch_id := p_branch;
    r.late_tolerance_min := 10;
    r.daily_hours_limit := 8;
    r.weekly_hours_limit := 48;
    r.early_clock_in_min := 30;
    r.stale_open_hours := 16;
    r.week_starts_on := 1;
    r.overtime_outside_shift := false;
  end if;
  return r;
end;
$$;

revoke all on function public._attendance_settings(uuid, uuid) from public, anon, authenticated;
grant execute on function public._attendance_settings(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- clock_punch (dispositivo; solo service_role)
-- ---------------------------------------------------------------------------

-- Checada con PIN en la tableta vinculada. La acción de servidor toma negocio y sucursal
-- de la cookie firmada de vinculación y calcula `p_pin_hash` con `hashClockPin`.
--
-- Orden: forma (`invalid`) → sucursal del negocio (`forbidden`) → candado de sucursal →
-- bloqueo por fallos (≥ 10 en 15 min: `locked`) → `request_id` ya usado (otra sucursal u
-- origen: `conflict`; PIN que no es el de esa checada: se cuenta el fallo, `invalid_pin` o
-- `locked`; misma persona con otra foto: `conflict`; idéntico, o la misma foto `taken` frente
-- a una fila que ya perdió la ruta (subida fallida u olvidada): se devuelve con `replayed`)
-- → persona por hash (`for update`; no existe: se cuenta el fallo, `invalid_pin` o
-- `locked`) → otra sucursal
-- (`forbidden`) → inactiva (`inactive`) → último registro efectivo de hace menos de 60 s
-- (`too_soon`) → salida si el último efectivo es una entrada más reciente que
-- `stale_open_hours`; si no, entrada.
--
-- Devuelve {status:'ok', entry_id, staff_id, name, kind, occurred_at, photo_status,
-- photo_path, replayed} o {status:'invalid_pin'|'locked'(retry_at)|'forbidden'|'inactive'|
-- 'too_soon'(last_kind, last_at)}.
create function public.clock_punch(
  p_org          uuid,
  p_branch       uuid,
  p_pin_hash     text,
  p_request_id   uuid,
  p_photo_status text,
  p_photo_path   text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now      timestamptz;
  v_entry    public.time_entries%rowtype;
  v_staff    public.staff_members%rowtype;
  v_last     public.time_entries%rowtype;
  v_retry    timestamptz;
  v_stale    integer;
  v_kind     text;
  v_failed   boolean := false;
begin
  -- Forma.
  if p_org is null or p_branch is null or p_request_id is null
     or p_pin_hash is null or length(p_pin_hash) not between 20 and 255
     or p_photo_status is null
     or p_photo_status not in ('taken', 'none', 'declined', 'failed') then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  if p_photo_status = 'taken' then
    if p_photo_path is distinct from
       p_org::text || '/' || p_branch::text || '/' || p_request_id::text || '.webp' then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
  elsif p_photo_path is not null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  perform public._assert_branch_in_org(p_org, p_branch);

  -- Una checada a la vez por sucursal: serializa el doble toque y el conteo de fallos.
  perform pg_advisory_xact_lock(hashtextextended('clock:' || p_branch::text, 0));

  -- Bloqueo: con 10 fallos en los últimos 15 minutos, hasta que el décimo más reciente
  -- cumpla 15 minutos. Un acierto no reinicia la cuenta. Va ANTES del reintento: bloqueada
  -- la sucursal, tampoco un reintento por `request_id` confirma o descarta un PIN.
  v_now := clock_timestamp();
  select f.created_at + interval '15 minutes' into v_retry
    from public.clock_pin_failures f
   where f.org_id = p_org and f.branch_id = p_branch
     and f.created_at > v_now - interval '15 minutes'
   order by f.created_at desc
  offset 9 limit 1;
  if v_retry is not null then
    return jsonb_build_object('status', 'locked', 'retry_at', v_retry);
  end if;

  -- Reintento del mismo intento: se devuelve lo guardado sin insertar. Otra sucursal u
  -- otro origen: `conflict` sin mirar el PIN. PIN que no es el de la checada: cuenta como
  -- fallo y responde como un PIN equivocado (no sirve para probar PINs). Reintento con
  -- otra foto (estado o ruta): `conflict`; el reintento debe ser idéntico (salvo la foto que
  -- ya perdió su ruta, abajo).
  select e.* into v_entry
    from public.time_entries e
   where e.org_id = p_org and e.request_id = p_request_id;
  if found then
    if v_entry.source <> 'pin' or v_entry.branch_id <> p_branch then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    select s.* into v_staff
      from public.staff_members s
     where s.org_id = p_org and s.id = v_entry.staff_id;
    if v_staff.clock_pin_hash is distinct from p_pin_hash then
      v_failed := true;
    else
      -- Excepción: la misma foto (`taken` con su ruta, ya validada arriba) frente a una fila
      -- que perdió la ruta después (subida fallida → `failed`, o foto olvidada por el gerente →
      -- `taken` sin ruta). Es el mismo intento: se devuelve lo guardado, sin ruta.
      if (v_entry.photo_status <> p_photo_status
          or v_entry.photo_path is distinct from p_photo_path)
         and not (p_photo_status = 'taken' and v_entry.photo_path is null
                  and v_entry.photo_status in ('taken', 'failed')) then
        raise exception 'conflict' using errcode = 'P0001';
      end if;
      return jsonb_build_object(
        'status', 'ok', 'entry_id', v_entry.id, 'staff_id', v_entry.staff_id, 'name', v_staff.name,
        'kind', v_entry.kind, 'occurred_at', v_entry.occurred_at,
        'photo_status', v_entry.photo_status, 'photo_path', v_entry.photo_path, 'replayed', true);
    end if;
  end if;

  if not v_failed then
    select s.* into v_staff
      from public.staff_members s
     where s.org_id = p_org and s.clock_pin_hash = p_pin_hash
       for update;
    v_failed := not found;
  end if;
  if v_failed then
    insert into public.clock_pin_failures (org_id, branch_id) values (p_org, p_branch);
    v_now := clock_timestamp();
    select f.created_at + interval '15 minutes' into v_retry
      from public.clock_pin_failures f
     where f.org_id = p_org and f.branch_id = p_branch
       and f.created_at > v_now - interval '15 minutes'
     order by f.created_at desc
    offset 9 limit 1;
    if v_retry is not null then
      return jsonb_build_object('status', 'locked', 'retry_at', v_retry);
    end if;
    return jsonb_build_object('status', 'invalid_pin');
  end if;

  if v_staff.branch_id <> p_branch then
    return jsonb_build_object('status', 'forbidden');
  end if;
  if not v_staff.active then
    return jsonb_build_object('status', 'inactive');
  end if;

  -- Último registro efectivo: no sustituido por ninguna corrección y que no sea anulación.
  select e.* into v_last
    from public.time_entries e
   where e.org_id = p_org and e.staff_id = v_staff.id
     and e.kind <> 'void'
     and not exists (
       select 1 from public.time_entries c
        where c.org_id = e.org_id and c.corrects_entry_id = e.id)
   order by e.occurred_at desc, e.id desc
   limit 1;

  v_now := clock_timestamp();
  if v_last.id is not null and v_last.occurred_at > v_now - interval '60 seconds' then
    return jsonb_build_object('status', 'too_soon', 'last_kind', v_last.kind, 'last_at', v_last.occurred_at);
  end if;

  v_stale := (public._attendance_settings(p_org, p_branch)).stale_open_hours;
  if v_last.id is not null and v_last.kind = 'in'
     and v_last.occurred_at > v_now - make_interval(hours => v_stale) then
    v_kind := 'out';
  else
    v_kind := 'in';
  end if;

  begin
    insert into public.time_entries
      (org_id, branch_id, staff_id, kind, occurred_at, photo_path, photo_status, source, request_id)
    values
      (p_org, p_branch, v_staff.id, v_kind, v_now, p_photo_path, p_photo_status, 'pin', p_request_id)
    returning * into v_entry;
  exception when unique_violation then
    -- El mismo `request_id` en otra sucursal del negocio, al mismo tiempo.
    raise exception 'conflict' using errcode = 'P0001';
  end;

  return jsonb_build_object(
    'status', 'ok', 'entry_id', v_entry.id, 'staff_id', v_entry.staff_id, 'name', v_staff.name,
    'kind', v_entry.kind, 'occurred_at', v_entry.occurred_at,
    'photo_status', v_entry.photo_status, 'photo_path', v_entry.photo_path, 'replayed', false);
end;
$$;

revoke all on function public.clock_punch(uuid, uuid, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.clock_punch(uuid, uuid, text, uuid, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Personas (sesión; staff.manage)
-- ---------------------------------------------------------------------------

-- Forma pública de una persona (nunca el hash del PIN).
create function public._staff_json(p public.staff_members)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id, 'name', p.name, 'role_title', p.role_title,
    'membership_id', p.membership_id, 'active', p.active)
$$;

revoke all on function public._staff_json(public.staff_members) from public, anon, authenticated;
grant execute on function public._staff_json(public.staff_members) to service_role;

-- Crea (`p_staff` nulo; exige el hash del PIN de checada) o edita nombre, puesto y enlace
-- a una cuenta (con `p_staff`; el hash debe venir nulo, el PIN se cambia con
-- `staff_set_pin`). Al editar, `p_membership` nulo CONSERVA el enlace actual; para
-- quitarlo se manda `p_unlink = true` (con `p_membership` nulo; ambos a la vez: `invalid`).
-- Membresía de otro negocio o inactiva: `invalid`; ya enlazada a otra persona o PIN
-- repetido en el negocio: `conflict`. Devuelve {id, name, role_title, membership_id, active}.
create function public.staff_upsert(
  p_org        uuid,
  p_branch     uuid,
  p_staff      uuid,
  p_name       text,
  p_role_title text,
  p_membership uuid,
  p_pin_hash   text,
  p_unlink     boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_name   text := btrim(p_name);
  v_title  text := nullif(btrim(p_role_title), '');
  v_row    public.staff_members%rowtype;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'staff.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);

  if v_name is null or length(v_name) not between 1 and 80 or v_name ~ '[[:cntrl:]]'
     or (v_title is not null and (length(v_title) > 60 or v_title ~ '[[:cntrl:]]')) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  if p_staff is null then
    if p_pin_hash is null or length(p_pin_hash) not between 20 and 255 then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
  elsif p_pin_hash is not null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  if p_unlink is null or (p_unlink and p_membership is not null) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  if p_staff is not null then
    select s.* into v_row
      from public.staff_members s
     where s.org_id = p_org and s.branch_id = p_branch and s.id = p_staff
       for update;
    if not found then
      raise exception 'not_found' using errcode = 'P0001';
    end if;
  end if;

  -- Enlace nuevo: membresía activa del negocio (un enlace que no cambia no se revisa).
  if p_membership is not null and p_membership is distinct from v_row.membership_id then
    perform 1 from public.memberships m
      where m.org_id = p_org and m.id = p_membership and m.active
        for share;
    if not found then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
  end if;

  begin
    if p_staff is null then
      insert into public.staff_members (org_id, branch_id, name, role_title, clock_pin_hash, membership_id, created_by)
      values (p_org, p_branch, v_name, v_title, p_pin_hash, p_membership, v_member)
      returning * into v_row;
    else
      update public.staff_members
         set name = v_name, role_title = v_title,
             membership_id = case when p_unlink then null
                                  else coalesce(p_membership, v_row.membership_id) end
       where org_id = p_org and id = p_staff
      returning * into v_row;
    end if;
  exception when unique_violation then
    raise exception 'conflict' using errcode = 'P0001';
  end;

  return public._staff_json(v_row);
end;
$$;

-- Baja lógica o reactivación. Devuelve {id, name, role_title, membership_id, active}.
-- La baja borra los turnos de la persona que aún no empiezan (descansos: los de días
-- posteriores a hoy, en la zona de la sucursal), para que no salgan como faltas; los ya
-- empezados y los pasados se quedan. Reactivar no los devuelve. `shift_schedule_slots` es de
-- la 0036: plpgsql resuelve la tabla al ejecutar.
create function public.staff_set_active(p_org uuid, p_branch uuid, p_staff uuid, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row   public.staff_members%rowtype;
  v_local timestamp;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'staff.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_staff is null or p_active is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  update public.staff_members
     set active = p_active
   where org_id = p_org and branch_id = p_branch and id = p_staff
  returning * into v_row;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  if not p_active then
    select clock_timestamp() at time zone b.timezone into v_local
      from public.branches b where b.org_id = p_org and b.id = p_branch;
    delete from public.shift_schedule_slots sl
     where sl.org_id = p_org and sl.branch_id = p_branch and sl.staff_id = p_staff
       and case when sl.is_rest then sl.work_date > v_local::date
                else sl.work_date + sl.starts_at > v_local end;
  end if;
  return public._staff_json(v_row);
end;
$$;

-- Cambia el PIN de checada (hash de `hashClockPin`). PIN repetido: `conflict`.
-- Devuelve {id, name, role_title, membership_id, active}.
create function public.staff_set_pin(p_org uuid, p_branch uuid, p_staff uuid, p_pin_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.staff_members%rowtype;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'staff.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_staff is null or p_pin_hash is null or length(p_pin_hash) not between 20 and 255 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  begin
    update public.staff_members
       set clock_pin_hash = p_pin_hash
     where org_id = p_org and branch_id = p_branch and id = p_staff
    returning * into v_row;
  exception when unique_violation then
    raise exception 'conflict' using errcode = 'P0001';
  end;
  if v_row.id is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return public._staff_json(v_row);
end;
$$;

revoke all on function public.staff_upsert(uuid, uuid, uuid, text, text, uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.staff_set_active(uuid, uuid, uuid, boolean)            from public, anon, authenticated;
revoke all on function public.staff_set_pin(uuid, uuid, uuid, text)                  from public, anon, authenticated;
grant execute on function public.staff_upsert(uuid, uuid, uuid, text, text, uuid, text, boolean) to authenticated, service_role;
grant execute on function public.staff_set_active(uuid, uuid, uuid, boolean)            to authenticated, service_role;
grant execute on function public.staff_set_pin(uuid, uuid, uuid, text)                  to authenticated, service_role;
