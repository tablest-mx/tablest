-- Inventario por recetas, Etapa 1 (costeo): permisos, insumos, costos por sucursal, historial
-- de precios, recetas, metas y la cotización rápida de precio. No descuenta existencias ni toca
-- ventas (eso es la Etapa 2).
--
-- Reglas (spec 2026-11-29-inventario-design.md, §4.7 prevalece):
--   * Permisos `inventory.view` (leer costos, recetas, márgenes) e `inventory.manage` (escribir).
--     SOLO con correo, como `reports.view` (0049): no se pueden dar a cajero, mesero ni cocina
--     (disparador en `role_permissions`, forbidden 42501) y una cuenta interna de empleado
--     (`@staff.invalid`, la que entra con PIN) no lee ni escribe nada aunque tenga el permiso.
--     Dueño y gerente los reciben: los negocios nuevos por `seed_role_permissions` (0042: todo
--     permiso del catálogo); los existentes por el relleno de abajo.
--   * Unidades base `g | ml | pza`. Cantidades en MILÉSIMAS de la unidad base (`*_milli`,
--     bigint: 1 g = 1000). Costo unitario en CENTÉSIMAS DE CENTAVO por unidad base (`*_cc`,
--     bigint: 1 g de nopales a $32/kg = 320). Factores y metas en puntos base (`*_bps`).
--     `purchase_factor`: unidades base que trae una presentación de compra (kg = 1000 g).
--   * Toda tabla lleva `org_id` y FK COMPUESTAS `(org_id, x)`: nada apunta a otro negocio.
--     Las de costos llevan además `branch_id` (el precio es por sucursal).
--   * Lectura (RLS): `inventory_access(org_id, 'inventory.view')` = has_permission + cuenta con
--     correo. NO `auth_org_ids()`: un cajero no ve costos.
--   * Escritura de datos maestros (insumos, recetas, consumo por opción, porciones, reemplazos,
--     metas) por RLS directo con `inventory_access(org_id, 'inventory.manage')`. Un insumo no
--     se borra (solo `active`); recetas, consumo, porción, reemplazo y meta por producto sí
--     (se reemplazan con borrar + insertar). Costos e historial: solo `inventory_quote_price`.
--   * `inventory_price_log` es solo-inserción (ni `service_role` lo edita ni lo borra; solo la
--     cascada de `orgs`).
--
-- inventory_quote_price(p_org, p_branch, p_item, p_cost_cc, p_source, p_note, p_request_id)
--   Registra el costo por unidad base de hoy de un insumo en una sucursal (cotización de
--   mercado o compra) sin crear compra: una fila en el historial y el último costo.
--   Devuelve {"cost_cc": n, "prev_cost_cc": n|null, "changed_bps": n|null}; `changed_bps` =
--   (nuevo − anterior) × 10000 / anterior con mitades hacia arriba (hacia +∞), nulo sin previo.
--   Idempotente por (negocio, `p_request_id`): repetir con los mismos datos devuelve lo mismo
--   sin escribir; con otros datos, conflict.
--   Errores: forbidden (42501): sin membresía activa, cuenta interna, sin inventory.manage o
--   sucursal que no es del negocio. invalid (P0001): costo nulo, ≤ 0 o > 10^12; fuente fuera de
--   purchase|quote; nota de más de 200 caracteres o con caracteres de control; request_id nulo.
--   not_found (P0001): el insumo no es del negocio. conflict (P0001): request_id ya usado con
--   otros datos.

-- ---------------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------------

insert into public.permissions (key) values ('inventory.view'), ('inventory.manage');

-- Relleno de los negocios que ya existen (dueño y gerente): una sola vez, aquí.
-- `tests/db/inventory_costing.test.ts` ejecuta este bloque tal cual.
-- relleno:inicio
insert into public.role_permissions (org_id, role, permission_key)
select o.id, g.role, k.key
  from public.orgs o
 cross join (values ('owner'::public.member_role), ('manager'::public.member_role)) as g (role)
 cross join (values ('inventory.view'), ('inventory.manage')) as k (key)
