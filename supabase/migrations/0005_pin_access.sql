-- Acceso con PIN (Tarea 5) y cierre de huecos de las membresías.
--
-- Reglas de esta migración:
--   * El cliente ya NO inserta membresías: el alta de personal pasa por el servidor.
--   * Un negocio nunca se queda sin dueño activo (disparador).
--   * Las cuentas internas de empleado (`<uuid>@staff.invalid`, creadas por el
--     servidor) no tienen ni pueden llegar a tener contraseña, correo real ni
--     teléfono: la única forma de abrirles sesión es el PIN verificado en el servidor.
--   * El bloqueo por intentos fallidos vive en la base y es atómico (candado de fila).
--   * Toda función nueva es solo para `service_role`: el cliente no ejecuta ninguna.

-- ---------------------------------------------------------------------------
-- 1. El cliente no crea membresías
-- ---------------------------------------------------------------------------

revoke insert on public.memberships from authenticated;
-- Sin privilegio la política sobra; se quita para que un `grant` futuro por error
-- no reabra la inserción (sin política, RLS la niega).
drop policy memberships_insert on public.memberships;

-- ---------------------------------------------------------------------------
-- 2. Bitácora: quién hizo el cambio (p. ej. quién restableció un PIN)
-- ---------------------------------------------------------------------------

alter table public.access_log
  add column actor_membership_id uuid,
  add foreign key (org_id, actor_membership_id)
    references public.memberships (org_id, id)
    on delete set null (actor_membership_id);

-- La bitácora anota el instante real de cada evento, no el inicio de la transacción:
-- así dos eventos del mismo intento (fallo y bloqueo) quedan en su orden.
alter table public.access_log
  alter column created_at set default clock_timestamp();

-- ---------------------------------------------------------------------------
-- 3. Protección del último dueño
-- ---------------------------------------------------------------------------

-- Rechaza cualquier update/delete que deje al negocio sin dueño activo. Corre
-- DESPUÉS de cada fila (ve el resultado completo de la sentencia) y toma un
-- candado sobre el negocio para que dos dueños no puedan darse de baja a la vez.
-- Si el negocio ya no existe es un borrado en cascada del negocio: se permite.
-- SECURITY DEFINER: debe contar dueños sin pasar por el RLS de quien ejecuta.
-- SQLSTATE 42501: es una operación no permitida, igual que una política.
create function public.protect_last_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role <> 'owner' or not old.active then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.role = 'owner' and new.active and new.org_id = old.org_id then
    return null;
  end if;

  perform 1 from public.orgs o where o.id = old.org_id for no key update;
  if not found then
    return null;
  end if;

  if not exists (
    select 1 from public.memberships m
     where m.org_id = old.org_id and m.role = 'owner' and m.active
  ) then
    raise exception 'last_owner' using errcode = '42501';
  end if;
  return null;
end;
$$;

revoke all on function public.protect_last_owner() from public, anon, authenticated;

create trigger memberships_protect_last_owner
  after update or delete on public.memberships
  for each row execute function public.protect_last_owner();

-- ---------------------------------------------------------------------------
-- 4. Cuentas internas de empleado: sin credenciales propias
-- ---------------------------------------------------------------------------

