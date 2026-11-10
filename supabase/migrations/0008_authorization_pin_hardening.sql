-- Ronda de correcciones 1 de la Tarea 6 (revisión de seguridad).
--
--   I-1  El PIN de autorización de un gerente o dueño solo se lo fija él mismo, y eso
--        lo impone la BASE: `set_member_pin` lo exige, y al cruzar la frontera
--        cajero|mesero ↔ gerente|dueño el PIN se borra (nadie hereda un PIN que eligió
--        o conoce otra persona).
--   I-2  Los PIN de autorización no participan en la unicidad por negocio: fijar uno
--        no puede revelar qué PIN usan los demás. Los de entrada (cajero y mesero)
--        siguen siendo únicos por negocio.
--   I-3  PIN de autorización de exactamente 6 dígitos; bloqueo que se duplica en cada
--        ciclo; tope de fallos por hora por persona; freno a quien pide.

-- ---------------------------------------------------------------------------
-- 1. Columnas nuevas (ninguna se concede a los roles de cliente)
-- ---------------------------------------------------------------------------

-- Los PIN de autorización que existieran no cumplen las reglas nuevas: se borran y
-- cada gerente o dueño se fija uno de 6 dígitos.
update public.memberships
   set pin_hash = null, pin_failed_attempts = 0, pin_locked_until = null
 where role in ('manager', 'owner') and pin_hash is not null;

alter table public.memberships
  -- Cuántos dígitos tiene el PIN guardado (lo declara el servidor, que es quien ve el
  -- PIN; la base solo ve el hash).
  add column pin_length smallint check (pin_length between 4 and 6),
  -- Ciclos de bloqueo consecutivos del PIN de autorización: cada uno duplica el siguiente.
  add column pin_lock_level integer not null default 0 check (pin_lock_level >= 0),
  add column pin_last_failure_at timestamptz,
  -- Un PIN de autorización (gerente o dueño) tiene exactamente 6 dígitos.
  add constraint memberships_authorization_pin_length
    check (role in ('cashier', 'waiter') or pin_hash is null or coalesce(pin_length, 0) = 6);

-- ---------------------------------------------------------------------------
-- 2. Unicidad del PIN: solo los de entrada (cajero y mesero)
-- ---------------------------------------------------------------------------

alter table public.memberships drop constraint memberships_org_id_pin_hash_key;

-- El nombre conserva `pin_hash`: el servidor reconoce así el error de "PIN repetido".
create unique index memberships_org_id_pin_hash_login_key
  on public.memberships (org_id, pin_hash)
  where role in ('cashier', 'waiter');

-- ---------------------------------------------------------------------------
-- 3. Cambiar de puesto cruzando la frontera borra el PIN
-- ---------------------------------------------------------------------------

-- ANTES de escribir la fila (no después): así el PIN viejo nunca llega a existir con
-- el puesto nuevo y la restricción de 6 dígitos de arriba se evalúa ya sin él.
-- Cierra el atajo "degradar a un gerente a cajero, ponerle un PIN conocido con la
-- pantalla de empleados y volver a ascenderlo".
create function public.clear_pin_on_role_boundary()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (old.role in ('cashier', 'waiter')) is distinct from (new.role in ('cashier', 'waiter')) then
    new.pin_hash := null;
    new.pin_length := null;
    new.pin_failed_attempts := 0;
    new.pin_locked_until := null;
    new.pin_lock_level := 0;
    new.pin_last_failure_at := null;
  end if;
  return new;
end;
$$;

revoke all on function public.clear_pin_on_role_boundary() from public, anon, authenticated;

create trigger memberships_clear_pin_on_role_boundary
  before update of role on public.memberships
  for each row execute function public.clear_pin_on_role_boundary();

-- ---------------------------------------------------------------------------
-- 4. set_member_pin: el PIN de un gerente o dueño solo lo fija él mismo, y de 6 dígitos
-- ---------------------------------------------------------------------------

drop function public.set_member_pin(uuid, uuid, text, uuid, text);

