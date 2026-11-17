-- Bloque 4, Tarea 4: horario semanal por sucursal (`shift_schedule_weeks`,
-- `shift_schedule_slots`), sus funciones de escritura (`schedule_set_slot`,
-- `schedule_copy_week`), las reglas de asistencia (`set_attendance_settings`) y las lecturas
-- de las pantallas y del CSV (`attendance_between`, `list_present`).
--
-- Reglas (plan del Bloque 4, Global Constraints y Tarea 4):
--   * Tablas con `org_id` (FK a `orgs` en cascada), `branch_id` con FK compuesta a
--     `branches (org_id, id)`, RLS activado, `revoke all` y solo `grant select` a
--     `authenticated`. El horario lo lee cualquier miembro activo (`auth_org_ids()`); solo
--     las funciones escriben.
--   * Disparadores de guardia `security definer`, `search_path = ''`, que valen también para
--     `service_role`: una semana no cambia ni se borra (solo en la cascada de `orgs`) ni se
--     encima con otra de la sucursal; un turno no cambia de semana, persona ni día, y su día
--     cae dentro de su semana. Un turno SÍ se borra: el horario es editable y "horas nulas sin
--     descanso" en `schedule_set_slot` lo quita (no es un registro de historia).
--   * Funciones `security definer`, `search_path = ''`; las de sesión comprueban
--     `_caller_membership` + `has_permission` (`schedule.manage` para escribir, `clock.view`
--     para leer) y la sucursal; los ayudantes internos son solo de `service_role`.
--   * Bloqueo: candado del horario de la sucursal
--     (`pg_advisory_xact_lock(hashtextextended('schedule:' || branch, 0))`) para crear
--     semanas sin encimarse. No toca checadas, turnos de caja ni cuentas.
--   * Errores (message exacto): forbidden (42501); invalid, not_found, conflict (P0001).

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

-- Una semana de horario de la sucursal. Nace con el inicio de semana de las reglas
-- (`week_starts_on`) y no se encima con otra de la misma sucursal.
create table public.shift_schedule_weeks (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs (id) on delete cascade,
  branch_id  uuid not null,
  week_start date not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (org_id, id),
  -- Para que un turno apunte a una semana de su misma sucursal.
  unique (org_id, branch_id, id),
  unique (org_id, branch_id, week_start),
  foreign key (org_id, branch_id) references public.branches (org_id, id)
);

-- El turno de una persona en un día: horas (`ends_at <= starts_at` termina al día siguiente)
-- o descanso. Uno por persona y día de la semana.
create table public.shift_schedule_slots (
  id        uuid primary key default gen_random_uuid(),
  org_id    uuid not null references public.orgs (id) on delete cascade,
  branch_id uuid not null,
  week_id   uuid not null,
  staff_id  uuid not null,
  work_date date not null,
  starts_at time,
  ends_at   time,
  is_rest   boolean not null default false,
  unique (org_id, id),
  unique (week_id, staff_id, work_date),
  foreign key (org_id, branch_id) references public.branches (org_id, id),
  foreign key (org_id, branch_id, week_id)
    references public.shift_schedule_weeks (org_id, branch_id, id) on delete cascade,
  -- La persona es de la misma sucursal que el horario.
  foreign key (org_id, branch_id, staff_id) references public.staff_members (org_id, branch_id, id),
  -- Descanso sin horas; turno con ambas horas, distintas y en minuto exacto.
  constraint shift_schedule_slots_hours_ck check (
    (is_rest and starts_at is null and ends_at is null)
    or (not is_rest
        and starts_at is not null and ends_at is not null
        and starts_at <> ends_at
        and extract(second from starts_at) = 0
        and extract(second from ends_at) = 0)
  )
);
create index shift_schedule_slots_org_branch_date_idx
  on public.shift_schedule_slots (org_id, branch_id, work_date);

-- ---------------------------------------------------------------------------
-- Disparadores de guardia (decisión por columnas, valen para service_role)
-- ---------------------------------------------------------------------------

