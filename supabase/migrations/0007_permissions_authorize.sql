-- Tarea 6: autorización con PIN de gerente y correcciones pendientes de la Tarea 5.
--
--   * Gerentes y dueños entran con correo. Para autorizar acciones sensibles tienen un
--     PIN SOLO DE AUTORIZACIÓN, guardado en las mismas columnas (pin_hash,
--     pin_failed_attempts, pin_locked_until) y con el mismo bloqueo atómico que el PIN
--     de entrada, pero que nunca abre una sesión ni aparece en la pantalla de caja.
--   * `pin_authorize` es el intento completo, bajo candado de fila. Al acertar deja un
--     comprobante de un solo uso (`pin_authorizations`) que la acción sensible canjea
--     en el servidor: así "quién autorizó" nunca es un dato que mande el navegador.
--   * Toda función nueva es solo para `service_role`.
--   * Correcciones de la revisión de la Tarea 5: revocar sesiones al cambiar de puesto
--     y garantizar una sola sesión de empleado aunque entren dos a la vez.

-- ---------------------------------------------------------------------------
-- 1. Bitácora: detalle del evento (p. ej. qué permiso se autorizó)
-- ---------------------------------------------------------------------------

alter table public.access_log
  add column detail text check (detail is null or length(detail) <= 200);

-- ---------------------------------------------------------------------------
-- 2. Fallos de PIN: misma cuenta y mismo bloqueo, evento según el uso
-- ---------------------------------------------------------------------------