create function public.set_member_pin(
  p_org        uuid,
  p_membership uuid,
  p_pin_hash   text,
  p_pin_length integer,
  p_actor      uuid,
  p_event      text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_role public.member_role;
begin
  if p_pin_hash is null or length(p_pin_hash) < 20 then
    raise exception 'set_member_pin: hash inválido' using errcode = '22023';
  end if;
  if p_pin_length is null or p_pin_length not between 4 and 6 then
    raise exception 'set_member_pin: longitud inválida' using errcode = '22023';
  end if;
  if p_event not in ('pin_set', 'pin_reset') then
    raise exception 'set_member_pin: evento inválido' using errcode = '22023';
  end if;

  select m.role, m.user_id into v_role, v_user
    from public.memberships m
   where m.id = p_membership and m.org_id = p_org
     for update;
  if not found then
    return false;
  end if;

  if v_role in ('manager', 'owner') then
    -- Es su firma para autorizar: nadie más se la pone, tampoco un dueño.
    if p_actor is distinct from p_membership then
      raise exception 'pin_self_only' using errcode = '42501';
    end if;
    if p_pin_length <> 6 then
      raise exception 'authorization_pin_length' using errcode = '22023';
    end if;
  end if;

  update public.memberships
     set pin_hash = p_pin_hash,
         pin_length = p_pin_length,
         pin_failed_attempts = 0,
         pin_locked_until = null,
         pin_lock_level = 0,
         pin_last_failure_at = null
   where id = p_membership and org_id = p_org;

  insert into public.access_log (org_id, membership_id, actor_membership_id, event)
  values (p_org, p_membership, p_actor, p_event);
  perform public.revoke_staff_sessions(v_user);
  return true;
end;
$$;

revoke all on function public.set_member_pin(uuid, uuid, text, integer, uuid, text) from public, anon, authenticated;
grant execute on function public.set_member_pin(uuid, uuid, text, integer, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Fallos de autorización (para el tope por hora y el freno a quien pide)
-- ---------------------------------------------------------------------------

create table public.pin_authorize_failures (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  -- De quién era el PIN que se intentó.
  membership_id uuid not null,
  -- Quién lo intentó (la membresía de la sesión).
  requester_id  uuid not null,
  created_at    timestamptz not null default clock_timestamp(),
  foreign key (org_id, membership_id)
    references public.memberships (org_id, id) on delete cascade,
  foreign key (org_id, requester_id)
    references public.memberships (org_id, id) on delete cascade
);
create index pin_authorize_failures_target_idx
  on public.pin_authorize_failures (membership_id, created_at desc);
create index pin_authorize_failures_requester_idx
  on public.pin_authorize_failures (requester_id, created_at desc);

revoke all on table public.pin_authorize_failures from public, anon, authenticated;
grant all on table public.pin_authorize_failures to service_role;
-- Solo lectura y solo para quien administra personal, igual que la bitácora.
grant select on public.pin_authorize_failures to authenticated;

alter table public.pin_authorize_failures enable row level security;

create policy pin_authorize_failures_select on public.pin_authorize_failures
  for select to authenticated
  using (public.has_permission(org_id, 'staff.manage'));

-- Un fallo de PIN de autorización. Lo llama `pin_authorize` con la fila de la
-- membresía ya bloqueada (candado de fila).
--
--   * 5 fallos seguidos bloquean. También bloquea acumular 10 fallos en la última
--     hora, aunque entre medias haya habido autorizaciones correctas: intercalar
--     4 intentos entre dos usos legítimos no esquiva el bloqueo.
--   * Cada bloqueo dura el doble que el anterior: 5 min, 10, 20… hasta 24 h.
--   * El nivel vuelve a cero tras 24 h sin fallos (aquí) o con una autorización
--     correcta cuando ya pasó 1 h desde el último fallo (en `pin_authorize`).
create function public.register_authorize_failure(p_membership uuid, p_requester uuid, p_detail text)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  m        public.memberships%rowtype;
  v_level  integer;
  v_tries  integer;
  v_recent integer;
  v_until  timestamptz;
begin
  select * into m from public.memberships x where x.id = p_membership for update;
  if not found then
    return null;
  end if;
  if m.pin_locked_until is not null and m.pin_locked_until > now() then
    return m.pin_locked_until;
  end if;

  v_level := case
    when m.pin_last_failure_at is null or m.pin_last_failure_at < now() - interval '24 hours' then 0
    else m.pin_lock_level
  end;
  v_tries := case when m.pin_locked_until is not null then 1 else m.pin_failed_attempts + 1 end;

  insert into public.pin_authorize_failures (org_id, membership_id, requester_id)
  values (m.org_id, m.id, p_requester);
  -- No se acumulan: lo que ya no cuenta para ninguna regla se borra.
  delete from public.pin_authorize_failures f
   where f.org_id = m.org_id and f.created_at < now() - interval '24 hours';

  select count(*) into v_recent
    from public.pin_authorize_failures f
   where f.membership_id = m.id and f.created_at > now() - interval '1 hour';

  if v_tries >= 5 or v_recent >= 10 then
    v_until := now() + least(interval '5 minutes' * power(2, least(v_level, 20)), interval '24 hours');
    v_level := v_level + 1;
  end if;

  update public.memberships
     set pin_failed_attempts = v_tries,
         pin_locked_until = v_until,
         pin_lock_level = v_level,
         pin_last_failure_at = now()
   where id = m.id;

  insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
  values (m.org_id, m.id, p_requester, 'pin_authorize_failed', p_detail);
  if v_until is not null then
    insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
    values (m.org_id, m.id, p_requester, 'pin_authorize_locked', p_detail);
  end if;
  return v_until;
end;
$$;

revoke all on function public.register_authorize_failure(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.register_authorize_failure(uuid, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 6. pin_authorize: igual que en 0007, más las reglas nuevas
-- ---------------------------------------------------------------------------
--   * Freno a quien pide: con 10 fallos suyos en 15 minutos (contra quien sea), no
--     puede pedir autorizaciones hasta 15 minutos después del último. Responde
--     'locked' sin mirar a quién eligió ni el PIN. Los intentos de un mismo
--     solicitante se evalúan de uno en uno (candado por solicitante).
--   * El PIN de autorización debe ser de 6 dígitos.
--   * Acertar reinicia el contador de fallos seguidos, pero el nivel de bloqueo solo
--     vuelve a cero si ya pasó 1 h desde el último fallo.

create or replace function public.pin_authorize(
  p_org        uuid,
  p_requester  uuid,
  p_membership uuid,
  p_pin_hash   text,
  p_permission text
)
returns table (status text, authorized_by uuid, authorization_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  m           public.memberships%rowtype;
  v_requester uuid;
  v_internal  boolean;
  v_until     timestamptz;
  v_id        uuid;
  v_newest    timestamptz;
  v_tenth     timestamptz;
  v_detail    text := left(coalesce(p_permission, ''), 100);
begin
  select r.id into v_requester
    from public.memberships r
   where r.id = p_requester and r.org_id = p_org and r.active;
  if v_requester is null then
    insert into public.access_log (org_id, event, detail)
    select o.id, 'pin_authorize_bad_requester', v_detail from public.orgs o where o.id = p_org;
    return query select 'invalid'::text, null::uuid, null::uuid;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('pin-authorize-requester:' || v_requester::text, 0));

  select max(f.created_at), min(f.created_at) into v_newest, v_tenth
    from (
      select x.created_at
        from public.pin_authorize_failures x
       where x.requester_id = v_requester
       order by x.created_at desc
       limit 10
    ) f
  having count(*) = 10;
  if v_newest is not null
     and v_newest - v_tenth <= interval '15 minutes'
     and v_newest > now() - interval '15 minutes' then
    insert into public.access_log (org_id, actor_membership_id, event, detail)
    values (p_org, v_requester, 'pin_authorize_requester_locked', v_detail);
    return query select 'locked'::text, null::uuid, null::uuid;
    return;
  end if;

  select * into m
    from public.memberships x
   where x.id = p_membership and x.org_id = p_org
     for update;

  if not found then
    insert into public.access_log (org_id, actor_membership_id, event, detail)
    values (p_org, v_requester, 'pin_authorize_unknown', v_detail);
    return query select 'invalid'::text, null::uuid, null::uuid;
    return;
  end if;

  if not m.active then
    insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
    values (m.org_id, m.id, v_requester, 'pin_authorize_inactive', v_detail);
    return query select 'inactive'::text, null::uuid, null::uuid;
    return;
  end if;

  if m.role not in ('manager', 'owner')
     or not exists (
       select 1 from public.role_permissions rp
        where rp.org_id = m.org_id and rp.role = m.role and rp.permission_key = p_permission
     ) then
    insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
    values (m.org_id, m.id, v_requester, 'pin_authorize_no_permission', v_detail);
    return query select 'no_permission'::text, null::uuid, null::uuid;
    return;
  end if;

  select public.is_staff_email(u.email)
    into v_internal
    from auth.users u where u.id = m.user_id;

  if m.pin_hash is null or coalesce(m.pin_length, 0) <> 6 or coalesce(v_internal, true) then
    insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
    values (m.org_id, m.id, v_requester, 'pin_authorize_not_allowed', v_detail);
    return query select 'invalid'::text, null::uuid, null::uuid;
    return;
  end if;

  if m.pin_locked_until is not null and m.pin_locked_until > now() then
    insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
    values (m.org_id, m.id, v_requester, 'pin_authorize_while_locked', v_detail);
    return query select 'locked'::text, null::uuid, null::uuid;
    return;
  end if;

  if p_pin_hash is not null and m.pin_hash = p_pin_hash then
    update public.memberships x
       set pin_failed_attempts = 0,
           pin_locked_until = null,
           pin_lock_level = case
             when x.pin_last_failure_at is null or x.pin_last_failure_at < now() - interval '1 hour' then 0
             else x.pin_lock_level
           end
     where x.id = m.id;
    delete from public.pin_authorizations a
     where a.org_id = m.org_id and a.expires_at < now() - interval '1 day';
    insert into public.pin_authorizations (org_id, authorized_by, requested_by, permission_key, expires_at)
    values (m.org_id, m.id, v_requester, p_permission, now() + interval '2 minutes')
    returning id into v_id;
    insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
    values (m.org_id, m.id, v_requester, 'pin_authorize_ok', v_detail);
    return query select 'ok'::text, m.id, v_id;
    return;
  end if;

  v_until := public.register_authorize_failure(m.id, v_requester, v_detail);
  return query
    select case when v_until is not null then 'locked' else 'invalid' end, null::uuid, null::uuid;
end;
$$;

revoke all on function public.pin_authorize(uuid, uuid, uuid, text, text) from public, anon, authenticated;
