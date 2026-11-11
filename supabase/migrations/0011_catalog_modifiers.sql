-- Bloque 2, Tarea 2: modificadores (grupos de opciones, secciones y opciones), su
-- ligadura a los productos y el precio de cada sección por producto.
--
-- Reglas (especificación del Bloque 2, sección 1; las mismas que 0010):
--   * Toda tabla lleva `org_id`, RLS y privilegios mínimos explícitos.
--   * Lectura: cualquier miembro activo del negocio. Escritura: solo con el permiso
--     fino `catalog.manage` (`has_permission`).
--   * Toda referencia entre tablas es una clave foránea COMPUESTA que incluye
--     `org_id`: una fila de un negocio nunca puede apuntar a otra de otro negocio,
--     ni siquiera con la clave de servicio.
--
-- Qué pasa al borrar (`on delete`), decidido tabla por tabla:
--   * negocio -> todo lo suyo: `cascade` (borrar un negocio arrastra su catálogo
--     completo; las pruebas limpian así). Las claves foráneas `restrict` de abajo se
--     revisan al terminar la sentencia, cuando la cascada ya quitó a los dos lados.
--   * grupo   -> secciones, opciones y ligaduras con productos: `restrict`. Un grupo
--     en uso no desaparece en silencio; hay que vaciarlo o desligarlo primero.
--   * sección -> opciones y precios por sección: `restrict`, por lo mismo.
--   * producto -> sus ligaduras con grupos: `cascade`. Son configuración del propio
--     producto. (El cliente no borra productos, solo los desactiva; esto cubre al
--     servidor y evita huérfanos.)
--   * ligadura producto-grupo -> los precios por sección de ESE producto en ESE
--     grupo: `cascade`. Quitar un grupo de un producto deja sin precio sus secciones
--     en ese producto y no toca los demás productos ni los demás grupos.
--
-- Quién puede borrar (privilegio DELETE de `authenticated`):
--   * `modifier_groups`, `modifier_sections`: sí (con `restrict` solo se borra lo
--     que no está en uso; estas dos tablas no tienen `active`, así que un grupo o una
--     sección equivocados vacíos se retiran borrándolos).
--   * `product_modifier_groups`, `section_prices`: sí; son el modo de desligar un
--     grupo y de cambiar los precios de un producto.
--   * `modifiers`: NO. Una opción se desactiva con `active` (como un producto);
--     así, el día que el historial de ventas la referencie, no se puede perder.
--
-- Importes en centavos enteros (IVA incluido).

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

-- Un grupo de opciones ("Guisado", "Guisado extra", "Complementos"). `min_select` y
-- `max_select` dicen cuántas opciones se eligen por línea; un grupo siempre admite
-- al menos una elección.
create table public.modifier_groups (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs (id) on delete cascade,
  name       text not null
    check (name = btrim(name) and length(name) between 1 and 120),
  min_select integer not null default 0
    check (min_select >= 0),
  max_select integer not null default 1
    check (max_select >= 1),
  sort_order integer not null default 0,
  check (min_select <= max_select),
  unique (org_id, id)
);
create index modifier_groups_org_sort_idx on public.modifier_groups (org_id, sort_order);

-- Una sección de un grupo (negra, roja, naranja, verde): agrupa opciones que cuestan lo mismo.
create table public.modifier_sections (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs (id) on delete cascade,
  group_id   uuid not null,
  name       text not null
    check (name = btrim(name) and length(name) between 1 and 120),
  sort_order integer not null default 0,
  unique (org_id, id),
  -- Llave candidata que usan `modifiers` y `section_prices` para exigir que la
  -- sección sea de ESE grupo (y de ese negocio).
  unique (org_id, group_id, id),
  foreign key (org_id, group_id)
    references public.modifier_groups (org_id, id) on delete restrict
);
create index modifier_sections_group_sort_idx on public.modifier_sections (org_id, group_id, sort_order);

-- Una opción. Con sección, su precio sale de `section_prices` (por producto) y
-- `price_cents` no se usa; sin sección (complementos), usa su `price_cents` fijo.
create table public.modifiers (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  group_id    uuid not null,
  section_id  uuid,
  name        text not null
    check (name = btrim(name) and length(name) between 1 and 120),
  price_cents integer not null default 0
    check (price_cents >= 0),
  sort_order  integer not null default 0,
  active      boolean not null default true,
  unique (org_id, id),
  foreign key (org_id, group_id)
    references public.modifier_groups (org_id, id) on delete restrict,
  -- MATCH SIMPLE (el comportamiento por omisión, escrito para que se note): con
  -- `section_id` nulo la restricción no se evalúa, así que una opción puede no tener
  -- sección; con sección, (org_id, group_id, section_id) debe existir en
  -- `modifier_sections`, es decir, la sección es de este grupo y de este negocio.
  foreign key (org_id, group_id, section_id)
    references public.modifier_sections (org_id, group_id, id) match simple on delete restrict
);
create index modifiers_group_sort_idx    on public.modifiers (org_id, group_id, sort_order);
create index modifiers_group_section_idx on public.modifiers (org_id, group_id, section_id);

-- Qué grupos de opciones ofrece cada producto. La llave primaria incluye `org_id`
-- para que `section_prices` pueda apuntar a (org_id, product_id, group_id).
create table public.product_modifier_groups (
  org_id     uuid not null references public.orgs (id) on delete cascade,
  product_id uuid not null,
  group_id   uuid not null,
  sort_order integer not null default 0,
  primary key (org_id, product_id, group_id),
  foreign key (org_id, product_id)
    references public.products (org_id, id) on delete cascade,
  foreign key (org_id, group_id)
    references public.modifier_groups (org_id, id) on delete restrict
);
create index product_modifier_groups_group_idx on public.product_modifier_groups (org_id, group_id);

