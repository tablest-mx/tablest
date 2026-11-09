-- Núcleo multi-negocio: negocios, sucursales, membresías con rol, permisos finos
-- editables por negocio y bitácora de accesos.
--
-- Reglas de seguridad de esta migración (especificación, secciones 1 y 2):
--   * Toda tabla tiene RLS activado. El aislamiento entre negocios vive en la base,
--     nunca en filtros de la aplicación.
--   * Privilegios mínimos: se revoca todo a `anon` y `authenticated` y se concede
--     solo lo necesario, por columna donde hace falta. RLS decide QUÉ FILAS; los
--     privilegios deciden QUÉ OPERACIONES Y COLUMNAS.
--   * Lectura: solo filas de un negocio donde el usuario tiene membresía activa.
--   * Escritura: solo con el permiso fino correspondiente (`has_permission`).
--   * Las columnas del PIN no se conceden a ningún rol de cliente: solo el servidor
--     (clave de servicio) las lee y escribe.
--   * `org_id` nunca es actualizable desde el cliente (no se concede la columna),
--     así que una fila no puede mudarse de negocio.

-- ---------------------------------------------------------------------------
-- Tipos y tablas
-- ---------------------------------------------------------------------------

create type public.member_role as enum ('owner', 'manager', 'cashier', 'waiter');

create table public.orgs (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(btrim(name)) > 0),
  created_at timestamptz not null default now()
);

create table public.branches (
  id     uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id) on delete cascade,
  name   text not null check (length(btrim(name)) > 0),
  -- Permite claves foráneas compuestas (org_id, branch_id) en tablas operativas,
  -- para que una fila nunca apunte a la sucursal de otro negocio.
  unique (org_id, id)
);
create index branches_org_id_idx on public.branches (org_id);

create table public.memberships (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.orgs (id) on delete cascade,
  user_id             uuid not null references auth.users (id) on delete cascade,
  role                public.member_role not null,
  display_name        text not null check (length(btrim(display_name)) > 0),
  active              boolean not null default true,
  -- PIN: solo hash, nunca el PIN. El hash es determinista por negocio (Tarea 5),
  -- por eso la restricción de unicidad impide dos empleados con el mismo PIN.
  pin_hash            text,
  pin_locked_until    timestamptz,
  pin_failed_attempts integer not null default 0 check (pin_failed_attempts >= 0),
  unique (org_id, user_id),
  unique (org_id, pin_hash),
  unique (org_id, id)
);
create index memberships_user_id_idx on public.memberships (user_id);

-- Catálogo global de permisos finos (qué permisos existen). Lo que cada rol puede
-- hacer en cada negocio vive en role_permissions y es editable por negocio.
create table public.permissions (
  key text primary key check (key ~ '^[a-z_]+\.[a-z_]+$')
);

create table public.role_permissions (
  org_id         uuid not null references public.orgs (id) on delete cascade,
  role           public.member_role not null,
  permission_key text not null references public.permissions (key) on delete cascade,
  primary key (org_id, role, permission_key)
);

