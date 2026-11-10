-- Ronda de correcciones 1 de la Tarea 5 (revisión de seguridad).
--
--   * Entrar con PIN es SOLO para cajeros y meseros. Una cuenta interna con puesto de
--     gerente o dueño (p. ej. ascendida con un UPDATE directo) no entra con PIN ni
--     aparece en la pantalla de caja: el poder de administración exige correo.
--     Las columnas pin_hash / pin_failed_attempts / pin_locked_until y las funciones
--     register_pin_failure / reset_pin_failures / set_member_pin siguen sirviendo a
--     cualquier membresía: el PIN de autorización de gerentes y dueños (Tarea 6) las
--     reutiliza sin abrir sesiones.
--   * Sesiones de empleado cortas y únicas: cada entrada con PIN revoca las sesiones
--     anteriores de ese empleado; desactivarlo o restablecer su PIN también.

-- Revoca todas las sesiones (y con ellas sus tokens de refresco, en cascada) de una
-- cuenta interna de empleado. Con una cuenta con correo no hace nada: el dueño no
-- pierde la sesión de su teléfono porque alguien le cambie el PIN de autorización.
create function public.revoke_staff_sessions(p_user uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from auth.sessions s
   using auth.users u
   where s.user_id = p_user
     and u.id = s.user_id
     and public.is_staff_email(u.email)
     and coalesce(u.raw_app_meta_data ->> 'staff', '') = 'true';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.revoke_staff_sessions(uuid) from public, anon, authenticated;
grant execute on function public.revoke_staff_sessions(uuid) to service_role;

-- Desactivar una membresía revoca las sesiones del empleado, también cuando la
-- desactivación la hace un cliente con un UPDATE directo (permitido por RLS a quien
-- tiene staff.manage). SECURITY DEFINER: quien desactiva no puede tocar auth.sessions.
create function public.revoke_sessions_on_deactivate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.revoke_staff_sessions(new.user_id);
  return null;
end;
$$;

revoke all on function public.revoke_sessions_on_deactivate() from public, anon, authenticated;

create trigger memberships_revoke_sessions_on_deactivate
  after update of active on public.memberships
  for each row
  when (old.active and not new.active)
  execute function public.revoke_sessions_on_deactivate();

-- pin_attempt: igual que en 0005, más (a) solo cajero y mesero, (b) revocar las
-- sesiones anteriores al acertar.
create or replace function public.pin_attempt(p_org uuid, p_membership uuid, p_pin_hash text)
returns table (status text, user_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  m        public.memberships%rowtype;
  v_staff  boolean;
  v_until  timestamptz;
begin
  select * into m
    from public.memberships x
   where x.id = p_membership and x.org_id = p_org
     for update;

  if not found then
    insert into public.access_log (org_id, event)
    select o.id, 'pin_login_unknown' from public.orgs o where o.id = p_org;
    return query select 'invalid'::text, null::uuid;
    return;
  end if;

  if not m.active then
    insert into public.access_log (org_id, membership_id, event)
    values (m.org_id, m.id, 'pin_login_inactive');
    return query select 'inactive'::text, null::uuid;
    return;
  end if;

  select public.is_staff_email(u.email) and coalesce(u.raw_app_meta_data ->> 'staff', '') = 'true'
    into v_staff
    from auth.users u where u.id = m.user_id;

  if m.pin_hash is null
     or not coalesce(v_staff, false)
     or m.role not in ('cashier', 'waiter') then
    insert into public.access_log (org_id, membership_id, event)
    values (m.org_id, m.id, 'pin_login_not_allowed');
    return query select 'invalid'::text, null::uuid;
    return;
  end if;

  if m.pin_locked_until is not null and m.pin_locked_until > now() then
    insert into public.access_log (org_id, membership_id, event)
    values (m.org_id, m.id, 'pin_login_while_locked');
    return query select 'locked'::text, null::uuid;
    return;
  end if;

  if p_pin_hash is not null and m.pin_hash = p_pin_hash then
    perform public.reset_pin_failures(m.id);
    -- Una sola sesión por empleado: las anteriores mueren antes de abrir la nueva.
    perform public.revoke_staff_sessions(m.user_id);
    insert into public.access_log (org_id, membership_id, event)
    values (m.org_id, m.id, 'pin_login_ok');
    return query select 'ok'::text, m.user_id;
    return;
  end if;

  v_until := public.register_pin_failure(m.id);
  return query select case when v_until is not null then 'locked' else 'invalid' end, null::uuid;
end;
$$;

-- set_member_pin: igual que en 0005, más revocar las sesiones del empleado.
create or replace function public.set_member_pin(
  p_org        uuid,
  p_membership uuid,
  p_pin_hash   text,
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
begin
  if p_pin_hash is null or length(p_pin_hash) < 20 then
    raise exception 'set_member_pin: hash inválido' using errcode = '22023';
  end if;
  if p_event not in ('pin_set', 'pin_reset') then
    raise exception 'set_member_pin: evento inválido' using errcode = '22023';
  end if;
  update public.memberships
     set pin_hash = p_pin_hash, pin_failed_attempts = 0, pin_locked_until = null
   where id = p_membership and org_id = p_org
  returning user_id into v_user;
  if not found then
    return false;
  end if;
  insert into public.access_log (org_id, membership_id, actor_membership_id, event)
  values (p_org, p_membership, p_actor, p_event);
  perform public.revoke_staff_sessions(v_user);
  return true;
end;
$$;

-- list_pin_staff: igual que en 0005, solo cajeros y meseros.
create or replace function public.list_pin_staff(p_org uuid)
returns table (id uuid, display_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select m.id, m.display_name
    from public.memberships m
    join auth.users u on u.id = m.user_id
   where m.org_id = p_org
     and m.active
     and m.pin_hash is not null
     and m.role in ('cashier', 'waiter')
     and public.is_staff_email(u.email)
     and coalesce(u.raw_app_meta_data ->> 'staff', '') = 'true'
   order by m.display_name, m.id
$$;

-- `create or replace` conserva los privilegios; se repiten por claridad.
revoke all on function public.pin_attempt(uuid, uuid, text)                from public, anon, authenticated;
revoke all on function public.set_member_pin(uuid, uuid, text, uuid, text) from public, anon, authenticated;
revoke all on function public.list_pin_staff(uuid)                         from public, anon, authenticated;
