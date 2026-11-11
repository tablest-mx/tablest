-- Bloque 2, Tarea 1: esquema base del catálogo (impuestos, categorías y productos)
-- y el permiso fino `catalog.manage`.
--
-- Reglas (especificación del Bloque 2, sección 1; mismas que 0001):
--   * Toda tabla lleva `org_id`, RLS y privilegios mínimos explícitos (0002 dejó
--     cerrados los privilegios por defecto: aquí se concede cada cosa a mano).
--   * Lectura: cualquier miembro activo del negocio. Escritura: solo con el permiso
--     fino `catalog.manage` (`has_permission`).
--   * Las referencias entre tablas del catálogo son claves foráneas COMPUESTAS
--     (org_id, id): una fila de un negocio nunca puede apuntar a otra de otro negocio,
--     ni siquiera con la clave de servicio.
--   * Un producto no se borra, se desactiva: `products` no tiene privilegio ni
--     política de DELETE. Una categoría o un impuesto en uso tampoco se borran
--     (`on delete restrict`); borrar el negocio sí arrastra todo (cascada desde orgs).
--   * Importes en centavos enteros (IVA incluido); tasas en puntos base (1600 = 16 %).

-- ---------------------------------------------------------------------------
-- Permiso
-- ---------------------------------------------------------------------------

insert into public.permissions (key) values ('catalog.manage');

-- `seed_role_permissions()` (0001) siembra al dueño con TODOS los permisos y al
-- gerente con todos menos `settings.manage`, leyendo la tabla `permissions`: los
-- negocios nuevos reciben `catalog.manage` (dueño y gerente) sin tocar esa función.
-- Los negocios que ya existían se rellenan al final de este archivo.

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

create table public.taxes (
  id       uuid primary key default gen_random_uuid(),
  org_id   uuid not null references public.orgs (id) on delete cascade,
  name     text not null
    check (name = btrim(name) and length(name) between 1 and 120),
  -- Puntos base: 1600 = 16 %. Tope de 100 %.
  rate_bps integer not null default 0
    check (rate_bps between 0 and 10000),
  -- 0 % y exento son cosas distintas para la factura.
  kind     text not null default 'rate'
    check (kind in ('rate', 'exempt')),
  check (kind = 'rate' or rate_bps = 0),
  unique (org_id, id)
);
create index taxes_org_id_idx on public.taxes (org_id);

create table public.categories (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs (id) on delete cascade,
  name       text not null
    check (name = btrim(name) and length(name) between 1 and 120),
  sort_order integer not null default 0,
  active     boolean not null default true,
  -- Imagen opcional, siempre dentro de la carpeta del propio negocio en Storage.
  image_path text
    check (image_path is null
           or image_path ~ ('^' || org_id::text || '/[0-9a-f-]{36}\.webp$')),
  unique (org_id, id)
);
create index categories_org_sort_idx on public.categories (org_id, sort_order);

create table public.products (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.orgs (id) on delete cascade,
  category_id      uuid not null,
  tax_id           uuid not null,
  name             text not null
    check (name = btrim(name) and length(name) between 1 and 120),
  description      text
    check (description is null or length(description) <= 2000),
  -- Claves SAT: opcionales aquí; serán obligatorias en el bloque de CFDI.
  sat_product_key  text
    check (sat_product_key is null or length(sat_product_key) between 1 and 20),
  sat_unit_key     text
    check (sat_unit_key is null or length(sat_unit_key) between 1 and 20),
  -- Centavos, IVA incluido. Los de comida llevan 0 y el precio lo pone el guisado.
  base_price_cents integer not null default 0
    check (base_price_cents >= 0),
  image_path       text
    check (image_path is null
           or image_path ~ ('^' || org_id::text || '/[0-9a-f-]{36}\.webp$')),
  active           boolean not null default true,
  sort_order       integer not null default 0,
  unique (org_id, id),
  foreign key (org_id, category_id)
    references public.categories (org_id, id) on delete restrict,
  foreign key (org_id, tax_id)
    references public.taxes (org_id, id) on delete restrict
);
create index products_org_category_idx on public.products (org_id, category_id, sort_order);
create index products_org_tax_idx      on public.products (org_id, tax_id);