create table public.access_log (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  membership_id uuid,
  event         text not null check (length(btrim(event)) > 0),
  created_at    timestamptz not null default now(),
  -- La membresía debe ser del mismo negocio. Si se borra, la bitácora se conserva.
  foreign key (org_id, membership_id)
    references public.memberships (org_id, id)
    on delete set null (membership_id)
);
create index access_log_org_created_idx on public.access_log (org_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Permisos iniciales
-- ---------------------------------------------------------------------------

insert into public.permissions (key) values
  ('sale.cancel'),
  ('sale.refund'),
  ('discount.apply'),
  ('promotion.remove'),
  ('staff.manage'),
  ('settings.manage');

-- Punto de partida de cada negocio nuevo: el dueño recibe todo; el gerente todo
-- menos la configuración del negocio; cajero y mesero nada (piden autorización
-- con PIN de gerente). Son filas normales: el dueño las edita después.
create function public.seed_role_permissions()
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
   where p.key <> 'settings.manage';
  return new;
end;
$$;

create trigger orgs_seed_role_permissions
  after insert on public.orgs
  for each row execute function public.seed_role_permissions();

-- ---------------------------------------------------------------------------
-- Funciones auxiliares para las políticas
-- SECURITY DEFINER porque deben leer memberships sin pasar por su propio RLS
-- (evita recursión). search_path vacío: todo nombre va calificado.
-- ---------------------------------------------------------------------------

-- Negocios donde el usuario de la sesión tiene membresía activa.
create function public.auth_org_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.org_id
    from public.memberships m
   where m.user_id = (select auth.uid())
     and m.active
$$;

-- ¿El usuario de la sesión tiene el permiso fino p_key en el negocio p_org?
-- Se resuelve con datos (rol de su membresía activa + role_permissions del negocio).
create function public.has_permission(p_org uuid, p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.memberships m
      join public.role_permissions rp
        on rp.org_id = m.org_id
       and rp.role = m.role
     where m.user_id = (select auth.uid())
       and m.active
       and m.org_id = p_org
       and rp.permission_key = p_key
  )
$$;

-- ¿El usuario de la sesión es dueño activo del negocio? Solo un dueño puede crear,
-- modificar o quitar membresías de dueño (evita que un gerente se ascienda).
create function public.is_org_owner(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.memberships m
     where m.user_id = (select auth.uid())
       and m.active
       and m.org_id = p_org
       and m.role = 'owner'
  )
$$;

revoke all on function public.auth_org_ids()              from public, anon;
revoke all on function public.has_permission(uuid, text)  from public, anon;
revoke all on function public.is_org_owner(uuid)          from public, anon;
revoke all on function public.seed_role_permissions()     from public, anon, authenticated;
grant execute on function public.auth_org_ids()             to authenticated, service_role;
grant execute on function public.has_permission(uuid, text) to authenticated, service_role;
grant execute on function public.is_org_owner(uuid)         to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Privilegios (mínimos y explícitos)
-- ---------------------------------------------------------------------------

revoke all on table
  public.orgs, public.branches, public.memberships,
  public.permissions, public.role_permissions, public.access_log
from public, anon, authenticated;

grant all on table
  public.orgs, public.branches, public.memberships,
  public.permissions, public.role_permissions, public.access_log
to service_role;

-- orgs: crear y borrar negocios es cosa del servidor (registro).
grant select        on public.orgs to authenticated;
grant update (name) on public.orgs to authenticated;

grant select, insert, delete on public.branches to authenticated;
grant update (name)          on public.branches to authenticated;

-- memberships: sin columnas de PIN para el cliente, ni lectura ni escritura.
grant select (id, org_id, user_id, role, display_name, active)
  on public.memberships to authenticated;
grant insert (org_id, user_id, role, display_name, active)
  on public.memberships to authenticated;
grant update (role, display_name, active)
  on public.memberships to authenticated;
grant delete on public.memberships to authenticated;

grant select on public.permissions to authenticated;

grant select, insert, delete on public.role_permissions to authenticated;

-- access_log: solo lectura para el cliente; inserta el servidor.
grant select on public.access_log to authenticated;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

alter table public.orgs             enable row level security;
alter table public.branches         enable row level security;
alter table public.memberships      enable row level security;
alter table public.permissions      enable row level security;
alter table public.role_permissions enable row level security;
alter table public.access_log       enable row level security;

-- orgs (la columna del negocio aquí es `id`)
create policy orgs_select on public.orgs
  for select to authenticated
  using (id in (select public.auth_org_ids()));

create policy orgs_update on public.orgs
  for update to authenticated
  using (public.has_permission(id, 'settings.manage'))
  with check (public.has_permission(id, 'settings.manage'));

-- branches
create policy branches_select on public.branches
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy branches_insert on public.branches
  for insert to authenticated
  with check (public.has_permission(org_id, 'settings.manage'));

create policy branches_update on public.branches
  for update to authenticated
  using (public.has_permission(org_id, 'settings.manage'))
  with check (public.has_permission(org_id, 'settings.manage'));

create policy branches_delete on public.branches
  for delete to authenticated
  using (public.has_permission(org_id, 'settings.manage'));

-- memberships: staff.manage; las filas de dueño solo las toca un dueño.
create policy memberships_select on public.memberships
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy memberships_insert on public.memberships
  for insert to authenticated
  with check (
    public.has_permission(org_id, 'staff.manage')
    and (role <> 'owner' or public.is_org_owner(org_id))
  );

create policy memberships_update on public.memberships
  for update to authenticated
  using (
    public.has_permission(org_id, 'staff.manage')
    and (role <> 'owner' or public.is_org_owner(org_id))
  )
  with check (
    public.has_permission(org_id, 'staff.manage')
    and (role <> 'owner' or public.is_org_owner(org_id))
  );

create policy memberships_delete on public.memberships
  for delete to authenticated
  using (
    public.has_permission(org_id, 'staff.manage')
    and (role <> 'owner' or public.is_org_owner(org_id))
  );

-- permissions: catálogo global de solo lectura.
create policy permissions_select on public.permissions
  for select to authenticated
  using (true);

-- role_permissions: settings.manage (quien define qué puede cada rol). Los permisos
-- del rol dueño no se editan desde el cliente: nadie puede dejar al negocio sin
-- administrador ni quitarse a sí mismo el acceso por error.
create policy role_permissions_select on public.role_permissions
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy role_permissions_insert on public.role_permissions
  for insert to authenticated
  with check (public.has_permission(org_id, 'settings.manage') and role <> 'owner');

create policy role_permissions_delete on public.role_permissions
  for delete to authenticated
  using (public.has_permission(org_id, 'settings.manage') and role <> 'owner');

-- access_log: lo lee quien administra personal en ese negocio. Sin políticas de
-- escritura (ni privilegios): solo el servidor inserta.
create policy access_log_select on public.access_log
  for select to authenticated
  using (public.has_permission(org_id, 'staff.manage'));