on conflict do nothing;
-- relleno:fin

-- Mismo disparador que en 0049, con los tres permisos solo-correo.
create or replace function public._role_permissions_email_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.permission_key in ('reports.view', 'inventory.view', 'inventory.manage')
     and new.role in ('cashier', 'waiter', 'cook') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public._role_permissions_email_only() from public, anon, authenticated;

delete from public.role_permissions
 where permission_key in ('reports.view', 'inventory.view', 'inventory.manage')
   and role in ('cashier', 'waiter', 'cook');

-- ---------------------------------------------------------------------------
-- ¿La sesión puede leer (inventory.view) o escribir (inventory.manage) el inventario?
-- has_permission y cuenta con correo (no `@staff.invalid`). La usan las políticas con el rol de
-- la sesión (por eso authenticated la ejecuta); solo dice algo de la propia sesión. Cualquier
-- otra llave: false.
-- ---------------------------------------------------------------------------

create function public.inventory_access(p_org uuid, p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_key in ('inventory.view', 'inventory.manage')
     and public.has_permission(p_org, p_key)
     and exists (
       select 1
         from public.memberships m
         join auth.users u on u.id = m.user_id
        where m.user_id = (select auth.uid())
          and m.org_id = p_org
          and m.active
          and not public.is_staff_email(u.email)
     )
$$;

revoke all on function public.inventory_access(uuid, text) from public, anon;
grant execute on function public.inventory_access(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

-- Insumo del negocio (sin DELETE: se desactiva). `kind = prepared` y `yield_bps` (rendimiento:
-- 8000 = de 1 kg crudo sale 0.8 kg útil) quedan listos para producción por tandas.
create table public.inventory_items (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.orgs (id) on delete cascade,
  name            text not null
    check (name = btrim(name) and length(name) between 1 and 120),
  base_unit       text not null check (base_unit in ('g', 'ml', 'pza')),
  purchase_label  text not null
    check (purchase_label = btrim(purchase_label) and length(purchase_label) between 1 and 60),
  purchase_factor integer not null check (purchase_factor between 1 and 1000000),
  kind            text not null default 'raw' check (kind in ('raw', 'prepared')),
  yield_bps       integer check (yield_bps between 1 and 100000),
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  unique (org_id, id)
);
create index inventory_items_org_name_idx on public.inventory_items (org_id, name);

-- Último costo por unidad base de cada insumo en cada sucursal. Solo lo escribe
-- `inventory_quote_price` (y en la Etapa 2, las compras).
create table public.inventory_costs (
  org_id       uuid not null references public.orgs (id) on delete cascade,
  branch_id    uuid not null,
  item_id      uuid not null,
  last_cost_cc bigint not null check (last_cost_cc between 1 and 1000000000000),
  updated_at   timestamptz not null default clock_timestamp(),
  primary key (branch_id, item_id),
  foreign key (org_id, branch_id) references public.branches (org_id, id),
  foreign key (org_id, item_id)   references public.inventory_items (org_id, id)
);
create index inventory_costs_org_item_idx on public.inventory_costs (org_id, item_id);

-- Historial de precios (solo-inserción): cada cotización o compra con el costo anterior.
create table public.inventory_price_log (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  branch_id    uuid not null,
  item_id      uuid not null,
  cost_cc      bigint not null check (cost_cc between 1 and 1000000000000),
  prev_cost_cc bigint check (prev_cost_cc between 1 and 1000000000000),
  source       text not null check (source in ('purchase', 'quote')),
  note         text
    check (note is null or (note = btrim(note) and length(note) between 1 and 200 and note !~ '[[:cntrl:]]')),
  request_id   uuid not null,
  created_by   uuid not null,
  created_at   timestamptz not null default clock_timestamp(),
  unique (org_id, id),
  unique (org_id, request_id),
  foreign key (org_id, branch_id)  references public.branches (org_id, id),
  foreign key (org_id, item_id)    references public.inventory_items (org_id, id),
  foreign key (org_id, created_by) references public.memberships (org_id, id)
);
create index inventory_price_log_item_idx on public.inventory_price_log (org_id, item_id, created_at desc);

-- Receta base de un producto. `applies_to`: todos, solo mesa o solo para llevar (desechables).
create table public.recipe_lines (
  org_id     uuid not null references public.orgs (id) on delete cascade,
  product_id uuid not null,
  item_id    uuid not null,
  qty_milli  bigint not null check (qty_milli between 1 and 1000000000),
  applies_to text not null default 'all' check (applies_to in ('all', 'dine_in', 'takeout')),
  primary key (product_id, item_id, applies_to),
  foreign key (org_id, product_id) references public.products (org_id, id),
  foreign key (org_id, item_id)    references public.inventory_items (org_id, id)
);
create index recipe_lines_org_item_idx on public.recipe_lines (org_id, item_id);

-- Consumo de una opción elegida (guisado, guisado extra y complemento son opciones distintas).
create table public.modifier_consumption (
  org_id      uuid not null references public.orgs (id) on delete cascade,
  modifier_id uuid not null,
  item_id     uuid not null,
  qty_milli   bigint not null check (qty_milli between 1 and 1000000000),
  primary key (modifier_id, item_id),
  foreign key (org_id, modifier_id) references public.modifiers (org_id, id),
  foreign key (org_id, item_id)     references public.inventory_items (org_id, id)
);
create index modifier_consumption_org_item_idx on public.modifier_consumption (org_id, item_id);

-- Factor de porción por (producto, grupo): escala el consumo de las opciones de ese grupo en
-- ese producto (p. ej. pambazo × Guisado = 15000). Sin fila = 10000.
create table public.product_portion (
  org_id     uuid not null references public.orgs (id) on delete cascade,
  product_id uuid not null,
  group_id   uuid not null,
  factor_bps integer not null check (factor_bps between 1000 and 100000),
  primary key (product_id, group_id),
  foreign key (org_id, product_id) references public.products (org_id, id),
  foreign key (org_id, group_id)   references public.modifier_groups (org_id, id)
);
create index product_portion_org_group_idx on public.product_portion (org_id, group_id);

-- Excepción: para ese producto, el consumo de esa opción se REEMPLAZA por estas filas (sin factor).
create table public.modifier_product_override (
  org_id      uuid not null references public.orgs (id) on delete cascade,
  product_id  uuid not null,
  modifier_id uuid not null,
  item_id     uuid not null,
  qty_milli   bigint not null check (qty_milli between 1 and 1000000000),
  primary key (product_id, modifier_id, item_id),
  foreign key (org_id, product_id)  references public.products (org_id, id),
  foreign key (org_id, modifier_id) references public.modifiers (org_id, id),
  foreign key (org_id, item_id)     references public.inventory_items (org_id, id)
);
create index modifier_product_override_org_mod_idx on public.modifier_product_override (org_id, modifier_id);
create index modifier_product_override_org_item_idx on public.modifier_product_override (org_id, item_id);

-- Ajustes del negocio: meta general (costo máximo % del precio sin IVA; nula = sin semáforo) y
-- umbral de alerta de alza (por omisión 10 %).
create table public.inventory_settings (
  org_id          uuid primary key references public.orgs (id) on delete cascade,
  target_cost_bps integer check (target_cost_bps between 1 and 10000),
  rise_alert_bps  integer not null default 1000 check (rise_alert_bps between 1 and 10000)
);

-- Meta por producto (excepción a la general). No va en `products`, que leen los cajeros.
create table public.inventory_product_targets (
  org_id          uuid not null references public.orgs (id) on delete cascade,
  product_id      uuid not null,
  target_cost_bps integer not null check (target_cost_bps between 1 and 10000),
  primary key (product_id),
  foreign key (org_id, product_id) references public.products (org_id, id)
);
create index inventory_product_targets_org_idx on public.inventory_product_targets (org_id);

-- ---------------------------------------------------------------------------
-- inventory_price_log: solo inserción
-- ---------------------------------------------------------------------------

create function public.inventory_price_log_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;  -- cascada del negocio
    end if;
  end if;
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

revoke all on function public.inventory_price_log_guard() from public, anon, authenticated;

create trigger inventory_price_log_guard
  before update or delete on public.inventory_price_log
  for each row execute function public.inventory_price_log_guard();

-- ---------------------------------------------------------------------------
-- Privilegios
-- ---------------------------------------------------------------------------

revoke all on table public.inventory_items, public.inventory_costs, public.inventory_price_log,
  public.recipe_lines, public.modifier_consumption, public.product_portion,
  public.modifier_product_override, public.inventory_settings, public.inventory_product_targets
  from public, anon, authenticated;
grant all on table public.inventory_items, public.inventory_costs, public.inventory_price_log,
  public.recipe_lines, public.modifier_consumption, public.product_portion,
  public.modifier_product_override, public.inventory_settings, public.inventory_product_targets
  to service_role;
grant select on public.inventory_items, public.inventory_costs, public.inventory_price_log,
  public.recipe_lines, public.modifier_consumption, public.product_portion,
  public.modifier_product_override, public.inventory_settings, public.inventory_product_targets
  to authenticated;

-- `id` del insumo se acepta del cliente (modo sin conexión, §4.6); `org_id` nunca cambia.
grant insert (id, org_id, name, base_unit, purchase_label, purchase_factor, kind, yield_bps, active)
  on public.inventory_items to authenticated;
grant update (name, base_unit, purchase_label, purchase_factor, kind, yield_bps, active)
  on public.inventory_items to authenticated;
-- Sin DELETE en inventory_items: un insumo se desactiva.

grant insert (org_id, product_id, item_id, qty_milli, applies_to) on public.recipe_lines to authenticated;
grant update (qty_milli)                                         on public.recipe_lines to authenticated;
grant delete                                                     on public.recipe_lines to authenticated;

grant insert (org_id, modifier_id, item_id, qty_milli) on public.modifier_consumption to authenticated;
grant update (qty_milli)                               on public.modifier_consumption to authenticated;
grant delete                                           on public.modifier_consumption to authenticated;

grant insert (org_id, product_id, group_id, factor_bps) on public.product_portion to authenticated;
grant update (factor_bps)                               on public.product_portion to authenticated;
grant delete                                            on public.product_portion to authenticated;

grant insert (org_id, product_id, modifier_id, item_id, qty_milli) on public.modifier_product_override to authenticated;
grant update (qty_milli)                                           on public.modifier_product_override to authenticated;
grant delete                                                       on public.modifier_product_override to authenticated;

grant insert (org_id, target_cost_bps, rise_alert_bps) on public.inventory_settings to authenticated;
grant update (target_cost_bps, rise_alert_bps)         on public.inventory_settings to authenticated;

grant insert (org_id, product_id, target_cost_bps) on public.inventory_product_targets to authenticated;
grant update (target_cost_bps)                     on public.inventory_product_targets to authenticated;
grant delete                                       on public.inventory_product_targets to authenticated;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

alter table public.inventory_items           enable row level security;
alter table public.inventory_costs           enable row level security;
alter table public.inventory_price_log       enable row level security;
alter table public.recipe_lines              enable row level security;
alter table public.modifier_consumption      enable row level security;
alter table public.product_portion           enable row level security;
alter table public.modifier_product_override enable row level security;
alter table public.inventory_settings        enable row level security;
alter table public.inventory_product_targets enable row level security;

-- Lectura: todas con inventory.view y cuenta con correo.
create policy inventory_items_select on public.inventory_items
  for select to authenticated using ((select public.inventory_access(org_id, 'inventory.view')));
create policy inventory_costs_select on public.inventory_costs
  for select to authenticated using ((select public.inventory_access(org_id, 'inventory.view')));
create policy inventory_price_log_select on public.inventory_price_log
  for select to authenticated using ((select public.inventory_access(org_id, 'inventory.view')));
create policy recipe_lines_select on public.recipe_lines
  for select to authenticated using ((select public.inventory_access(org_id, 'inventory.view')));
create policy modifier_consumption_select on public.modifier_consumption
  for select to authenticated using ((select public.inventory_access(org_id, 'inventory.view')));
create policy product_portion_select on public.product_portion
  for select to authenticated using ((select public.inventory_access(org_id, 'inventory.view')));
create policy modifier_product_override_select on public.modifier_product_override
  for select to authenticated using ((select public.inventory_access(org_id, 'inventory.view')));
create policy inventory_settings_select on public.inventory_settings
  for select to authenticated using ((select public.inventory_access(org_id, 'inventory.view')));
create policy inventory_product_targets_select on public.inventory_product_targets
  for select to authenticated using ((select public.inventory_access(org_id, 'inventory.view')));

-- Escritura de datos maestros: inventory.manage y cuenta con correo.
create policy inventory_items_insert on public.inventory_items
  for insert to authenticated with check ((select public.inventory_access(org_id, 'inventory.manage')));
create policy inventory_items_update on public.inventory_items
  for update to authenticated
  using ((select public.inventory_access(org_id, 'inventory.manage')))
  with check ((select public.inventory_access(org_id, 'inventory.manage')));

create policy recipe_lines_insert on public.recipe_lines
  for insert to authenticated with check ((select public.inventory_access(org_id, 'inventory.manage')));
create policy recipe_lines_update on public.recipe_lines
  for update to authenticated
  using ((select public.inventory_access(org_id, 'inventory.manage')))
  with check ((select public.inventory_access(org_id, 'inventory.manage')));
create policy recipe_lines_delete on public.recipe_lines
  for delete to authenticated using ((select public.inventory_access(org_id, 'inventory.manage')));

create policy modifier_consumption_insert on public.modifier_consumption
  for insert to authenticated with check ((select public.inventory_access(org_id, 'inventory.manage')));
create policy modifier_consumption_update on public.modifier_consumption
  for update to authenticated
  using ((select public.inventory_access(org_id, 'inventory.manage')))
  with check ((select public.inventory_access(org_id, 'inventory.manage')));
create policy modifier_consumption_delete on public.modifier_consumption
  for delete to authenticated using ((select public.inventory_access(org_id, 'inventory.manage')));

create policy product_portion_insert on public.product_portion
  for insert to authenticated with check ((select public.inventory_access(org_id, 'inventory.manage')));
create policy product_portion_update on public.product_portion
  for update to authenticated
  using ((select public.inventory_access(org_id, 'inventory.manage')))
  with check ((select public.inventory_access(org_id, 'inventory.manage')));
create policy product_portion_delete on public.product_portion
  for delete to authenticated using ((select public.inventory_access(org_id, 'inventory.manage')));

create policy modifier_product_override_insert on public.modifier_product_override
  for insert to authenticated with check ((select public.inventory_access(org_id, 'inventory.manage')));
create policy modifier_product_override_update on public.modifier_product_override
  for update to authenticated
  using ((select public.inventory_access(org_id, 'inventory.manage')))
  with check ((select public.inventory_access(org_id, 'inventory.manage')));
create policy modifier_product_override_delete on public.modifier_product_override
  for delete to authenticated using ((select public.inventory_access(org_id, 'inventory.manage')));

create policy inventory_settings_insert on public.inventory_settings
  for insert to authenticated with check ((select public.inventory_access(org_id, 'inventory.manage')));
create policy inventory_settings_update on public.inventory_settings
  for update to authenticated
  using ((select public.inventory_access(org_id, 'inventory.manage')))
  with check ((select public.inventory_access(org_id, 'inventory.manage')));

create policy inventory_product_targets_insert on public.inventory_product_targets
  for insert to authenticated with check ((select public.inventory_access(org_id, 'inventory.manage')));
create policy inventory_product_targets_update on public.inventory_product_targets
  for update to authenticated
  using ((select public.inventory_access(org_id, 'inventory.manage')))
  with check ((select public.inventory_access(org_id, 'inventory.manage')));
create policy inventory_product_targets_delete on public.inventory_product_targets
  for delete to authenticated using ((select public.inventory_access(org_id, 'inventory.manage')));

-- ---------------------------------------------------------------------------
-- Cotización de precio
-- ---------------------------------------------------------------------------

-- Variación en puntos base con mitades hacia arriba (hacia +∞); nula sin anterior.
-- La librería de TypeScript (`changeBps`) replica esta fórmula.
create function public._inventory_change_bps(p_prev bigint, p_next bigint)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case
    when p_prev is null or p_prev <= 0 or p_next is null then null
    else floor((p_next - p_prev)::numeric * 10000 / p_prev + 0.5)::bigint
  end
$$;

revoke all on function public._inventory_change_bps(bigint, bigint) from public, anon, authenticated;
grant execute on function public._inventory_change_bps(bigint, bigint) to service_role;

create function public.inventory_quote_price(
  p_org        uuid,
  p_branch     uuid,
  p_item       uuid,
  p_cost_cc    bigint,
  p_source     text,
  p_note       text,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_note   text;
  v_prev   bigint;
  v_log    public.inventory_price_log%rowtype;
begin
  v_member := public._caller_membership(p_org);
  if exists (
    select 1
      from public.memberships m
      join auth.users u on u.id = m.user_id
     where m.id = v_member
       and public.is_staff_email(u.email)
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not public.has_permission(p_org, 'inventory.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);

  v_note := nullif(btrim(p_note), '');
  if p_request_id is null
     or p_cost_cc is null or p_cost_cc < 1 or p_cost_cc > 1000000000000
     or p_source is null or p_source not in ('purchase', 'quote')
     or (v_note is not null and (length(v_note) > 200 or v_note ~ '[[:cntrl:]]')) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- El insumo debe ser del negocio. Bloquearlo serializa dos cotizaciones del mismo insumo
  -- (la segunda ve el costo de la primera como anterior).
  perform 1
     from public.inventory_items i
    where i.org_id = p_org and i.id = p_item
      for no key update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  -- Repetición del mismo request_id: la misma respuesta, sin escribir.
  select * into v_log
    from public.inventory_price_log l
   where l.org_id = p_org and l.request_id = p_request_id;
  if found then
    if v_log.branch_id = p_branch and v_log.item_id = p_item and v_log.cost_cc = p_cost_cc
       and v_log.source = p_source and v_log.note is not distinct from v_note then
      return jsonb_build_object(
        'cost_cc', v_log.cost_cc,
        'prev_cost_cc', v_log.prev_cost_cc,
        'changed_bps', public._inventory_change_bps(v_log.prev_cost_cc, v_log.cost_cc)
      );
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  select c.last_cost_cc into v_prev
    from public.inventory_costs c
   where c.branch_id = p_branch and c.item_id = p_item
     for update;

  insert into public.inventory_price_log
    (org_id, branch_id, item_id, cost_cc, prev_cost_cc, source, note, request_id, created_by)
  values
    (p_org, p_branch, p_item, p_cost_cc, v_prev, p_source, v_note, p_request_id, v_member)
  on conflict (org_id, request_id) do nothing;
  if not found then
    -- Otra llamada concurrente usó el mismo request_id con otro insumo.
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  insert into public.inventory_costs (org_id, branch_id, item_id, last_cost_cc)
  values (p_org, p_branch, p_item, p_cost_cc)
  on conflict (branch_id, item_id) do update
    set last_cost_cc = excluded.last_cost_cc,
        updated_at = clock_timestamp();

  return jsonb_build_object(
    'cost_cc', p_cost_cc,
    'prev_cost_cc', v_prev,
    'changed_bps', public._inventory_change_bps(v_prev, p_cost_cc)
  );
end;
$$;

revoke all on function public.inventory_quote_price(uuid, uuid, uuid, bigint, text, text, uuid) from public, anon, authenticated;
grant execute on function public.inventory_quote_price(uuid, uuid, uuid, bigint, text, text, uuid) to authenticated, service_role;