-- Precio de una sección PARA UN PRODUCTO (la sección verde cuesta $40 en quesadilla
-- y $50 en pambazo). Dos garantías de integridad, ambas compuestas:
--   1. (org_id, product_id, group_id) -> product_modifier_groups: el grupo de la
--      sección está ligado a ese producto. Si se desliga, el precio se va con él.
--   2. (org_id, group_id, section_id) -> modifier_sections: la sección pertenece a
--      ese grupo. Con (1) y (2) un precio solo puede existir para una sección de un
--      grupo que el producto realmente ofrece, todo dentro del mismo negocio.
create table public.section_prices (
  org_id      uuid not null references public.orgs (id) on delete cascade,
  product_id  uuid not null,
  group_id    uuid not null,
  section_id  uuid not null,
  price_cents integer not null
    check (price_cents >= 0),
  primary key (product_id, section_id),
  foreign key (org_id, product_id, group_id)
    references public.product_modifier_groups (org_id, product_id, group_id) on delete cascade,
  foreign key (org_id, group_id, section_id)
    references public.modifier_sections (org_id, group_id, id) on delete restrict
);
-- La llave primaria sirve las búsquedas por producto; esta sirve la revisión de
-- "restrict" al borrar una sección y las búsquedas por sección.
create index section_prices_section_idx on public.section_prices (org_id, group_id, section_id);

-- ---------------------------------------------------------------------------
-- Privilegios (mínimos y explícitos)
-- ---------------------------------------------------------------------------

revoke all on table
  public.modifier_groups, public.modifier_sections, public.modifiers,
  public.product_modifier_groups, public.section_prices
  from public, anon, authenticated;
grant all on table
  public.modifier_groups, public.modifier_sections, public.modifiers,
  public.product_modifier_groups, public.section_prices
  to service_role;

grant select on
  public.modifier_groups, public.modifier_sections, public.modifiers,
  public.product_modifier_groups, public.section_prices
  to authenticated;

-- `id` lo genera la base. `org_id` y las llaves (grupo, producto, sección de un
-- precio) se fijan al insertar y no se cambian: mover una fila de lugar sería
-- cambiar su identidad (se borra y se vuelve a crear, o se edita lo demás).
grant insert (org_id, name, min_select, max_select, sort_order) on public.modifier_groups   to authenticated;
grant update (name, min_select, max_select, sort_order)         on public.modifier_groups   to authenticated;
grant delete                                                    on public.modifier_groups   to authenticated;

grant insert (org_id, group_id, name, sort_order)               on public.modifier_sections to authenticated;
grant update (name, sort_order)                                 on public.modifier_sections to authenticated;
grant delete                                                    on public.modifier_sections to authenticated;

-- `section_id` sí se puede cambiar (mover una opción de sección dentro de su grupo,
-- o quitarle la sección): la clave foránea compuesta vuelve a exigir que la nueva
-- sección sea del mismo grupo. Sin DELETE: las opciones se desactivan con `active`.
grant insert (org_id, group_id, section_id, name, price_cents, sort_order, active)
  on public.modifiers to authenticated;
grant update (section_id, name, price_cents, sort_order, active)
  on public.modifiers to authenticated;

grant insert (org_id, product_id, group_id, sort_order)         on public.product_modifier_groups to authenticated;
grant update (sort_order)                                       on public.product_modifier_groups to authenticated;
grant delete                                                    on public.product_modifier_groups to authenticated;

grant insert (org_id, product_id, group_id, section_id, price_cents) on public.section_prices to authenticated;
grant update (price_cents)                                           on public.section_prices to authenticated;
grant delete                                                         on public.section_prices to authenticated;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

alter table public.modifier_groups         enable row level security;
alter table public.modifier_sections       enable row level security;
alter table public.modifiers               enable row level security;
alter table public.product_modifier_groups enable row level security;
alter table public.section_prices          enable row level security;

-- modifier_groups
create policy modifier_groups_select on public.modifier_groups
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy modifier_groups_insert on public.modifier_groups
  for insert to authenticated
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy modifier_groups_update on public.modifier_groups
  for update to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')))
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy modifier_groups_delete on public.modifier_groups
  for delete to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')));

-- modifier_sections
create policy modifier_sections_select on public.modifier_sections
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy modifier_sections_insert on public.modifier_sections
  for insert to authenticated
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy modifier_sections_update on public.modifier_sections
  for update to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')))
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy modifier_sections_delete on public.modifier_sections
  for delete to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')));

-- modifiers (sin política de delete: sin privilegio tampoco)
create policy modifiers_select on public.modifiers
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy modifiers_insert on public.modifiers
  for insert to authenticated
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy modifiers_update on public.modifiers
  for update to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')))
  with check ((select public.has_permission(org_id, 'catalog.manage')));

-- product_modifier_groups
create policy product_modifier_groups_select on public.product_modifier_groups
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy product_modifier_groups_insert on public.product_modifier_groups
  for insert to authenticated
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy product_modifier_groups_update on public.product_modifier_groups
  for update to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')))
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy product_modifier_groups_delete on public.product_modifier_groups
  for delete to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')));

-- section_prices
create policy section_prices_select on public.section_prices
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy section_prices_insert on public.section_prices
  for insert to authenticated
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy section_prices_update on public.section_prices
  for update to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')))
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy section_prices_delete on public.section_prices
  for delete to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')));
