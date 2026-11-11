-- Bloque 2, Tarea 3: promociones (reglas "x por y" y "n por un precio", con días,
-- horario y vigencia) y los productos/secciones a los que aplican. Además, el
-- `active` de los grupos de opciones que quedó pendiente de la Tarea 2.
--
-- Reglas (especificación del Bloque 2, sección 1; las mismas que 0010 y 0011):
--   * Toda tabla lleva `org_id`, RLS y privilegios mínimos explícitos.
--   * Lectura: cualquier miembro activo del negocio. Escritura: solo con el permiso
--     fino `catalog.manage` (`has_permission`).
--   * Toda referencia entre tablas es una clave foránea COMPUESTA que incluye
--     `org_id`: un objetivo nunca apunta a una promoción, producto o sección de otro
--     negocio, ni siquiera con la clave de servicio.
--
-- Qué pasa al borrar (`on delete`):
--   * negocio   -> todo lo suyo: `cascade` (las `restrict` de abajo se revisan al
--     terminar la sentencia, cuando la cascada ya quitó a los dos lados).
--   * promoción -> sus objetivos: `cascade`. Los objetivos son parte de la promoción.
--   * producto  -> los objetivos que lo apuntan: `cascade`. El cliente nunca borra
--     productos (los desactiva); esto cubre al servidor y evita huérfanos.
--   * sección   -> `restrict`: una sección que alguna promoción apunta no desaparece
--     en silencio; primero se quita el objetivo.
--
-- Importes en centavos enteros (IVA incluido). Esta migración solo guarda las
-- reglas; calcular el descuento es trabajo de la caja.

-- ---------------------------------------------------------------------------
-- Pendiente de la Tarea 2: activar/desactivar un grupo de opciones
-- ---------------------------------------------------------------------------

-- Los grupos y las secciones solo se podían retirar borrándolos, y con `restrict` un
-- grupo en uso no se borra. Ahora un grupo se desactiva como un producto o una opción.
alter table public.modifier_groups
  add column active boolean not null default true;

grant insert (active) on public.modifier_groups to authenticated;
grant update (active) on public.modifier_groups to authenticated;

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

-- Una promoción.
--   x_for_y     "3x2": lleva `buy_qty`, paga `pay_qty` (buy_qty > pay_qty >= 1);
--               no usa `qty` ni `price_cents`.
--   n_for_price "3 por $100": `qty` piezas (>= 2) por `price_cents` en total;
--               no usa `buy_qty` ni `pay_qty`.
-- `days_of_week`: 1 = lunes ... 7 = domingo (ISO), sin repetir; por omisión, todos.
-- `time_from`/`time_to`: horario del día (los dos o ninguno, desde < hasta).
-- `valid_from`/`valid_to`: vigencia en fechas, ambas inclusivas y opcionales.
-- `priority` y `combinable` los usa el motor de promociones (Tarea 4 en adelante).
create table public.promotions (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  name         text not null
    check (name = btrim(name) and length(name) between 1 and 120),
  kind         text not null
    check (kind in ('x_for_y', 'n_for_price')),
  buy_qty      integer,
  pay_qty      integer,
  qty          integer,
  price_cents  integer,
  days_of_week smallint[] not null default array[1, 2, 3, 4, 5, 6, 7]::smallint[],
  time_from    time,
  time_to      time,
  valid_from   date,
  valid_to     date,
  priority     integer not null default 0,
  combinable   boolean not null default false,
  active       boolean not null default true,
  unique (org_id, id),

  -- Los campos de cada tipo: los que le tocan, completos y válidos; los del otro, nulos.
  constraint promotions_kind_fields check (
    (kind = 'x_for_y'
      and buy_qty is not null and pay_qty is not null
      and pay_qty >= 1 and buy_qty > pay_qty
      and qty is null and price_cents is null)
    or
    (kind = 'n_for_price'
      and qty is not null and price_cents is not null
      and qty >= 2 and price_cents >= 0
      and buy_qty is null and pay_qty is null)
  ),

  -- Días: una dimensión, al menos uno, solo 1..7 y sin repetidos. Sin subconsultas ni
  -- funciones propias (un CHECK corre con los privilegios de quien escribe): `<@`
  -- descarta valores fuera de rango y nulos; `array_positions` cuenta cada día.
  constraint promotions_days_valid check (
    array_ndims(days_of_week) = 1
    and cardinality(days_of_week) >= 1
    and days_of_week <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]
    and cardinality(array_positions(days_of_week, 1::smallint)) <= 1
    and cardinality(array_positions(days_of_week, 2::smallint)) <= 1
    and cardinality(array_positions(days_of_week, 3::smallint)) <= 1
    and cardinality(array_positions(days_of_week, 4::smallint)) <= 1
    and cardinality(array_positions(days_of_week, 5::smallint)) <= 1
    and cardinality(array_positions(days_of_week, 6::smallint)) <= 1
    and cardinality(array_positions(days_of_week, 7::smallint)) <= 1
  ),

  -- Horario: los dos o ninguno, y desde < hasta (no cruza la medianoche).
  constraint promotions_time_window check (
    (time_from is null and time_to is null)
    or (time_from is not null and time_to is not null and time_from < time_to)
  ),

  -- Vigencia: cualquiera de los dos extremos puede faltar.
  constraint promotions_validity check (
    valid_from is null or valid_to is null or valid_from <= valid_to
  )
);
create index promotions_org_idx on public.promotions (org_id, active, priority);