-- Una cuenta interna es un usuario de Auth con correo `@staff.invalid` (TLD
-- reservado por RFC 2606: no existe ni puede recibir correo) creado por el servidor
-- con `app_metadata.staff = true`.
create function public.is_staff_email(p_email text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(right(lower(p_email), 14) = '@staff.invalid', false)
$$;

-- Guardia sobre auth.users:
--   * la cuenta interna nace SIN contraseña (GoTrue genera una aleatoria al crear
--     un usuario sin contraseña; aquí se anula) y nunca puede quedarse con una:
--     cualquier escritura posterior la vuelve a dejar en null;
--   * no puede cambiar de correo ni tener teléfono. Sin esto un empleado con sesión
--     abierta podría ponerse contraseña o correo real y entrar desde cualquier
--     lugar, saltándose el PIN y la computadora vinculada;
--   * una cuenta con correo real no puede mudarse al dominio interno.
-- Registrarse por cuenta propia con el dominio interno no sirve de nada: la cuenta
-- queda sin contraseña y sin la marca `app_metadata.staff` (que solo pone la API de
-- administración), así que ninguna función de PIN la trata como empleado.
-- No llama a otras funciones: corre con el rol de GoTrue (supabase_auth_admin).
create function public.guard_staff_auth_user()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_new_staff boolean := coalesce(right(lower(new.email), 14) = '@staff.invalid', false);
begin
  if tg_op = 'INSERT' then
    if v_new_staff then
      new.encrypted_password := null;
    end if;
    return new;
  end if;

  if coalesce(right(lower(old.email), 14) = '@staff.invalid', false) then
    if new.email is distinct from old.email
       or coalesce(new.email_change, '') <> ''
       or new.phone is not null
       or coalesce(new.phone_change, '') <> '' then
      raise exception 'staff_account_locked' using errcode = '42501';
    end if;
    new.encrypted_password := null;
  elsif v_new_staff
        or coalesce(right(lower(new.email_change), 14) = '@staff.invalid', false) then
    raise exception 'staff_account_reserved' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.is_staff_email(text)    from public, anon, authenticated;
revoke all on function public.guard_staff_auth_user() from public, anon, authenticated;
grant execute on function public.is_staff_email(text) to service_role;

create trigger users_guard_staff
  before insert or update on auth.users
  for each row execute function public.guard_staff_auth_user();

-- ---------------------------------------------------------------------------
-- 5. PIN: intentos, bloqueo y bitácora
-- ---------------------------------------------------------------------------

-- Suma un intento fallido; al llegar a 5 bloquea 5 minutos. El candado de fila
-- hace que los intentos concurrentes se cuenten uno a uno. Mientras hay bloqueo vigente no cambia nada. Si el bloqueo ya venció, el
-- contador empieza de nuevo. Devuelve hasta cuándo queda bloqueado (o null).
create function public.register_pin_failure(p_membership uuid)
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
  -- El candado de fila serializa los intentos concurrentes: cada uno lee el
  -- contador que dejó el anterior.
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

  insert into public.access_log (org_id, membership_id, event)
  values (v_org, p_membership, 'pin_login_failed');
  if v_until is not null then
    insert into public.access_log (org_id, membership_id, event)
    values (v_org, p_membership, 'pin_locked');
  end if;
  return v_until;
end;
$$;

create function public.reset_pin_failures(p_membership uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.memberships
     set pin_failed_attempts = 0, pin_locked_until = null
   where id = p_membership
     and (pin_failed_attempts <> 0 or pin_locked_until is not null)
$$;

-- Un intento de entrada con PIN, completo y atómico. El servidor calcula el hash
-- del PIN tecleado (determinista por negocio, con secreto de servidor) y aquí se
-- compara bajo candado de fila, así que N intentos concurrentes se evalúan uno
-- tras otro y nunca se prueban más PIN que el límite.
--
--   'ok'       PIN correcto: reinicia el contador y devuelve el usuario.
--   'locked'   bloqueado (o este intento fallido lo bloqueó). Con bloqueo vigente
--              NO se compara el PIN: la respuesta no dice si era el correcto.
--   'inactive' empleado desactivado. Tampoco se compara el PIN.
--   'invalid'  PIN incorrecto, membresía inexistente, de otro negocio, sin PIN o
--              que no es una cuenta interna (dueños y gerentes con correo entran
--              con correo: un PIN nunca abre la sesión de una cuenta con correo).
create function public.pin_attempt(p_org uuid, p_membership uuid, p_pin_hash text)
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

  if m.pin_hash is null or not coalesce(v_staff, false) then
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
    insert into public.access_log (org_id, membership_id, event)
    values (m.org_id, m.id, 'pin_login_ok');
    return query select 'ok'::text, m.user_id;
    return;
  end if;

  v_until := public.register_pin_failure(m.id);
  return query select case when v_until is not null then 'locked' else 'invalid' end, null::uuid;
end;
$$;

-- Fija o restablece el PIN de una membresía (hash ya calculado por el servidor),
-- limpia intentos y bloqueo, y lo anota. La unicidad (org_id, pin_hash) rechaza un
-- PIN repetido dentro del negocio con 23505.
create function public.set_member_pin(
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
begin
  if p_pin_hash is null or length(p_pin_hash) < 20 then
    raise exception 'set_member_pin: hash inválido' using errcode = '22023';
  end if;
  if p_event not in ('pin_set', 'pin_reset') then
    raise exception 'set_member_pin: evento inválido' using errcode = '22023';
  end if;
  update public.memberships
     set pin_hash = p_pin_hash, pin_failed_attempts = 0, pin_locked_until = null
   where id = p_membership and org_id = p_org;
  if not found then
    return false;
  end if;
  insert into public.access_log (org_id, membership_id, actor_membership_id, event)
  values (p_org, p_membership, p_actor, p_event);
  return true;
end;
$$;

-- Empleados que pueden entrar con PIN en la computadora vinculada a un negocio:
-- activos, con PIN y con cuenta interna. Solo id y nombre.
create function public.list_pin_staff(p_org uuid)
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
     and public.is_staff_email(u.email)
     and coalesce(u.raw_app_meta_data ->> 'staff', '') = 'true'
   order by m.display_name, m.id
$$;

-- Anota una entrada con correo (correcta o fallida) en cada negocio donde ese
-- correo tiene membresía activa. Con correo desconocido no anota nada.
create function public.log_email_login(p_email text, p_ok boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.access_log (org_id, membership_id, event)
  select m.org_id, m.id, case when p_ok then 'email_login_ok' else 'email_login_failed' end
    from auth.users u
    join public.memberships m on m.user_id = u.id and m.active
   where lower(u.email) = lower(btrim(p_email))
$$;

revoke all on function public.register_pin_failure(uuid)                   from public, anon, authenticated;
revoke all on function public.reset_pin_failures(uuid)                     from public, anon, authenticated;
revoke all on function public.pin_attempt(uuid, uuid, text)                from public, anon, authenticated;
revoke all on function public.set_member_pin(uuid, uuid, text, uuid, text) from public, anon, authenticated;
revoke all on function public.list_pin_staff(uuid)                         from public, anon, authenticated;
revoke all on function public.log_email_login(text, boolean)               from public, anon, authenticated;

grant execute on function public.register_pin_failure(uuid)                   to service_role;
grant execute on function public.reset_pin_failures(uuid)                     to service_role;
grant execute on function public.pin_attempt(uuid, uuid, text)                to service_role;
grant execute on function public.set_member_pin(uuid, uuid, text, uuid, text) to service_role;
grant execute on function public.list_pin_staff(uuid)                         to service_role;
grant execute on function public.log_email_login(text, boolean)               to service_role;

-- ---------------------------------------------------------------------------
-- 6. register_org: las cuentas internas de empleado no registran negocios
-- ---------------------------------------------------------------------------
-- Misma función de 0004 más una comprobación al inicio.

create or replace function public.register_org(
  p_org_name     text,
  p_branch_name  text,
  p_display_name text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_org    text := btrim(p_org_name);
  v_branch text := btrim(p_branch_name);
  v_name   text := btrim(p_display_name);
  v_org_id uuid;
  v_owned  integer;
begin
  if v_uid is null then
    raise exception 'register_org: sesión requerida' using errcode = '42501';
  end if;
  -- Una cuenta interna de empleado no registra negocios: quedaría como dueña una
  -- cuenta sin correo ni contraseña, que solo entra con PIN en la caja de otro negocio.
  if exists (select 1 from auth.users u where u.id = v_uid and public.is_staff_email(u.email)) then
    raise exception 'register_org: las cuentas de empleado no registran negocios' using errcode = '42501';
  end if;
  if v_org is null or length(v_org) = 0 or length(v_org) > 120 then
    raise exception 'register_org: nombre de negocio inválido' using errcode = '22023';
  end if;
  if v_branch is null or length(v_branch) = 0 or length(v_branch) > 120 then
    raise exception 'register_org: nombre de sucursal inválido' using errcode = '22023';
  end if;
  if v_name is null or length(v_name) = 0 or length(v_name) > 120 then
    raise exception 'register_org: nombre de usuario inválido' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_uid::text, 0));

  select count(*) into v_owned
    from public.memberships m
   where m.user_id = v_uid and m.role = 'owner' and m.active;
  if v_owned >= 10 then
    raise exception 'org_limit_reached' using errcode = 'P0001';
  end if;

  insert into public.orgs (name) values (v_org) returning id into v_org_id;
  insert into public.branches (org_id, name) values (v_org_id, v_branch);
  insert into public.memberships (org_id, user_id, role, display_name)
  values (v_org_id, v_uid, 'owner', v_name);

  return v_org_id;
end;
$$;

revoke all on function public.register_org(text, text, text) from public, anon;
grant execute on function public.register_org(text, text, text) to authenticated;