-- Una semana no se edita ni se borra (solo en la cascada de `orgs`) y no se encima con otra
-- de la sucursal (toma el candado del horario de la sucursal para decidirlo sin carreras).
create function public.shift_schedule_weeks_guard()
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
  if tg_op = 'UPDATE' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('schedule:' || new.branch_id::text, 0));
  if exists (
    select 1 from public.shift_schedule_weeks w
     where w.org_id = new.org_id and w.branch_id = new.branch_id
       and w.week_start > new.week_start - 7 and w.week_start < new.week_start + 7
  ) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger shift_schedule_weeks_guard
  before insert or update or delete on public.shift_schedule_weeks
  for each row execute function public.shift_schedule_weeks_guard();

-- Un turno no cambia de id, negocio, sucursal, semana, persona ni día (solo sus horas o
-- descanso) y su día cae dentro de su semana. Borrarlo sí se puede (horario editable).
create function public.shift_schedule_slots_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_start date;
begin
  if tg_op = 'DELETE' then
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if new.id <> old.id
       or new.org_id <> old.org_id
       or new.branch_id <> old.branch_id
       or new.week_id <> old.week_id
       or new.staff_id <> old.staff_id
       or new.work_date <> old.work_date then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    return new;
  end if;
  select w.week_start into v_start
    from public.shift_schedule_weeks w
   where w.org_id = new.org_id and w.branch_id = new.branch_id and w.id = new.week_id;
  -- Sin semana, la FK compuesta rechaza la fila.
  if found and (new.work_date < v_start or new.work_date > v_start + 6) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger shift_schedule_slots_guard
  before insert or update or delete on public.shift_schedule_slots
  for each row execute function public.shift_schedule_slots_guard();

revoke all on function public.shift_schedule_weeks_guard() from public, anon, authenticated;
revoke all on function public.shift_schedule_slots_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Privilegios y RLS: los clientes solo leen
-- ---------------------------------------------------------------------------

revoke all on table public.shift_schedule_weeks, public.shift_schedule_slots
  from public, anon, authenticated;
grant all on table public.shift_schedule_weeks, public.shift_schedule_slots to service_role;
grant select on public.shift_schedule_weeks, public.shift_schedule_slots to authenticated;

alter table public.shift_schedule_weeks enable row level security;
alter table public.shift_schedule_slots enable row level security;

create policy shift_schedule_weeks_select on public.shift_schedule_weeks
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy shift_schedule_slots_select on public.shift_schedule_slots
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

-- ---------------------------------------------------------------------------
-- Ayudantes internos (solo service_role)
-- ---------------------------------------------------------------------------

-- Inicio de la semana que contiene `p_date` si las semanas empiezan en el día ISO
-- `p_week_starts_on` (1 lunes … 7 domingo). Igual que `weekStartOf` de `src/lib/clock/time.ts`.
create function public._week_start_of(p_date date, p_week_starts_on integer)
returns date
language sql
immutable
set search_path = ''
as $$
  select p_date - ((extract(isodow from p_date)::integer - p_week_starts_on + 7) % 7)
$$;

-- Forma pública de un turno: horas `HH:MM`.
create function public._schedule_slot_json(p public.shift_schedule_slots)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id, 'staff_id', p.staff_id, 'work_date', p.work_date,
    'starts_at', left(p.starts_at::text, 5), 'ends_at', left(p.ends_at::text, 5),
    'is_rest', p.is_rest)
$$;

-- Las siete reglas de asistencia (sin negocio, sucursal ni autor).
create function public._attendance_settings_json(p public.attendance_settings)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'late_tolerance_min', p.late_tolerance_min,
    'daily_hours_limit', p.daily_hours_limit,
    'weekly_hours_limit', p.weekly_hours_limit,
    'early_clock_in_min', p.early_clock_in_min,
    'stale_open_hours', p.stale_open_hours,
    'week_starts_on', p.week_starts_on,
    'overtime_outside_shift', p.overtime_outside_shift)
$$;

revoke all on function public._week_start_of(date, integer) from public, anon, authenticated;
revoke all on function public._schedule_slot_json(public.shift_schedule_slots) from public, anon, authenticated;
revoke all on function public._attendance_settings_json(public.attendance_settings) from public, anon, authenticated;
grant execute on function public._week_start_of(date, integer) to service_role;
grant execute on function public._schedule_slot_json(public.shift_schedule_slots) to service_role;
grant execute on function public._attendance_settings_json(public.attendance_settings) to service_role;

-- ---------------------------------------------------------------------------
-- Horario (sesión; schedule.manage)
-- ---------------------------------------------------------------------------

