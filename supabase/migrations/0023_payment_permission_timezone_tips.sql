-- Bloque 3B, Tarea 1: permiso `payment.take`, zona horaria de la sucursal y
-- configuración de propinas (`tip_settings`, `tip_areas`, `memberships.tip_area_id`).
--
-- Reglas (especificación del Bloque 3B, secciones 1 y 2.6; mismas que 0010 y 0015):
--   * Tablas nuevas con `org_id`, claves compuestas `(org_id, id)`, RLS de lectura
--     por `auth_org_ids()`, `revoke all` y solo `grant select` a `authenticated`.
--   * Toda escritura pasa por funciones `security definer` que identifican a quien
--     llama (`_caller_membership`) y comprueban `settings.manage`.
--   * Un área de propinas nunca se borra (se desactiva): el disparador de guardia
--     decide por columnas, vale para `service_role` y solo deja borrar cuando el
--     negocio ya no existe (cascada de `orgs`).
--   * `branches.timezone` no tiene escritura para clientes: se retira el INSERT de
--     tabla completa de `authenticated` y se concede por columnas (sin `timezone`);
--     el UPDATE ya era solo de `name`. Su editor llega con el bloque de Personalización.

-- ---------------------------------------------------------------------------
-- Permiso payment.take
-- ---------------------------------------------------------------------------

insert into public.permissions (key) values ('payment.take');

-- Punto de partida de cada negocio nuevo. Respecto a 0014 el cajero recibe además
-- `payment.take`; el gerente lo recibe por la regla "todo menos `settings.manage`" y
-- el mesero no cobra (el dueño puede dárselo). Mismas propiedades que en 0001/0014.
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

-- Relleno de los negocios que ya existen: UNA sola vez, aquí, cuando la clave nace
-- (no se vuelve a conceder lo que un dueño quite después).
insert into public.role_permissions (org_id, role, permission_key)
select o.id, g.role, 'payment.take'
  from public.orgs o
 cross join (values
    ('owner'::public.member_role),
    ('manager'::public.member_role),
    ('cashier'::public.member_role)
 ) as g (role)
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Zona horaria de la sucursal
-- ---------------------------------------------------------------------------

alter table public.branches
  add column timezone text not null default 'America/Cancun';

-- Antes: INSERT de tabla completa (incluiría `timezone`). Ahora por columnas.
revoke insert on public.branches from authenticated;
grant insert (org_id, name) on public.branches to authenticated;
-- El UPDATE ya es solo de `name` (0001); `timezone` queda sin escritura.

-- ---------------------------------------------------------------------------
-- Tablas de propinas
-- ---------------------------------------------------------------------------

create table public.tip_settings (
  org_id uuid primary key references public.orgs (id) on delete cascade,
  mode   text not null default 'business' check (mode in ('business', 'staff'))
);

create table public.tip_areas (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs (id) on delete cascade,
  name       text not null
    check (name = btrim(name) and length(name) between 1 and 60),
  share_bps  integer not null check (share_bps between 0 and 10000),
  sort_order integer not null default 0,
  active     boolean not null default true,
  unique (org_id, id),
  -- Diferible: permite intercambiar nombres entre áreas dentro de una misma llamada
  -- (`set_tip_config` la vuelve inmediata al final para que el error sea atrapable).
  constraint tip_areas_org_name_key unique (org_id, name) deferrable initially deferred
);
create index tip_areas_org_sort_idx on public.tip_areas (org_id, sort_order);

alter table public.memberships add column tip_area_id uuid;
alter table public.memberships
  add constraint memberships_tip_area_fk
  foreign key (org_id, tip_area_id) references public.tip_areas (org_id, id);

-- ---------------------------------------------------------------------------
-- Disparadores de guardia (decisión por columnas, vale para service_role)
-- ---------------------------------------------------------------------------

-- Un área no se borra ni cambia de negocio ni de id; la configuración tampoco se
-- borra. Borrar solo se permite cuando el negocio ya no existe (cascada de `orgs`).
create function public.tip_areas_guard()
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
  if new.id <> old.id or new.org_id <> old.org_id then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger tip_areas_guard
  before update or delete on public.tip_areas
  for each row execute function public.tip_areas_guard();

create function public.tip_settings_guard()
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
  if new.org_id <> old.org_id then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger tip_settings_guard
  before update or delete on public.tip_settings
  for each row execute function public.tip_settings_guard();

-- ---------------------------------------------------------------------------
-- Privilegios y RLS: los clientes solo leen
-- ---------------------------------------------------------------------------

revoke all on table public.tip_settings, public.tip_areas from public, anon, authenticated;
grant all on table public.tip_settings, public.tip_areas to service_role;
grant select on public.tip_settings, public.tip_areas to authenticated;

-- La pantalla de propinas lee el área de cada empleado; no es un dato sensible
-- (la lista de columnas legibles de `memberships` ya excluye las del PIN).
grant select (tip_area_id) on public.memberships to authenticated;

alter table public.tip_settings enable row level security;
alter table public.tip_areas enable row level security;

create policy tip_settings_select on public.tip_settings
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy tip_areas_select on public.tip_areas
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

-- ---------------------------------------------------------------------------
-- Funciones públicas
-- ---------------------------------------------------------------------------

-- Errores (message exacto): forbidden (42501), invalid, not_found (P0001).

