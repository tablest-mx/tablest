-- Seguridad (auditoría, hallazgo M4): PIN de entrada a la caja (cajero, mesero, cocina).
--
-- 1. Bloqueo ESCALONADO en `pin_attempt` (antes: 5 fallos = 5 minutos, siempre igual, es decir
--    1 intento por minuto sostenido; un PIN de 4 dígitos caía en ~7 días con la cookie del
--    equipo). Ahora, con fallos acumulados dentro de una ventana de 24 h:
--      1.er bloqueo 5 min, 2.º 15 min, 3.º 1 h, 4.º y siguientes 24 h.
--    La ventana corre desde el último fallo o desde el fin del último bloqueo (lo más reciente):
--    al vencer un bloqueo de 24 h no se regresa a 5 min. Acertar el PIN (o que el dueño lo
--    restablezca, `set_member_pin`) reinicia la escalera. Es por empleado: los fallos de uno no
--    bloquean ni escalan a otro. Reutiliza `pin_lock_level` y `pin_last_failure_at` (0008), que
--    hasta hoy solo usaba el PIN de autorización de gerentes y dueños: los puestos con PIN de
--    entrada nunca autorizan (0008), así que las dos escaleras no se cruzan.
--
-- 2. Tope de filas en `access_log` por intentos que no cuentan como fallo evaluado:
--      * `pin_login_while_locked`: una fila por bloqueo (antes, una por intento).
--      * `pin_login_unknown`, `pin_login_inactive`, `pin_login_not_allowed`: una fila por
--        negocio, membresía y evento cada 15 minutos.
--    `pin_login_failed` y `pin_locked` ya quedan acotados por la escalera (5 por bloqueo).
--
-- 3. PIN de entrada NUEVO de 5 o 6 dígitos (disparador `memberships_new_pin_length`): al dar
--    de alta o cambiar el PIN de un cajero, mesero o cocinero, `pin_length` debe ser 5 o 6.
--    La base solo ve el hash, así que confía en la longitud que declara el servidor (que la
--    valida en `isValidNewPin`, src/lib/auth/pin.ts). Los PIN de 4 dígitos que YA existen no
--    se tocan y siguen entrando (el disparador solo mira cambios del PIN, no de puesto).

-- ---------------------------------------------------------------------------
-- Escalera de bloqueo
-- ---------------------------------------------------------------------------