-- Pone, cambia o borra el turno de una persona de la sucursal en un día. Usa la semana de la
-- sucursal que contiene la fecha o la crea con el inicio de semana de las reglas (que ya no
-- cambia una vez creada una semana, ver `set_attendance_settings`, así que no se encima; la
-- guardia lo sigue impidiendo con conflict). Descanso: horas nulas. Horas nulas sin
-- descanso: borra el turno. Inicio igual a fin, una sola hora, segundos o descanso con
-- horas: invalid. Persona de otra sucursal: not_found; inactiva: invalid salvo para borrar.
-- Devuelve {week_id, week_start, slot} (`slot` nulo si se borró; semana nula si no había
-- semana y no había nada que borrar).
create function public.schedule_set_slot(
  p_org       uuid,
  p_branch    uuid,
  p_staff     uuid,
  p_work_date date,
  p_starts_at time,
  p_ends_at   time,
  p_is_rest   boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_delete boolean;
  v_active boolean;
  v_week   public.shift_schedule_weeks%rowtype;
  v_slot   public.shift_schedule_slots%rowtype;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'schedule.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);

  -- Forma.
  if p_staff is null or p_work_date is null or p_is_rest is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  if p_is_rest then
    if p_starts_at is not null or p_ends_at is not null then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
  elsif (p_starts_at is null) <> (p_ends_at is null) then
    raise exception 'invalid' using errcode = 'P0001';
  elsif p_starts_at is not null
        and (p_starts_at = p_ends_at
             or extract(second from p_starts_at) <> 0
             or extract(second from p_ends_at) <> 0) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  v_delete := not p_is_rest and p_starts_at is null;

  -- La persona, de esta sucursal y activa.
  select s.active into v_active
    from public.staff_members s
   where s.org_id = p_org and s.branch_id = p_branch and s.id = p_staff
     for share;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  -- Inactiva: solo se le puede borrar un turno (no poner ni cambiar).
  if not v_active and not v_delete then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('schedule:' || p_branch::text, 0));

  select w.* into v_week
    from public.shift_schedule_weeks w
   where w.org_id = p_org and w.branch_id = p_branch
     and w.week_start between p_work_date - 6 and p_work_date;
  if not found then
    if v_delete then
      return jsonb_build_object('week_id', null, 'week_start', null, 'slot', null);
    end if;
    -- La guardia rechaza (`conflict`) una semana que se encimaría con otra.
    insert into public.shift_schedule_weeks (org_id, branch_id, week_start)
    values (p_org, p_branch,
            public._week_start_of(p_work_date, (public._attendance_settings(p_org, p_branch)).week_starts_on))
    returning * into v_week;
  end if;

  if v_delete then
    delete from public.shift_schedule_slots
     where org_id = p_org and week_id = v_week.id and staff_id = p_staff and work_date = p_work_date;
    return jsonb_build_object('week_id', v_week.id, 'week_start', v_week.week_start, 'slot', null);
  end if;

  insert into public.shift_schedule_slots
    (org_id, branch_id, week_id, staff_id, work_date, starts_at, ends_at, is_rest)
  values
    (p_org, p_branch, v_week.id, p_staff, p_work_date, p_starts_at, p_ends_at, p_is_rest)
  on conflict (week_id, staff_id, work_date) do update
     set starts_at = excluded.starts_at, ends_at = excluded.ends_at, is_rest = excluded.is_rest
  returning * into v_slot;

  return jsonb_build_object(
    'week_id', v_week.id, 'week_start', v_week.week_start, 'slot', public._schedule_slot_json(v_slot));
end;
$$;