-- Guarda en una transacción el modo y la lista COMPLETA de áreas. `p_areas` es un
-- arreglo de 0 a 20 objetos {id|null, name, share_bps, active}: `id` nulo inserta,
-- con `id` actualiza; `sort_order` es la posición en la lista (desde 1). Un área
-- nunca se borra: si falta alguna de las existentes, `invalid`. Con 'staff' exige
-- al menos un área activa y que las activas sumen 10000. Devuelve
-- {mode, areas: [{id, name, share_bps, sort_order, active}]}.
create function public.set_tip_config(p_org uuid, p_mode text, p_areas jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_elem jsonb;
  v_pos integer := 0;
  v_ids uuid[] := '{}';
  v_names text[] := '{}';
  v_id uuid;
  v_name text;
  v_share numeric;
  v_active boolean;
  v_active_count integer := 0;
  v_active_sum bigint := 0;
  v_result jsonb;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'settings.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_mode is null or p_mode not in ('business', 'staff')
     or p_areas is null or jsonb_typeof(p_areas) <> 'array'
     or jsonb_array_length(p_areas) > 20 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Fase 1: valida la forma de cada elemento sin tocar nada.
  for v_elem in select e from jsonb_array_elements(p_areas) as e loop
    if jsonb_typeof(v_elem) <> 'object'
       or jsonb_typeof(v_elem -> 'name') is distinct from 'string'
       or jsonb_typeof(v_elem -> 'share_bps') is distinct from 'number'
       or jsonb_typeof(v_elem -> 'active') is distinct from 'boolean'
       or coalesce(jsonb_typeof(v_elem -> 'id'), 'null') not in ('null', 'string') then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    v_name := btrim(v_elem ->> 'name');
    v_share := (v_elem ->> 'share_bps')::numeric;
    if length(v_name) not between 1 and 60
       or v_share <> trunc(v_share) or v_share < 0 or v_share > 10000 then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    if v_name = any (v_names) then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    v_names := v_names || v_name;
    if jsonb_typeof(v_elem -> 'id') = 'string' then
      begin
        v_id := (v_elem ->> 'id')::uuid;
      exception when invalid_text_representation then
        raise exception 'invalid' using errcode = 'P0001';
      end;
      if v_id = any (v_ids) then
        raise exception 'invalid' using errcode = 'P0001';
      end if;
      v_ids := v_ids || v_id;
    end if;
    if (v_elem ->> 'active')::boolean then
      v_active_count := v_active_count + 1;
      v_active_sum := v_active_sum + v_share::bigint;
    end if;
  end loop;

  if p_mode = 'staff' and (v_active_count = 0 or v_active_sum <> 10000) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Candado: la fila de configuración serializa dos guardados simultáneos.
  insert into public.tip_settings (org_id, mode) values (p_org, p_mode)
  on conflict (org_id) do update set mode = excluded.mode;

  -- Todas las áreas existentes deben venir en la lista, y las que traen id deben
  -- ser del negocio.
  if exists (
    select 1 from public.tip_areas t
     where t.org_id = p_org and not (t.id = any (v_ids))
  ) or (
    select count(*) from public.tip_areas t
     where t.org_id = p_org and t.id = any (v_ids)
  ) <> coalesce(array_length(v_ids, 1), 0) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  v_pos := 0;
  for v_elem in select e from jsonb_array_elements(p_areas) as e loop
    v_pos := v_pos + 1;
    v_name := btrim(v_elem ->> 'name');
    v_share := (v_elem ->> 'share_bps')::numeric;
    v_active := (v_elem ->> 'active')::boolean;
    if jsonb_typeof(v_elem -> 'id') = 'string' then
      update public.tip_areas
         set name = v_name, share_bps = v_share::integer,
             sort_order = v_pos, active = v_active
       where org_id = p_org and id = (v_elem ->> 'id')::uuid;
    else
      insert into public.tip_areas (org_id, name, share_bps, sort_order, active)
      values (p_org, v_name, v_share::integer, v_pos, v_active);
    end if;
  end loop;

  -- Vuelve inmediata la unicidad de nombre para que el choque se atrape aquí.
  begin
    set constraints public.tip_areas_org_name_key immediate;
  exception when unique_violation then
    raise exception 'invalid' using errcode = 'P0001';
  end;
  set constraints public.tip_areas_org_name_key deferred;

  select jsonb_build_object(
           'mode', p_mode,
           'areas', coalesce(jsonb_agg(jsonb_build_object(
             'id', t.id, 'name', t.name, 'share_bps', t.share_bps,
             'sort_order', t.sort_order, 'active', t.active
           ) order by t.sort_order, t.id), '[]'::jsonb))
    into v_result
    from public.tip_areas t
   where t.org_id = p_org;
  return v_result;
end;
$$;

-- Asigna (o quita, con `p_area` nulo) el área de propinas de un empleado.
-- `not_found` si la membresía no es del negocio; `invalid` si el área no es del
-- negocio o está inactiva. Devuelve {membership_id, tip_area_id}.
create function public.set_member_tip_area(p_org uuid, p_membership uuid, p_area uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'settings.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Candado de la membresía.
  perform 1 from public.memberships m
    where m.org_id = p_org and m.id = p_membership
      for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  if p_area is not null then
    -- `for share`: un guardado de configuración que desactive el área espera.
    perform 1 from public.tip_areas t
      where t.org_id = p_org and t.id = p_area and t.active
        for share;
    if not found then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
  end if;

  update public.memberships
     set tip_area_id = p_area
   where org_id = p_org and id = p_membership;

  return jsonb_build_object('membership_id', p_membership, 'tip_area_id', p_area);
end;
$$;

revoke all on function public.set_tip_config(uuid, text, jsonb)          from public, anon, authenticated;
revoke all on function public.set_member_tip_area(uuid, uuid, uuid)      from public, anon, authenticated;
grant execute on function public.set_tip_config(uuid, text, jsonb)       to authenticated, service_role;
grant execute on function public.set_member_tip_area(uuid, uuid, uuid)   to authenticated, service_role;
