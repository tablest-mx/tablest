-- Bloque 3A, Tarea 1: permisos finos `order.manage` y `shift.manage`, y las mesas
-- de cada sucursal (`dining_tables`).
--
-- Reglas (especificación del Bloque 3A, sección 1; mismas que 0001 y 0010):
--   * Toda tabla lleva `org_id`, RLS y privilegios mínimos explícitos (0002 dejó
--     cerrados los privilegios por defecto).
--   * Lectura de mesas: cualquier miembro activo del negocio. Escritura: solo con
--     `catalog.manage` (las mesas son parte de la configuración del local).
--   * Una mesa no se borra, se desactiva: sin privilegio ni política de DELETE.
--     Borrar el negocio sí la arrastra (cascada desde orgs).
--   * La referencia a la sucursal es una clave foránea COMPUESTA (org_id, branch_id):
--     una mesa nunca puede apuntar a la sucursal de otro negocio.

-- ---------------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------------

insert into public.permissions (key) values ('order.manage'), ('shift.manage');

-- Punto de partida de cada negocio nuevo. Antes (0001): el dueño recibe todo, el
-- gerente todo menos `settings.manage`, cajero y mesero nada. Ahora cajero y mesero
-- reciben además lo mínimo para trabajar: tomar y modificar cuentas
-- (`order.manage`: cajero y mesero) y abrir/cerrar turnos de caja (`shift.manage`:
-- solo cajero). Siguen siendo filas normales que el dueño edita después.
-- Mismas propiedades que en 0001: disparador (no security definer), search_path
-- vacío, nombres calificados; el revoke y el dueño (postgres) se conservan porque
-- `create or replace` no cambia ni propietario ni privilegios de la función.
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
    from (values ('order.manage'), ('shift.manage')) as k (key)
  union all
  select new.id, 'waiter'::public.member_role, 'order.manage';
  return new;
end;
$$;

-- Relleno de los negocios que ya existen. Se hace UNA sola vez, aquí, justo cuando
-- las claves nacen: así no se vuelve a conceder nada que un dueño haya quitado
-- después. (`on conflict do nothing` protege solo contra repetir la migración.)
insert into public.role_permissions (org_id, role, permission_key)
select o.id, g.role, g.key
  from public.orgs o
 cross join (values
    ('owner'::public.member_role,   'order.manage'),
    ('owner'::public.member_role,   'shift.manage'),
    ('manager'::public.member_role, 'order.manage'),
    ('manager'::public.member_role, 'shift.manage'),
    ('cashier'::public.member_role, 'order.manage'),
    ('cashier'::public.member_role, 'shift.manage'),
    ('waiter'::public.member_role,  'order.manage')
 ) as g (role, key)
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Mesas
-- ---------------------------------------------------------------------------

-- `branches (org_id, id)` ya es único desde 0001 (para esta clase de claves foráneas).
create table public.dining_tables (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs (id) on delete cascade,
  branch_id  uuid not null,
  name       text not null
    check (name = btrim(name) and length(name) between 1 and 120),
  sort_order integer not null default 0,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, id),
  -- Un nombre de mesa se usa una vez por sucursal (otra sucursal puede repetirlo).
  unique (org_id, branch_id, name),
  foreign key (org_id, branch_id)
    references public.branches (org_id, id) on delete cascade
);
create index dining_tables_org_branch_sort_idx
  on public.dining_tables (org_id, branch_id, sort_order);

-- ---------------------------------------------------------------------------
-- Privilegios (mínimos y explícitos)
-- ---------------------------------------------------------------------------

revoke all on table public.dining_tables from public, anon, authenticated;
grant all on table public.dining_tables to service_role;

grant select on public.dining_tables to authenticated;
-- `id` lo genera la base; `org_id` y `branch_id` se indican al insertar pero nunca
-- se cambian (una mesa no se muda de sucursal ni de negocio).
grant insert (org_id, branch_id, name, sort_order, active) on public.dining_tables to authenticated;
grant update (name, sort_order, active)                    on public.dining_tables to authenticated;
-- Sin DELETE: una mesa se desactiva, no se borra.

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

alter table public.dining_tables enable row level security;

create policy dining_tables_select on public.dining_tables
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy dining_tables_insert on public.dining_tables
  for insert to authenticated
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy dining_tables_update on public.dining_tables
  for update to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')))
  with check ((select public.has_permission(org_id, 'catalog.manage')));