-- Copia los turnos de las personas activas de la semana que empieza en `p_from_week_start`
-- a la que empieza en `p_to_week_start`, desplazando las fechas. Origen inexistente:
-- not_found; diferencia cero o no múltiplo de 7: invalid; destino con turnos o que se
-- encimaría con otra semana: conflict. Devuelve {week_id, copied}.
create function public.schedule_copy_week(
  p_org             uuid,
  p_branch          uuid,
  p_from_week_start date,
  p_to_week_start   date
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_diff   integer;
  v_from   uuid;
  v_to     uuid;
  v_copied integer;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'schedule.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);

  if p_from_week_start is null or p_to_week_start is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  v_diff := p_to_week_start - p_from_week_start;
  if v_diff = 0 or v_diff % 7 <> 0 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('schedule:' || p_branch::text, 0));

  select w.id into v_from
    from public.shift_schedule_weeks w
   where w.org_id = p_org and w.branch_id = p_branch and w.week_start = p_from_week_start;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  select w.id into v_to
    from public.shift_schedule_weeks w
   where w.org_id = p_org and w.branch_id = p_branch and w.week_start = p_to_week_start;
  if found then
    if exists (select 1 from public.shift_schedule_slots s where s.org_id = p_org and s.week_id = v_to) then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
  else
    -- La guardia rechaza (`conflict`) una semana que se encimaría con otra.
    insert into public.shift_schedule_weeks (org_id, branch_id, week_start)
    values (p_org, p_branch, p_to_week_start)
    returning id into v_to;
  end if;

  insert into public.shift_schedule_slots
    (org_id, branch_id, week_id, staff_id, work_date, starts_at, ends_at, is_rest)
  select p_org, p_branch, v_to, s.staff_id, s.work_date + v_diff, s.starts_at, s.ends_at, s.is_rest
    from public.shift_schedule_slots s
    join public.staff_members p
      on p.org_id = s.org_id and p.branch_id = s.branch_id and p.id = s.staff_id and p.active
   where s.org_id = p_org and s.week_id = v_from;
  get diagnostics v_copied = row_count;

  return jsonb_build_object('week_id', v_to, 'copied', v_copied);
end;
$$;

-- ---------------------------------------------------------------------------
-- Reglas de asistencia (sesión; schedule.manage)
-- ---------------------------------------------------------------------------

-- Guarda las reglas de la sucursal. `p_settings` es un objeto con EXACTAMENTE las siete
-- llaves; las seis numéricas son enteros JSON en sus rangos y `overtime_outside_shift` un
-- booleano JSON. Falta, sobra o fuera de rango: invalid. Cambiar `week_starts_on` cuando la
-- sucursal ya tiene semanas de horario: conflict (las semanas creadas empiezan en el día
-- anterior y los días entre una regla y otra no tendrían semana posible). Devuelve la fila.
create function public.set_attendance_settings(p_org uuid, p_branch uuid, p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_row    public.attendance_settings%rowtype;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'schedule.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);

  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  if (select array_agg(k order by k) from jsonb_object_keys(p_settings) as k)
     is distinct from array['daily_hours_limit', 'early_clock_in_min', 'late_tolerance_min',
                            'overtime_outside_shift', 'stale_open_hours', 'week_starts_on',
                            'weekly_hours_limit'] then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_settings -> 'overtime_outside_shift') <> 'boolean' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  if exists (
    select 1
      from (values ('late_tolerance_min', 0, 120),
                   ('daily_hours_limit', 1, 24),
                   ('weekly_hours_limit', 1, 168),
                   ('early_clock_in_min', 0, 240),
                   ('stale_open_hours', 1, 48),
                   ('week_starts_on', 1, 7)) as r (k, lo, hi)
     where case
             when jsonb_typeof(p_settings -> r.k) = 'number' then
               (p_settings ->> r.k)::numeric <> trunc((p_settings ->> r.k)::numeric)
               or (p_settings ->> r.k)::numeric not between r.lo and r.hi
             else true
           end
  ) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Con el candado del horario: ninguna semana nace mientras se decide.
  perform pg_advisory_xact_lock(hashtextextended('schedule:' || p_branch::text, 0));
  if (p_settings ->> 'week_starts_on')::integer
       <> (public._attendance_settings(p_org, p_branch)).week_starts_on
     and exists (select 1 from public.shift_schedule_weeks w
                  where w.org_id = p_org and w.branch_id = p_branch) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  insert into public.attendance_settings
    (org_id, branch_id, late_tolerance_min, daily_hours_limit, weekly_hours_limit,
     early_clock_in_min, stale_open_hours, week_starts_on, overtime_outside_shift,
     updated_at, updated_by)
  values
    (p_org, p_branch,
     (p_settings ->> 'late_tolerance_min')::integer,
     (p_settings ->> 'daily_hours_limit')::integer,
     (p_settings ->> 'weekly_hours_limit')::integer,
     (p_settings ->> 'early_clock_in_min')::integer,
     (p_settings ->> 'stale_open_hours')::integer,
     (p_settings ->> 'week_starts_on')::integer,
     (p_settings ->> 'overtime_outside_shift')::boolean,
     clock_timestamp(), v_member)
  on conflict (org_id, branch_id) do update
     set late_tolerance_min     = excluded.late_tolerance_min,
         daily_hours_limit      = excluded.daily_hours_limit,
         weekly_hours_limit     = excluded.weekly_hours_limit,
         early_clock_in_min     = excluded.early_clock_in_min,
         stale_open_hours       = excluded.stale_open_hours,
         week_starts_on         = excluded.week_starts_on,
         overtime_outside_shift = excluded.overtime_outside_shift,
         updated_at             = excluded.updated_at,
         updated_by             = excluded.updated_by
  returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