-- ---------------------------------------------------------------------------
-- Privilegios (mínimos y explícitos)
-- ---------------------------------------------------------------------------

revoke all on table public.taxes, public.categories, public.products
  from public, anon, authenticated;
grant all on table public.taxes, public.categories, public.products to service_role;

-- `id` lo genera la base; `org_id` se puede indicar al insertar pero nunca cambiar.
grant select on public.taxes, public.categories, public.products to authenticated;

grant insert (org_id, name, rate_bps, kind)                         on public.taxes      to authenticated;
grant update (name, rate_bps, kind)                                 on public.taxes      to authenticated;
grant delete                                                        on public.taxes      to authenticated;

grant insert (org_id, name, sort_order, active, image_path)         on public.categories to authenticated;
grant update (name, sort_order, active, image_path)                 on public.categories to authenticated;
grant delete                                                        on public.categories to authenticated;

grant insert (org_id, category_id, tax_id, name, description, sat_product_key,
              sat_unit_key, base_price_cents, image_path, active, sort_order)
  on public.products to authenticated;
grant update (category_id, tax_id, name, description, sat_product_key,
              sat_unit_key, base_price_cents, image_path, active, sort_order)
  on public.products to authenticated;
-- Sin DELETE en products: un producto se desactiva, no se borra.

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

alter table public.taxes      enable row level security;
alter table public.categories enable row level security;
alter table public.products   enable row level security;

-- taxes
create policy taxes_select on public.taxes
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy taxes_insert on public.taxes
  for insert to authenticated
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy taxes_update on public.taxes
  for update to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')))
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy taxes_delete on public.taxes
  for delete to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')));

-- categories
create policy categories_select on public.categories
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy categories_insert on public.categories
  for insert to authenticated
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy categories_update on public.categories
  for update to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')))
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy categories_delete on public.categories
  for delete to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')));

-- products (sin política de delete)
create policy products_select on public.products
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy products_insert on public.products
  for insert to authenticated
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy products_update on public.products
  for update to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')))
  with check ((select public.has_permission(org_id, 'catalog.manage')));

-- ---------------------------------------------------------------------------
-- Siembra: impuestos por defecto y permiso para dueño y gerente
-- ---------------------------------------------------------------------------

-- Funciones de siembra. Ningún rol de cliente las ejecuta (revoke al final); el
-- disparador y el relleno las invocan con los privilegios del dueño de la función.

-- Impuestos por defecto, solo si el negocio no tiene ninguno (idempotente).
create function public.seed_default_taxes(p_org uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.taxes t where t.org_id = p_org) then
    insert into public.taxes (org_id, name, rate_bps, kind) values
      (p_org, 'IVA 16 %', 1600, 'rate'),
      (p_org, 'IVA 0 %',     0, 'rate'),
      (p_org, 'Exento',      0, 'exempt');
  end if;
end;
$$;

-- Negocio nuevo: impuestos por defecto. El permiso lo siembra seed_role_permissions()
-- (0001); aquí NO se insertan permisos porque ese disparador corre en el mismo
-- evento y chocaría con la llave primaria.
create function public.seed_catalog_defaults()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.seed_default_taxes(new.id);
  return new;
end;
$$;

create trigger orgs_seed_catalog_defaults
  after insert on public.orgs
  for each row execute function public.seed_catalog_defaults();

-- Relleno de un negocio que ya existía: permiso `catalog.manage` para dueño y
-- gerente (si ya lo tienen, no hace nada) e impuestos por defecto si no tiene.
create function public.seed_catalog_for_org(p_org uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.role_permissions (org_id, role, permission_key)
  select p_org, r.role, 'catalog.manage'
    from (values ('owner'::public.member_role), ('manager'::public.member_role)) as r (role)
  on conflict do nothing;

  perform public.seed_default_taxes(p_org);
end;
$$;

revoke all on function public.seed_default_taxes(uuid)   from public, anon, authenticated;
revoke all on function public.seed_catalog_defaults()    from public, anon, authenticated;
revoke all on function public.seed_catalog_for_org(uuid) from public, anon, authenticated;

-- Relleno de los negocios que ya existen.
select public.seed_catalog_for_org(o.id) from public.orgs o;
