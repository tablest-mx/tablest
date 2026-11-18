-- Pantalla de cocina, Tarea 1 (parte 2 de 2): el puesto `cook` (agregado en la 0041, ya
-- confirmado) recibe `kitchen.manage` y es un empleado con PIN como cajero y mesero.
--
-- Cocina NO recibe ningún otro permiso: no abre turnos ni cuentas, no cobra, no ve ventas,
-- catálogo ni equipo (las funciones de esos módulos exigen order.manage, payment.take,
-- shift.manage, catalog.manage, staff.manage... que cocina no tiene).
--
-- "Puestos con PIN" pasan de (cajero, mesero) a (cajero, mesero, cocina) en TODOS los
-- lugares donde la base los nombra, con el mismo comportamiento para los dos de antes:
--   * `pin_attempt` (0006): entrar con PIN.
--   * `list_pin_staff` (0006): quién aparece en la pantalla de entrada.
--   * `memberships_authorization_pin_length` (0008): el PIN de entrada no exige 6 dígitos.
--   * `memberships_org_id_pin_hash_login_key` (0008): PIN de entrada único por negocio.
--   * `clear_pin_on_role_boundary` (0008): cruzar la frontera (con PIN ↔ con correo) borra el PIN.
--   * `memberships_revoke_sessions_on_change` (0007): dejar un puesto con PIN revoca sus sesiones.
-- Moverse ENTRE puestos con PIN (p. ej. mesero → cocina) conserva el PIN, como cajero ↔ mesero.

-- ---------------------------------------------------------------------------
-- Siembra y relleno del permiso de cocina
-- ---------------------------------------------------------------------------

-- Mismo cuerpo y propiedades que en 0034, más `cook` → `kitchen.manage`.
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
  select new.id, 'waiter'::public.member_role, 'order.manage'
  union all
  select new.id, 'cook'::public.member_role, 'kitchen.manage';
  return new;
end;
$$;

-- Relleno de los negocios que ya existen (cocina): una sola vez, aquí. Dueño y gerente lo
-- recibieron en la 0041. `tests/db/kitchen_settings.test.ts` ejecuta este bloque tal cual.
-- relleno:inicio
insert into public.role_permissions (org_id, role, permission_key)
select o.id, 'cook'::public.member_role, 'kitchen.manage'
  from public.orgs o
on conflict do nothing;
-- relleno:fin

-- ---------------------------------------------------------------------------
-- Entrar con PIN
-- ---------------------------------------------------------------------------

-- pin_attempt: igual que en 0006, con cocina entre los puestos con PIN.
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
     or m.role not in ('cashier', 'waiter', 'cook') then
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

-- list_pin_staff: igual que en 0006, con cocina.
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
     and m.role in ('cashier', 'waiter', 'cook')
     and public.is_staff_email(u.email)
     and coalesce(u.raw_app_meta_data ->> 'staff', '') = 'true'
   order by m.display_name, m.id
$$;

-- `create or replace` conserva los privilegios; se repiten por claridad (0005/0006).
revoke all on function public.pin_attempt(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.list_pin_staff(uuid)          from public, anon, authenticated;
grant execute on function public.pin_attempt(uuid, uuid, text) to service_role;
grant execute on function public.list_pin_staff(uuid)          to service_role;

-- ---------------------------------------------------------------------------
-- Restricciones de PIN en memberships (0008)
-- ---------------------------------------------------------------------------

alter table public.memberships drop constraint memberships_authorization_pin_length;
alter table public.memberships
  add constraint memberships_authorization_pin_length
    check (role in ('cashier', 'waiter', 'cook') or pin_hash is null or coalesce(pin_length, 0) = 6);

-- El nombre se conserva: el servidor reconoce así el error de "PIN repetido".
drop index public.memberships_org_id_pin_hash_login_key;
create unique index memberships_org_id_pin_hash_login_key
  on public.memberships (org_id, pin_hash)
  where role in ('cashier', 'waiter', 'cook');

-- Mismo cuerpo que en 0008, con cocina entre los puestos con PIN.
create or replace function public.clear_pin_on_role_boundary()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (old.role in ('cashier', 'waiter', 'cook')) is distinct from (new.role in ('cashier', 'waiter', 'cook')) then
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

-- Mismo disparador que en 0007, con cocina entre los puestos con PIN.
drop trigger memberships_revoke_sessions_on_change on public.memberships;
create trigger memberships_revoke_sessions_on_change
  after update of active, role on public.memberships
  for each row
  when (
    (old.active and not new.active)
    or (old.role in ('cashier', 'waiter', 'cook') and new.role not in ('cashier', 'waiter', 'cook'))
  )
  execute function public.revoke_sessions_on_membership_change();