-- ---------------------------------------------------------------------------
-- Lecturas (sesión; clock.view)
-- ---------------------------------------------------------------------------

-- Datos crudos de asistencia de la sucursal entre `p_from` y `p_to` (fechas locales; de 0 a
-- 61 días de diferencia, si no invalid) para `computeAttendance`, las pantallas y el CSV:
--   {timezone, settings (las siete reglas; por omisión sin fila),
--    staff: todas las personas de la sucursal (también inactivas), sin el hash del PIN,
--    entries: checadas con `occurred_at` entre el inicio local de `p_from − 2` y el fin local
--      de `p_to + 2` (margen para turnos que cruzan medianoche y correcciones), con los
--      nombres de quien corrigió y quien autorizó,
--    slots: turnos de `p_from − 1` a `p_to + 1`, horas `HH:MM`}.
create function public.attendance_between(p_org uuid, p_branch uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz      text;
  v_start   timestamptz;
  v_end     timestamptz;
  v_staff   jsonb;
  v_entries jsonb;
  v_slots   jsonb;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'clock.view') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_from is null or p_to is null or p_to - p_from not between 0 and 61 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select b.timezone into v_tz from public.branches b where b.org_id = p_org and b.id = p_branch;
  v_start := (p_from - 2)::timestamp at time zone v_tz;
  v_end := (p_to + 3)::timestamp at time zone v_tz;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id, 'name', s.name, 'role_title', s.role_title,
           'active', s.active, 'membership_id', s.membership_id)
         order by s.name, s.id), '[]'::jsonb)
    into v_staff
    from public.staff_members s
   where s.org_id = p_org and s.branch_id = p_branch;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id, 'staff_id', e.staff_id, 'kind', e.kind,
           'occurred_at', e.occurred_at, 'recorded_at', e.recorded_at, 'source', e.source,
           'corrects_entry_id', e.corrects_entry_id, 'photo_status', e.photo_status,
           'has_photo', e.photo_path is not null, 'reason', e.reason,
           'corrected_by_name', cb.display_name, 'authorized_by_name', ab.display_name)
         order by e.occurred_at, e.id), '[]'::jsonb)
    into v_entries
    from public.time_entries e
    left join public.memberships cb on cb.org_id = e.org_id and cb.id = e.corrected_by
    left join public.memberships ab on ab.org_id = e.org_id and ab.id = e.authorized_by
   where e.org_id = p_org and e.branch_id = p_branch
     and e.occurred_at >= v_start and e.occurred_at < v_end;

  select coalesce(jsonb_agg(jsonb_build_object(
           'staff_id', sl.staff_id, 'work_date', sl.work_date,
           'starts_at', left(sl.starts_at::text, 5), 'ends_at', left(sl.ends_at::text, 5),
           'is_rest', sl.is_rest)
         order by sl.work_date, sl.staff_id), '[]'::jsonb)
    into v_slots
    from public.shift_schedule_slots sl
   where sl.org_id = p_org and sl.branch_id = p_branch
     and sl.work_date between p_from - 1 and p_to + 1;

  return jsonb_build_object(
    'timezone', v_tz,
    'settings', public._attendance_settings_json(public._attendance_settings(p_org, p_branch)),
    'staff', v_staff,
    'entries', v_entries,
    'slots', v_slots);
end;
$$;