-- Misma firma y propiedades que en 0007 (la llama `register_pin_failure`, que usa `pin_attempt`).
create or replace function public.register_pin_failure_as(
  p_membership    uuid,
  p_failed_event  text,
  p_locked_event  text,
  p_actor         uuid,
  p_detail        text
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  m        public.memberships%rowtype;
  v_ref    timestamptz;
  v_level  integer;
  v_tries  integer;
  v_until  timestamptz;
begin
  select * into m
    from public.memberships x
   where x.id = p_membership
     for update;
  if not found then
    return null;
  end if;
  if m.pin_locked_until is not null and m.pin_locked_until > now() then
    return m.pin_locked_until;  -- bloqueo vigente: no se toca ni se anota
  end if;

  -- Ventana de 24 h desde lo más reciente: el último fallo o el fin del último bloqueo.
  v_ref := greatest(m.pin_last_failure_at, m.pin_locked_until);
  v_level := case when v_ref is null or v_ref < now() - interval '24 hours' then 0 else m.pin_lock_level end;
  v_tries := case when m.pin_locked_until is not null then 1 else m.pin_failed_attempts + 1 end;

  if v_tries >= 5 then
    v_until := now() + case least(v_level, 3)
      when 0 then interval '5 minutes'
      when 1 then interval '15 minutes'
      when 2 then interval '1 hour'
      else interval '24 hours'
    end;
    v_level := least(v_level + 1, 4);
  end if;

  update public.memberships
     set pin_failed_attempts = v_tries,
         pin_locked_until = v_until,
         pin_lock_level = v_level,
         pin_last_failure_at = now()
   where id = m.id;

  insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
  values (m.org_id, m.id, p_actor, p_failed_event, p_detail);
  if v_until is not null then
    insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
    values (m.org_id, m.id, p_actor, p_locked_event, p_detail);
  end if;
  return v_until;
end;
$$;

-- Acertar reinicia también la escalera (misma firma que en 0005).
create or replace function public.reset_pin_failures(p_membership uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.memberships
     set pin_failed_attempts = 0,
         pin_locked_until = null,
         pin_lock_level = 0,
         pin_last_failure_at = null
   where id = p_membership
     and (pin_failed_attempts <> 0
          or pin_locked_until is not null
          or pin_lock_level <> 0
          or pin_last_failure_at is not null)
$$;

-- ---------------------------------------------------------------------------
-- Bitácora acotada (ayudante interno, NO ejecutable por la API)
-- ---------------------------------------------------------------------------

-- Anota `p_event` solo si no hay ya una fila igual (negocio, membresía —o ninguna— y evento)
-- desde `p_since`. Un negocio inexistente no anota nada (como antes `pin_login_unknown`).
create function public._pin_log_once(p_org uuid, p_membership uuid, p_event text, p_since timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Intentos simultáneos del mismo caso no duplican la fila.
  perform pg_advisory_xact_lock(
    hashtextextended('pin-log:' || p_org::text || ':' || coalesce(p_membership::text, '-') || ':' || p_event, 0)
  );
  insert into public.access_log (org_id, membership_id, event)
  select o.id, p_membership, p_event
    from public.orgs o
   where o.id = p_org
     and not exists (
       select 1
         from public.access_log l
        where l.org_id = p_org
          and l.created_at >= p_since
          and l.event = p_event
          and l.membership_id is not distinct from p_membership
     );
end;
$$;

revoke all on function public._pin_log_once(uuid, uuid, text, timestamptz) from public, anon, authenticated;

-- pin_attempt: igual que en 0042 salvo la bitácora acotada. Misma firma, permisos y respuestas.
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
    perform public._pin_log_once(p_org, null, 'pin_login_unknown', now() - interval '15 minutes');
    return query select 'invalid'::text, null::uuid;
    return;
  end if;

  if not m.active then
    perform public._pin_log_once(m.org_id, m.id, 'pin_login_inactive', now() - interval '15 minutes');
    return query select 'inactive'::text, null::uuid;
    return;
  end if;

  select public.is_staff_email(u.email) and coalesce(u.raw_app_meta_data ->> 'staff', '') = 'true'
    into v_staff
    from auth.users u where u.id = m.user_id;

  if m.pin_hash is null
     or not coalesce(v_staff, false)
     or m.role not in ('cashier', 'waiter', 'cook') then
    perform public._pin_log_once(m.org_id, m.id, 'pin_login_not_allowed', now() - interval '15 minutes');
    return query select 'invalid'::text, null::uuid;
    return;
  end if;

  if m.pin_locked_until is not null and m.pin_locked_until > now() then
    -- Una fila por bloqueo: el bloqueo empezó con el último fallo evaluado.
    perform public._pin_log_once(
      m.org_id, m.id, 'pin_login_while_locked',
      coalesce(m.pin_last_failure_at, m.pin_locked_until - interval '24 hours')
    );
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

-- ---------------------------------------------------------------------------
-- PIN de entrada nuevo: 5 o 6 dígitos
-- ---------------------------------------------------------------------------

create function public.memberships_new_pin_length()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.pin_hash is not null
     and new.role in ('cashier', 'waiter', 'cook')
     and (tg_op = 'INSERT'
          or new.pin_hash is distinct from old.pin_hash
          or new.pin_length is distinct from old.pin_length)
     and coalesce(new.pin_length, 0) not between 5 and 6 then
    raise exception 'pin_too_short' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function public.memberships_new_pin_length() from public, anon, authenticated;

-- Corre después de `memberships_clear_pin_on_role_boundary` (orden alfabético): si cruzar de
-- puesto borra el PIN, aquí ya llega nulo.
create trigger memberships_new_pin_length
  before insert or update of pin_hash, pin_length on public.memberships
  for each row execute function public.memberships_new_pin_length();