-- Igual que `register_pin_failure` de 0005 (candado de fila, 5 fallos → 5 minutos),
-- pero el nombre de los eventos lo pone quien llama: el PIN de entrada anota
-- `pin_login_failed` / `pin_locked`; el de autorización, `pin_authorize_failed` /
-- `pin_authorize_locked`. El contador y el bloqueo son los mismos.
create function public.register_pin_failure_as(
  p_membership   uuid,
  p_failed_event text,
  p_locked_event text,
  p_actor        uuid,
  p_detail       text
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org      uuid;
  v_attempts integer;
  v_until    timestamptz;
begin
  select m.org_id, m.pin_failed_attempts, m.pin_locked_until
    into v_org, v_attempts, v_until
    from public.memberships m
   where m.id = p_membership
     for update;
  if not found then
    return null;
  end if;
  if v_until is not null and v_until > now() then
    return v_until;  -- bloqueo vigente: no se toca ni se anota
  end if;

  v_attempts := case when v_until is not null then 1 else v_attempts + 1 end;
  v_until := case when v_attempts >= 5 then now() + interval '5 minutes' end;

  update public.memberships
     set pin_failed_attempts = v_attempts, pin_locked_until = v_until
   where id = p_membership;

  insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
  values (v_org, p_membership, p_actor, p_failed_event, p_detail);
  if v_until is not null then
    insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
    values (v_org, p_membership, p_actor, p_locked_event, p_detail);
  end if;
  return v_until;
end;
$$;

create or replace function public.register_pin_failure(p_membership uuid)
returns timestamptz
language sql
security definer
set search_path = ''
as $$
  select public.register_pin_failure_as(p_membership, 'pin_login_failed', 'pin_locked', null, null)
$$;

revoke all on function public.register_pin_failure_as(uuid, text, text, uuid, text) from public, anon, authenticated;
revoke all on function public.register_pin_failure(uuid)                           from public, anon, authenticated;
grant execute on function public.register_pin_failure_as(uuid, text, text, uuid, text) to service_role;
grant execute on function public.register_pin_failure(uuid)                           to service_role;

-- ---------------------------------------------------------------------------
-- 3. Comprobantes de autorización (un solo uso, 2 minutos)
-- ---------------------------------------------------------------------------

-- Los crea `pin_authorize` y los canjea `consume_pin_authorization`; ningún cliente
-- los escribe. La venta (bloques futuros) guardará `authorized_by` tomándolo de aquí.
create table public.pin_authorizations (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.orgs (id) on delete cascade,
  authorized_by  uuid not null,
  requested_by   uuid not null,
  permission_key text not null references public.permissions (key) on delete cascade,
  created_at     timestamptz not null default clock_timestamp(),
  expires_at     timestamptz not null,
  used_at        timestamptz,
  -- Quien autoriza y quien pide son membresías de ESE negocio.
  foreign key (org_id, authorized_by)
    references public.memberships (org_id, id) on delete cascade,
  foreign key (org_id, requested_by)
    references public.memberships (org_id, id) on delete cascade
);
create index pin_authorizations_org_idx on public.pin_authorizations (org_id, expires_at);

revoke all on table public.pin_authorizations from public, anon, authenticated;
grant all on table public.pin_authorizations to service_role;
-- Solo lectura, y solo para quien administra personal (igual que la bitácora).
grant select on public.pin_authorizations to authenticated;

alter table public.pin_authorizations enable row level security;

create policy pin_authorizations_select on public.pin_authorizations
  for select to authenticated
  using (public.has_permission(org_id, 'staff.manage'));

-- ---------------------------------------------------------------------------
-- 4. Autorizar con PIN de gerente
-- ---------------------------------------------------------------------------

-- Un intento de autorización, completo y atómico. El servidor calcula el hash del PIN
-- tecleado; aquí se compara bajo candado de fila con el contador y el bloqueo de
-- siempre. `p_org` y `p_requester` los pone el servidor a partir de la sesión de quien
-- pide (y de la cookie de la caja), nunca el navegador.
--
--   'ok'            PIN correcto: reinicia el contador, deja un comprobante de un solo
--                   uso y devuelve la membresía que autoriza. NO abre ni cierra sesiones.
--   'no_permission' la membresía no es de gerente o dueño, o su rol no tiene ese
--                   permiso en este negocio. Se responde SIN comparar el PIN y sin
--                   contar intentos: depende solo del puesto y de role_permissions,
--                   que cualquier miembro del negocio ya puede leer, así que no dice
--                   nada sobre el PIN de nadie ni sirve para adivinarlo.
--   'locked'        bloqueada (o este fallo la bloqueó). Con bloqueo vigente no se
--                   compara el PIN.
--   'inactive'      membresía desactivada (el servidor responde 'invalid').
--   'invalid'       PIN incorrecto; membresía inexistente o de otro negocio; sin PIN;
--                   cuenta interna de empleado (su PIN lo eligió quien la dio de alta:
--                   no vale como firma de un gerente); o quien pide no es miembro
--                   activo del negocio.
create function public.pin_authorize(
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

  if m.pin_hash is null or coalesce(v_internal, true) then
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
    perform public.reset_pin_failures(m.id);
    -- Los comprobantes viejos del negocio no se acumulan.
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

  v_until := public.register_pin_failure_as(
    m.id, 'pin_authorize_failed', 'pin_authorize_locked', v_requester, v_detail
  );
  return query
    select case when v_until is not null then 'locked' else 'invalid' end, null::uuid, null::uuid;
end;
$$;

-- Canjea un comprobante: una sola vez, solo quien lo pidió, solo para ese permiso,
-- solo en ese negocio y antes de que caduque. Además vuelve a comprobar, en el
-- momento del canje, que quien autorizó sigue activo y que su rol conserva el
-- permiso. Devuelve la membresía que autorizó, o null.
create function public.consume_pin_authorization(
  p_org           uuid,
  p_requester     uuid,
  p_authorization uuid,
  p_permission    text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_by uuid;
begin
  update public.pin_authorizations a
     set used_at = now()
   where a.id = p_authorization
     and a.org_id = p_org
     and a.requested_by = p_requester
     and a.permission_key = p_permission
     and a.used_at is null
     and a.expires_at > now()
     and exists (
       select 1 from public.memberships r
        where r.id = a.requested_by and r.org_id = a.org_id and r.active
     )
     and exists (
       select 1
         from public.memberships m
         join public.role_permissions rp
           on rp.org_id = m.org_id and rp.role = m.role and rp.permission_key = a.permission_key
        where m.id = a.authorized_by
          and m.org_id = a.org_id
          and m.active
          and m.role in ('manager', 'owner')
     )
  returning a.authorized_by into v_by;
  if v_by is null then
    return null;
  end if;
  insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
  values (p_org, v_by, p_requester, 'pin_authorization_used', left(p_permission, 100));
  return v_by;
end;
$$;

-- Quién puede autorizar ese permiso en un negocio: gerentes y dueños activos, con
-- cuenta de correo, con PIN de autorización y cuyo rol tiene el permiso. Solo id y
-- nombre.
create function public.list_pin_authorizers(p_org uuid, p_permission text)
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
     and m.role in ('manager', 'owner')
     and not public.is_staff_email(u.email)
     and exists (
       select 1 from public.role_permissions rp
        where rp.org_id = m.org_id and rp.role = m.role and rp.permission_key = p_permission
     )
   order by m.display_name, m.id
$$;

revoke all on function public.pin_authorize(uuid, uuid, uuid, text, text)        from public, anon, authenticated;
revoke all on function public.consume_pin_authorization(uuid, uuid, uuid, text)  from public, anon, authenticated;
revoke all on function public.list_pin_authorizers(uuid, text)                   from public, anon, authenticated;
grant execute on function public.pin_authorize(uuid, uuid, uuid, text, text)       to service_role;
grant execute on function public.consume_pin_authorization(uuid, uuid, uuid, text) to service_role;
grant execute on function public.list_pin_authorizers(uuid, text)                  to service_role;

-- ---------------------------------------------------------------------------
-- 5. Sesiones de empleado: revocar al cambiar de puesto
-- ---------------------------------------------------------------------------

-- Sustituye al disparador de 0006 (solo desactivación). Ahora también revoca cuando
-- el puesto deja de ser cajero o mesero: una sesión abierta con PIN no puede seguir
-- viva con poderes de gerente o dueño. `revoke_staff_sessions` solo toca cuentas
-- internas, así que a una cuenta con correo no le pasa nada.
drop trigger memberships_revoke_sessions_on_deactivate on public.memberships;
drop function public.revoke_sessions_on_deactivate();

create function public.revoke_sessions_on_membership_change()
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

revoke all on function public.revoke_sessions_on_membership_change() from public, anon, authenticated;

create trigger memberships_revoke_sessions_on_change
  after update of active, role on public.memberships
  for each row
  when (
    (old.active and not new.active)
    or (old.role in ('cashier', 'waiter') and new.role not in ('cashier', 'waiter'))
  )
  execute function public.revoke_sessions_on_membership_change();

-- ---------------------------------------------------------------------------
-- 6. Sesiones de empleado: una sola aunque entren dos a la vez
-- ---------------------------------------------------------------------------

-- Se llama DESPUÉS de abrir la sesión nueva. Deja viva solo la sesión más reciente de
-- esa cuenta interna y dice si la que pregunta es la que sobrevivió. Las llamadas se
-- serializan por cuenta: como cada entrada llama aquí después de abrir su sesión, al
-- terminar todas queda exactamente una (la última que se abrió), también si dos PIN
-- correctos llegaron a la vez y ambos pasaron `pin_attempt` antes de abrir nada.
-- Con una cuenta con correo no borra nada.
create function public.settle_staff_session(p_user uuid, p_session uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_latest uuid;
begin
  if not exists (
    select 1 from auth.users u
     where u.id = p_user
       and public.is_staff_email(u.email)
       and coalesce(u.raw_app_meta_data ->> 'staff', '') = 'true'
  ) then
    return exists (select 1 from auth.sessions s where s.id = p_session and s.user_id = p_user);
  end if;

  perform pg_advisory_xact_lock(hashtextextended('staff-session:' || p_user::text, 0));

  select s.id into v_latest
    from auth.sessions s
   where s.user_id = p_user
   order by s.created_at desc, s.id desc
   limit 1;
  if v_latest is null then
    return false;
  end if;

  delete from auth.sessions s where s.user_id = p_user and s.id <> v_latest;
  return v_latest = p_session;
end;
$$;

revoke all on function public.settle_staff_session(uuid, uuid) from public, anon, authenticated;
grant execute on function public.settle_staff_session(uuid, uuid) to service_role;