-- Quién está dentro ahora: personas de la sucursal cuyo último registro efectivo (no
-- sustituido por una corrección ni anulación) es una entrada más reciente que
-- `stale_open_hours`. También las desactivadas (`inactive: true`): se dieron de baja estando
-- dentro y el gerente debe cerrar su entrada con una corrección. El turno es el que reclama
-- la entrada con la misma regla que `computeAttendance` (`dayFor`): el del día local, el
-- anterior o el siguiente cuya ventana `[inicio − early_clock_in_min, fin]` la contiene; si
-- varios, el de inicio más cercano. `starts_at` (`HH:MM`), `work_date` y `shift_start`
-- (instante del inicio) son nulos sin turno que la reclame. Orden `in_at, staff_id`.
-- Devuelve {timezone, late_tolerance_min, rows: [{staff_id, name, role_title, entry_id,
-- in_at, starts_at, work_date, shift_start, inactive}]}. `volatile`: usa `clock_timestamp()`.
create function public.list_present(p_org uuid, p_branch uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_tz   text;
  v_set  public.attendance_settings;
  v_rows jsonb;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'clock.view') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);

  select b.timezone into v_tz from public.branches b where b.org_id = p_org and b.id = p_branch;
  v_set := public._attendance_settings(p_org, p_branch);

  -- Solo las checadas de la ventana de `stale_open_hours`: si la última efectiva de alguien
  -- cae ahí, es su última de todas; si no, no está dentro (no hace falta todo el historial).
  -- Las correcciones que sustituyen una checada se buscan sin límite de fecha.
  with eff as (
    select e.id, e.staff_id, e.kind, e.occurred_at,
           row_number() over (partition by e.staff_id order by e.occurred_at desc, e.id desc) as rn
      from public.time_entries e
     where e.org_id = p_org and e.branch_id = p_branch
       and e.occurred_at > clock_timestamp() - make_interval(hours => v_set.stale_open_hours)
       and e.kind <> 'void'
       and not exists (
         select 1 from public.time_entries c
          where c.org_id = e.org_id and c.corrects_entry_id = e.id)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'staff_id', p.id, 'name', p.name, 'role_title', p.role_title,
           'entry_id', eff.id, 'in_at', eff.occurred_at,
           'starts_at', left(sh.starts_at::text, 5), 'work_date', sh.work_date,
           'shift_start', sh.start_at, 'inactive', not p.active)
         order by eff.occurred_at, p.id), '[]'::jsonb)
    into v_rows
    from eff
    join public.staff_members p
      on p.org_id = p_org and p.branch_id = p_branch and p.id = eff.staff_id
    -- El turno que reclama la entrada, con la regla de `dayFor` de `computeAttendance`.
    left join lateral (
      select sl.work_date, sl.starts_at, win.start_at
        from public.shift_schedule_slots sl
        cross join lateral (
          select (sl.work_date + sl.starts_at) at time zone v_tz as start_at,
                 ((sl.work_date + case when sl.ends_at <= sl.starts_at then 1 else 0 end) + sl.ends_at)
                   at time zone v_tz as end_at
        ) win
       where sl.org_id = p_org and sl.branch_id = p_branch and sl.staff_id = p.id
         and not sl.is_rest
         and sl.work_date between (eff.occurred_at at time zone v_tz)::date - 1
                              and (eff.occurred_at at time zone v_tz)::date + 1
         and eff.occurred_at >= win.start_at - make_interval(mins => v_set.early_clock_in_min)
         and eff.occurred_at <= win.end_at
       order by abs(extract(epoch from eff.occurred_at - win.start_at)), sl.work_date
       limit 1
    ) sh on true
   where eff.rn = 1
     and eff.kind = 'in';

  return jsonb_build_object(
    'timezone', v_tz, 'late_tolerance_min', v_set.late_tolerance_min, 'rows', v_rows);
end;
$$;

revoke all on function public.schedule_set_slot(uuid, uuid, uuid, date, time, time, boolean)
  from public, anon, authenticated;
revoke all on function public.schedule_copy_week(uuid, uuid, date, date) from public, anon, authenticated;
revoke all on function public.set_attendance_settings(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.attendance_between(uuid, uuid, date, date) from public, anon, authenticated;
revoke all on function public.list_present(uuid, uuid) from public, anon, authenticated;
grant execute on function public.schedule_set_slot(uuid, uuid, uuid, date, time, time, boolean) to authenticated;
grant execute on function public.schedule_copy_week(uuid, uuid, date, date) to authenticated;
grant execute on function public.set_attendance_settings(uuid, uuid, jsonb) to authenticated;
grant execute on function public.attendance_between(uuid, uuid, date, date) to authenticated;
grant execute on function public.list_present(uuid, uuid) to authenticated;