-- A qué aplica una promoción: un producto, y opcionalmente una sección de opciones
-- ("3 por $100 en quesadillas de sección verde"). Con sección nula aplica al
-- producto entero. La llave es un `id` propio porque la sección puede faltar, y una
-- llave primaria no admite nulos; la unicidad la da el índice de abajo.
create table public.promotion_targets (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  promotion_id uuid not null,
  product_id   uuid not null,
  section_id   uuid,
  -- Un mismo producto+sección no se apunta dos veces en una promoción. `nulls not
  -- distinct` hace que "sin sección" cuente como un valor: dos objetivos
  -- (promoción, producto, nulo) chocan, igual que dos con la misma sección.
  unique nulls not distinct (promotion_id, product_id, section_id),
  foreign key (org_id, promotion_id)
    references public.promotions (org_id, id) on delete cascade,
  foreign key (org_id, product_id)
    references public.products (org_id, id) on delete cascade,
  -- MATCH SIMPLE (el comportamiento por omisión, escrito para que se note): con
  -- `section_id` nulo la restricción no se evalúa; con sección, (org_id, section_id)
  -- debe existir en `modifier_sections`, es decir, la sección es de este negocio.
  foreign key (org_id, section_id)
    references public.modifier_sections (org_id, id) match simple on delete restrict
);
-- Los índices que sirven las claves foráneas: por producto (cuál promoción le toca a
-- una línea) y por sección (la revisión de `restrict` al borrar una sección). La
-- unicidad ya sirve las búsquedas por promoción.
create index promotion_targets_product_idx on public.promotion_targets (org_id, product_id);
create index promotion_targets_section_idx on public.promotion_targets (org_id, section_id)
  where section_id is not null;

-- ---------------------------------------------------------------------------
-- Privilegios (mínimos y explícitos)
-- ---------------------------------------------------------------------------

revoke all on table public.promotions, public.promotion_targets from public, anon, authenticated;
grant all on table public.promotions, public.promotion_targets to service_role;

grant select on public.promotions, public.promotion_targets to authenticated;

-- `id` lo genera la base; `org_id` se fija al insertar y no cambia. En `promotions`
-- todo lo demás se edita (el CHECK de `kind` vuelve a validar el conjunto). Un objetivo
-- no se edita: se agrega o se quita (sin UPDATE), así una referencia nunca se mueve.
grant insert (org_id, name, kind, buy_qty, pay_qty, qty, price_cents, days_of_week,
              time_from, time_to, valid_from, valid_to, priority, combinable, active)
  on public.promotions to authenticated;
grant update (name, kind, buy_qty, pay_qty, qty, price_cents, days_of_week,
              time_from, time_to, valid_from, valid_to, priority, combinable, active)
  on public.promotions to authenticated;
grant delete on public.promotions to authenticated;

grant insert (org_id, promotion_id, product_id, section_id) on public.promotion_targets to authenticated;
grant delete                                                on public.promotion_targets to authenticated;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

alter table public.promotions        enable row level security;
alter table public.promotion_targets enable row level security;

-- promotions
create policy promotions_select on public.promotions
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy promotions_insert on public.promotions
  for insert to authenticated
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy promotions_update on public.promotions
  for update to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')))
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy promotions_delete on public.promotions
  for delete to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')));

-- promotion_targets (sin política de update: sin privilegio tampoco)
create policy promotion_targets_select on public.promotion_targets
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy promotion_targets_insert on public.promotion_targets
  for insert to authenticated
  with check ((select public.has_permission(org_id, 'catalog.manage')));

create policy promotion_targets_delete on public.promotion_targets
  for delete to authenticated
  using ((select public.has_permission(org_id, 'catalog.manage')));
