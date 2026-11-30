-- Inventario por recetas, Etapa 2 (existencias): libro mayor inmutable de movimientos, compras
-- con costo promedio ponderado, interruptor de descuento por sucursal, disparador de consumo al
-- enviar a cocina, mermas, conteos, reverso manual y existencias.
--
-- Reglas (spec 2026-11-29-inventario-design.md §4.3, §4.5 y §4.7, que prevalece):
--   * Unidades y dinero como en 0053: cantidades en MILÉSIMAS de la unidad base (`*_milli`,
--     bigint), costos unitarios en CENTÉSIMAS DE CENTAVO por unidad base (`*_cc`, bigint).
--   * `inventory_movements` es el libro mayor (solo-inserción: ni `service_role` lo edita ni
--     lo borra; solo la cascada de `orgs`). `qty_delta_milli` con signo (+ entra, − sale).
--     `cost_cc` es el importe EXACTO del movimiento en centésimas de centavo, con signo igual al
--     de la cantidad: `qty_delta_milli × unit_cost_cc / 1000` sin redondear. Como la división
--     entre 1000 deja hasta 3 decimales, la columna es `numeric(24,3)` (la única no entera del
--     esquema; el redondeo a centavos se hace solo al mostrar o reportar). Excepción: en una
--     compra `cost_cc` = lo pagado (`cost_cents × 100`), y `unit_cost_cc` es ese total entre la
--     cantidad con mitades hacia arriba.
--   * Existencia de un insumo en una sucursal = `counted_qty_milli` del ÚLTIMO conteo + la suma
--     de `qty_delta_milli` de los movimientos (no conteos) POSTERIORES, en orden de inserción
--     (`recorded_at`, `id`), no por `occurred_at`. Sin conteo, la suma de todo. Se permite
--     negativa (visible como "faltante"): el inventario nunca frena una venta.
--   * Costo promedio (`inventory_costs.avg_cost_cc`): solo lo cambian las compras.
--     nuevo = (existencia × promedio + pagado_cc × 1000) / (existencia + cantidad), mitades
--     hacia arriba; si la existencia es ≤ 0 o no hay promedio, el costo unitario de la compra.
--     La compra también fija `last_cost_cc` y escribe `inventory_price_log` (fuente purchase).
--     Ventas y mermas leen `avg_cost_cc` (o `last_cost_cc` si no hay promedio) y lo congelan.
--   * Descuento por venta: disparador `AFTER UPDATE OF sent_at ON order_items` (mismo gancho
--     que 0043; cubre `send_to_kitchen` y el envío implícito de `pay_order` sin reescribirlas).
--     Solo si la sucursal tiene `inventory_branch_settings.consume_enabled`. Por línea:
--       consumo(insumo) = redondeo_único( qty × ( Σ recipe_lines con applies_to en
--         ('all', orders.kind) + Σ por opción elegida: si hay `modifier_product_override`
--         (producto, opción) sus filas TAL CUAL (sin factor); si no, `modifier_consumption` ×
--         `product_portion.factor_bps` del (producto, grupo de la opción) / 10000 ) )
--     con mitades hacia arriba, una sola vez por insumo y línea. Inserta movimientos `sale`
--     (`created_by` nulo: el quién sale de la línea). Único (order_item_id, item_id, kind).
--     NUNCA lanza hacia la venta: si el producto tiene receta (o alguna opción elegida tiene
--     consumo), el cálculo va en un sub-bloque (savepoint) que captura `others` y deja la
--     falla en `inventory_failures` (en su propio sub-bloque, con `raise warning` si también
--     falla); la línea entera queda sin movimientos. Sin receta no abre savepoint. Un insumo
--     sin ningún costo en la sucursal es una falla (el libro nunca guarda una venta sin costo).
--     Solo inserta: no bloquea filas de inventario (dos envíos simultáneos no se esperan).
--   * Anular o cancelar después de enviar NO devuelve (la comida se preparó: merma por
--     anulación, por el estado de la línea). `inventory_reverse_item` lo devuelve a mano, una
--     sola vez por línea y solo si la línea está anulada. Reembolsos no devuelven insumos.
--   * Lectura (RLS) de las tablas nuevas: `inventory_access(org_id, 'inventory.view')`.
--     Escritura solo por las funciones de abajo (security definer): `_caller_membership`,
--     `inventory_access` (permiso + cuenta con correo: una cuenta PIN nunca entra) y
--     `_assert_branch_in_org`. Idempotentes por (negocio, `p_request_id`): repetir con los
--     mismos datos devuelve lo mismo sin escribir; con otros datos (o un id ya usado por otra
--     operación), conflict.
--   * Bloqueos: las ventas solo insertan. La compra bloquea solo las filas de `inventory_costs`
--     de sus insumos, en orden de `item_id`; nunca toma cuentas, turnos ni folios.
--
-- Funciones (todas devuelven jsonb; errores con mensaje exacto):
--   forbidden (42501): sin membresía activa, cuenta interna, sin el permiso o sucursal ajena.
--   invalid (P0001): datos fuera de forma o de rango; request_id nulo.
--   not_found (P0001): insumo o línea que no es del negocio; nada que revertir; sin fila de costo.
--   conflict (P0001): request_id ya usado con otros datos; reverso repetido o de línea activa.
--
-- inventory_record_purchase(p_org, p_branch, p_supplier, p_reference, p_lines, p_request_id)
--   inventory.manage. p_lines = [{item_id, qty_milli (1..10^12), cost_cents (≥ 1, total del
--   renglón)}], 1..100 renglones sin insumos repetidos; proveedor ≤ 120 y referencia ≤ 60
--   caracteres sin caracteres de control. Total ≤ 2147483647 centavos.
--   → {purchase_id, total_cents, lines: [{item_id, qty_milli, cost_cents, unit_cost_cc,
--      prev_cost_cc, changed_bps}]} (por item_id; changed_bps como en 0053).
-- inventory_record_waste(p_org, p_branch, p_item, p_qty_milli, p_reason, p_note, p_request_id)
--   inventory.manage. Motivo: se_quemo | se_cayo | caduco | sobro_guisado | error; nota ≤ 200.
--   → {movement_id, item_id, qty_milli, unit_cost_cc, cost_cc} (costo nulo si el insumo no
--      tiene ninguno en la sucursal; cost_cc negativo).
-- inventory_record_count(p_org, p_branch, p_lines, p_request_id)
--   inventory.manage. p_lines = [{item_id, counted_qty_milli (0..10^12)}], 1..500 sin repetir.
--   → {lines: [{item_id, counted_qty_milli, prev_qty_milli, diff_milli}]} (por item_id).
-- inventory_reverse_item(p_org, p_order_item, p_reason, p_request_id)
--   inventory.manage. Motivo 1..200. Devuelve cada movimiento `sale` de la línea con su mismo
--   costo congelado. → {order_item_id, lines: [{item_id, qty_milli, unit_cost_cc, cost_cc}]}.
-- inventory_set_consume(p_org, p_branch, p_enabled)  inventory.manage.
--   → {branch_id, consume_enabled, started_at} (started_at: la última vez que se activó).
-- inventory_set_levels(p_org, p_branch, p_item, p_min_milli, p_par_milli)  inventory.manage.
--   Nulos = sin nivel; 0..10^12; par ≥ mínimo. Exige la fila de costo de la sucursal
--   (not_found si el insumo aún no tiene costo ahí). → {item_id, min_qty_milli, par_qty_milli}.
-- inventory_stock(p_org, p_branch)  inventory.view. Insumos activos (o con movimientos), por
--   nombre: [{item_id, name, base_unit, active, qty_milli, avg_cost_cc, last_cost_cc,
--   min_qty_milli, par_qty_milli, value_cc, negative, low}]. value_cc = qty × (promedio o
--   último) / 1000 exacto (nulo sin costo); negative = qty < 0; low = qty < mínimo.
-- inventory_low_stock(p_org, p_branch)  inventory.view. Insumos activos bajo mínimo o en
--   negativo: [{item_id, name, base_unit, qty_milli, min_qty_milli, par_qty_milli, buy_milli,
--   negative}], buy_milli = max(0, (par, o mínimo, o 0) − qty).

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

alter table public.inventory_costs
  add column avg_cost_cc   bigint check (avg_cost_cc between 1 and 1000000000000),
  add column min_qty_milli bigint check (min_qty_milli between 0 and 1000000000000),
  add column par_qty_milli bigint check (par_qty_milli between 0 and 1000000000000),
  add constraint inventory_costs_levels_ck
    check (min_qty_milli is null or par_qty_milli is null or par_qty_milli >= min_qty_milli);

-- Interruptor de descuento por venta, por sucursal (apagado hasta el conteo inicial y recetas).
create table public.inventory_branch_settings (
  org_id          uuid not null references public.orgs (id) on delete cascade,
  branch_id       uuid primary key,
  consume_enabled boolean not null default false,
  started_at      timestamptz,
  updated_by      uuid not null,
  updated_at      timestamptz not null default clock_timestamp(),
  foreign key (org_id, branch_id)  references public.branches (org_id, id),
  foreign key (org_id, updated_by) references public.memberships (org_id, id)
);
create index inventory_branch_settings_org_idx on public.inventory_branch_settings (org_id);

-- Cabecera de compra (solo-inserción); sus renglones son movimientos `purchase`.
create table public.inventory_purchases (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  branch_id   uuid not null,
  supplier    text
    check (supplier is null or (supplier = btrim(supplier) and length(supplier) between 1 and 120 and supplier !~ '[[:cntrl:]]')),
  reference   text
    check (reference is null or (reference = btrim(reference) and length(reference) between 1 and 60 and reference !~ '[[:cntrl:]]')),
  total_cents integer not null check (total_cents >= 1),
  request_id  uuid not null,
  created_by  uuid not null,
  created_at  timestamptz not null default clock_timestamp(),
  unique (org_id, id),
  unique (org_id, request_id),
  foreign key (org_id, branch_id)  references public.branches (org_id, id),
  foreign key (org_id, created_by) references public.memberships (org_id, id)
);
create index inventory_purchases_branch_idx on public.inventory_purchases (org_id, branch_id, created_at desc);

create table public.inventory_movements (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references public.orgs (id) on delete cascade,
  branch_id         uuid not null,
  item_id           uuid not null,
  kind              text not null check (kind in ('purchase', 'sale', 'waste', 'adjustment', 'count', 'reversal')),
  qty_delta_milli   bigint not null check (qty_delta_milli between -1000000000000000 and 1000000000000000),
  unit_cost_cc      bigint check (unit_cost_cc between 1 and 1000000000000),
  cost_cc           numeric(24, 3),
  order_item_id     uuid,
  purchase_id       uuid,
  counted_qty_milli bigint check (counted_qty_milli between 0 and 1000000000000),
  reason            text
    check (reason is null or (reason = btrim(reason) and length(reason) between 1 and 200 and reason !~ '[[:cntrl:]]')),
  note              text
    check (note is null or (note = btrim(note) and length(note) between 1 and 200 and note !~ '[[:cntrl:]]')),
  request_id        uuid,
  created_by        uuid,
  authorized_by     uuid,
  occurred_at       timestamptz not null default clock_timestamp(),
  recorded_at       timestamptz not null default clock_timestamp(),
  unique (org_id, id),
  foreign key (org_id, branch_id)     references public.branches (org_id, id),
  foreign key (org_id, item_id)       references public.inventory_items (org_id, id),
  -- Sin RESTRICT: la línea solo desaparece en la cascada de `orgs`, que también borra esto.
  foreign key (org_id, order_item_id) references public.order_items (org_id, id),
  foreign key (org_id, purchase_id)   references public.inventory_purchases (org_id, id),
  foreign key (org_id, created_by)    references public.memberships (org_id, id),
  foreign key (org_id, authorized_by) references public.memberships (org_id, id),
  -- Importe exacto (salvo compras, que guardan lo pagado).
  constraint inventory_movements_cost_ck check (
    kind = 'purchase'
    or cost_cc is not distinct from qty_delta_milli::numeric * unit_cost_cc / 1000
  ),
  -- Cada tipo lleva exactamente sus datos.
  constraint inventory_movements_kind_ck check (
    (kind = 'sale' and order_item_id is not null and purchase_id is null and qty_delta_milli < 0
      and unit_cost_cc is not null and created_by is null and counted_qty_milli is null and request_id is null)
    or
    (kind = 'reversal' and order_item_id is not null and purchase_id is null and qty_delta_milli > 0
      and unit_cost_cc is not null and created_by is not null and reason is not null
      and counted_qty_milli is null and request_id is not null)
    or
    (kind = 'purchase' and purchase_id is not null and order_item_id is null and qty_delta_milli > 0
      and unit_cost_cc is not null and cost_cc > 0 and created_by is not null
      and counted_qty_milli is null and request_id is not null)
    or
    (kind = 'waste' and order_item_id is null and purchase_id is null and qty_delta_milli < 0
      and created_by is not null and counted_qty_milli is null and request_id is not null
      and reason in ('se_quemo', 'se_cayo', 'caduco', 'sobro_guisado', 'error'))
    or
    (kind = 'adjustment' and order_item_id is null and purchase_id is null and qty_delta_milli <> 0
      and created_by is not null and reason is not null and counted_qty_milli is null and request_id is not null)
    or
    (kind = 'count' and order_item_id is null and purchase_id is null and counted_qty_milli is not null
      and unit_cost_cc is null and created_by is not null and request_id is not null)
  )
);
create index inventory_movements_stock_idx on public.inventory_movements (org_id, branch_id, item_id, recorded_at);
create index inventory_movements_item_idx on public.inventory_movements (org_id, item_id);
create index inventory_movements_purchase_idx on public.inventory_movements (org_id, purchase_id) where purchase_id is not null;
-- Una venta (y un reverso) por línea e insumo: el disparador corre una vez por línea y esto lo
-- refuerza; el reverso manual no se puede repetir.
create unique index inventory_movements_line_uq
  on public.inventory_movements (order_item_id, item_id, kind) where order_item_id is not null;
-- Idempotencia de las funciones (también localiza un request_id).
create unique index inventory_movements_request_uq
  on public.inventory_movements (org_id, request_id, item_id) where request_id is not null;

-- Fallas del disparador de consumo (la venta siguió; esta línea quedó sin descontar).
create table public.inventory_failures (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  branch_id     uuid not null,
  order_item_id uuid not null,
  message       text not null check (length(message) between 1 and 500),
  created_at    timestamptz not null default clock_timestamp(),
  foreign key (org_id, branch_id)     references public.branches (org_id, id),
  foreign key (org_id, order_item_id) references public.order_items (org_id, id)
);
create index inventory_failures_org_idx on public.inventory_failures (org_id, branch_id, created_at desc);
create index inventory_failures_item_idx on public.inventory_failures (org_id, order_item_id);

-- ---------------------------------------------------------------------------
-- Libro y compras: solo inserción (patrón 0028/0053)
-- ---------------------------------------------------------------------------

create function public.inventory_ledger_guard()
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

revoke all on function public.inventory_ledger_guard() from public, anon, authenticated;

create trigger inventory_movements_guard
  before update or delete on public.inventory_movements
  for each row execute function public.inventory_ledger_guard();
create trigger inventory_purchases_guard
  before update or delete on public.inventory_purchases
  for each row execute function public.inventory_ledger_guard();

-- ---------------------------------------------------------------------------
-- Privilegios y RLS (lectura con inventory.view y cuenta con correo; escritura solo por RPC)
-- ---------------------------------------------------------------------------

revoke all on table public.inventory_branch_settings, public.inventory_purchases,
  public.inventory_movements, public.inventory_failures
  from public, anon, authenticated;
grant all on table public.inventory_branch_settings, public.inventory_purchases,
  public.inventory_movements, public.inventory_failures
  to service_role;
grant select on public.inventory_branch_settings, public.inventory_purchases,
  public.inventory_movements, public.inventory_failures
  to authenticated;

alter table public.inventory_branch_settings enable row level security;
alter table public.inventory_purchases       enable row level security;
alter table public.inventory_movements       enable row level security;
alter table public.inventory_failures        enable row level security;

create policy inventory_branch_settings_select on public.inventory_branch_settings
  for select to authenticated using ((select public.inventory_access(org_id, 'inventory.view')));
create policy inventory_purchases_select on public.inventory_purchases
  for select to authenticated using ((select public.inventory_access(org_id, 'inventory.view')));
create policy inventory_movements_select on public.inventory_movements
  for select to authenticated using ((select public.inventory_access(org_id, 'inventory.view')));
create policy inventory_failures_select on public.inventory_failures
  for select to authenticated using ((select public.inventory_access(org_id, 'inventory.view')));

-- ---------------------------------------------------------------------------
-- Funciones internas (sin execute para anon ni authenticated)
-- ---------------------------------------------------------------------------

-- Membresía de quien llama con el permiso de inventario y cuenta con correo; forbidden si no.
create function public._inventory_member(p_org uuid, p_key text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_member uuid;
begin
  v_member := public._caller_membership(p_org);
  if not coalesce(public.inventory_access(p_org, p_key), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return v_member;
end;
$$;

-- Entero JSON (sin decimales, en rango) o nulo.
create function public._inventory_json_int(p jsonb)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
declare
  v numeric;
begin
  if p is null or jsonb_typeof(p) <> 'number' then
    return null;
  end if;
  v := (p #>> '{}')::numeric;
  if v <> trunc(v) or v < -1000000000000000 or v > 1000000000000000 then
    return null;
  end if;
  return v::bigint;
end;
$$;

-- uuid JSON (texto) o nulo.
create function public._inventory_json_uuid(p jsonb)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p is null or jsonb_typeof(p) <> 'string' then
    return null;
  end if;
  return (p #>> '{}')::uuid;
exception when invalid_text_representation then
  return null;
end;
$$;

-- Existencia de un insumo en una sucursal (ver Reglas).
create function public._inventory_on_hand(p_org uuid, p_branch uuid, p_item uuid)
returns bigint
language sql
stable
set search_path = ''
as $$
  with lc as (
    select m.counted_qty_milli, m.recorded_at, m.id
      from public.inventory_movements m
     where m.org_id = p_org and m.branch_id = p_branch and m.item_id = p_item and m.kind = 'count'
     order by m.recorded_at desc, m.id desc
     limit 1
  )
  select (coalesce((select lc.counted_qty_milli from lc), 0)
          + coalesce((
              select sum(m.qty_delta_milli)
                from public.inventory_movements m
               where m.org_id = p_org and m.branch_id = p_branch and m.item_id = p_item
                 and m.kind <> 'count'
                 and (not exists (select 1 from lc)
                      or (m.recorded_at, m.id) > (select lc.recorded_at, lc.id from lc))
            ), 0))::bigint
$$;

-- Existencias de todos los insumos de un negocio en una sucursal.
create function public._inventory_stock_rows(p_org uuid, p_branch uuid)
returns table (
  item_id       uuid,
  name          text,
  base_unit     text,
  active        boolean,
  qty_milli     bigint,
  avg_cost_cc   bigint,
  last_cost_cc  bigint,
  min_qty_milli bigint,
  par_qty_milli bigint,
  value_cc      numeric,
  negative      boolean,
  low           boolean
)
language sql
stable
set search_path = ''
as $$
  with lc as (
    select distinct on (m.item_id) m.item_id, m.counted_qty_milli, m.recorded_at, m.id
      from public.inventory_movements m
     where m.org_id = p_org and m.branch_id = p_branch and m.kind = 'count'
     order by m.item_id, m.recorded_at desc, m.id desc
  ),
  mv as (
    select m.item_id, sum(m.qty_delta_milli) as q
      from public.inventory_movements m
      left join lc on lc.item_id = m.item_id
     where m.org_id = p_org and m.branch_id = p_branch and m.kind <> 'count'
       and (lc.item_id is null or (m.recorded_at, m.id) > (lc.recorded_at, lc.id))
     group by m.item_id
  ),
  base as (
    select i.id, i.name, i.base_unit, i.active,
           (coalesce(lc.counted_qty_milli, 0) + coalesce(mv.q, 0))::bigint as qty,
           c.avg_cost_cc, c.last_cost_cc, c.min_qty_milli, c.par_qty_milli
      from public.inventory_items i
      left join lc on lc.item_id = i.id
      left join mv on mv.item_id = i.id
      left join public.inventory_costs c
        on c.org_id = p_org and c.branch_id = p_branch and c.item_id = i.id
     where i.org_id = p_org
       and (i.active or lc.item_id is not null or mv.item_id is not null)
  )
  select b.id, b.name, b.base_unit, b.active, b.qty, b.avg_cost_cc, b.last_cost_cc,
         b.min_qty_milli, b.par_qty_milli,
         (b.qty::numeric * coalesce(b.avg_cost_cc, b.last_cost_cc) / 1000)::numeric(30, 3),
         b.qty < 0,
         b.min_qty_milli is not null and b.qty < b.min_qty_milli
    from base b
$$;

-- Movimientos `sale` de una línea enviada (ver Reglas). Lanza si algo falla (el disparador lo
-- captura).
create function public._inventory_consume_line(
  p_org     uuid,
  p_branch  uuid,
  p_kind    text,
  p_line    uuid,
  p_product uuid,
  p_qty     integer,
  p_sent_at timestamptz
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  r      record;
  v_unit bigint;
begin
  for r in
    with mods as (
      select oim.modifier_id, m.group_id
        from public.order_item_modifiers oim
        join public.modifiers m on m.org_id = oim.org_id and m.id = oim.modifier_id
       where oim.org_id = p_org and oim.item_id = p_line
    ),
    parts as (
      select rl.item_id, rl.qty_milli::numeric as q
        from public.recipe_lines rl
       where rl.org_id = p_org and rl.product_id = p_product and rl.applies_to in ('all', p_kind)
      union all
      select o.item_id, o.qty_milli::numeric
        from mods
        join public.modifier_product_override o
          on o.org_id = p_org and o.product_id = p_product and o.modifier_id = mods.modifier_id
      union all
      select c.item_id, c.qty_milli::numeric * coalesce(pp.factor_bps, 10000) / 10000
        from mods
        join public.modifier_consumption c on c.org_id = p_org and c.modifier_id = mods.modifier_id
        left join public.product_portion pp
          on pp.org_id = p_org and pp.product_id = p_product and pp.group_id = mods.group_id
       where not exists (
         select 1 from public.modifier_product_override o
          where o.org_id = p_org and o.product_id = p_product and o.modifier_id = mods.modifier_id
       )
    )
    select p.item_id, floor(sum(p.q) * p_qty + 0.5)::bigint as qty
      from parts p
     group by p.item_id
     order by p.item_id
  loop
    continue when r.qty <= 0;
    select coalesce(c.avg_cost_cc, c.last_cost_cc) into v_unit
      from public.inventory_costs c
     where c.org_id = p_org and c.branch_id = p_branch and c.item_id = r.item_id;
    if v_unit is null then
      raise exception 'inventory: insumo % sin costo en la sucursal', r.item_id;
    end if;
    insert into public.inventory_movements
      (org_id, branch_id, item_id, kind, qty_delta_milli, unit_cost_cc, cost_cc, order_item_id, occurred_at)
    values
      (p_org, p_branch, r.item_id, 'sale', -r.qty, v_unit, (-r.qty)::numeric * v_unit / 1000, p_line, p_sent_at);
  end loop;
end;
$$;

-- Resultado de una compra, reconstruido del libro y del historial (igual en la repetición).
create function public._inventory_purchase_result(p_org uuid, p_purchase uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'purchase_id', p.id,
    'total_cents', p.total_cents,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'item_id', m.item_id,
               'qty_milli', m.qty_delta_milli,
               'cost_cents', (m.cost_cc / 100)::bigint,
               'unit_cost_cc', m.unit_cost_cc,
               'prev_cost_cc', l.prev_cost_cc,
               'changed_bps', public._inventory_change_bps(l.prev_cost_cc, l.cost_cc)
             ) order by m.item_id)
        from public.inventory_movements m
        left join public.inventory_price_log l
          on l.org_id = m.org_id and l.request_id = md5(p.request_id::text || ':' || m.item_id::text)::uuid
       where m.org_id = p.org_id and m.purchase_id = p.id
    ), '[]'::jsonb)
  )
    from public.inventory_purchases p
   where p.org_id = p_org and p.id = p_purchase
$$;

revoke all on function public._inventory_member(uuid, text) from public, anon, authenticated;
revoke all on function public._inventory_json_int(jsonb) from public, anon, authenticated;
revoke all on function public._inventory_json_uuid(jsonb) from public, anon, authenticated;
revoke all on function public._inventory_on_hand(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public._inventory_stock_rows(uuid, uuid) from public, anon, authenticated;
revoke all on function public._inventory_consume_line(uuid, uuid, text, uuid, uuid, integer, timestamptz) from public, anon, authenticated;
revoke all on function public._inventory_purchase_result(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Gancho: consumo al enviar (send_to_kitchen o pay_order). Nunca lanza.
-- ---------------------------------------------------------------------------

create function public.inventory_consume_on_send()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch uuid;
  v_kind   text;
begin
  select o.branch_id, o.kind into v_branch, v_kind
    from public.orders o
   where o.org_id = new.org_id and o.id = new.order_id;
  if v_branch is null then
    return null;
  end if;
  if not exists (
    select 1 from public.inventory_branch_settings s
     where s.org_id = new.org_id and s.branch_id = v_branch and s.consume_enabled
  ) then
    return null;
  end if;
  -- Sin receta del producto ni consumo de sus opciones: nada que descontar (sin savepoint).
  if not exists (
       select 1 from public.recipe_lines r
        where r.org_id = new.org_id and r.product_id = new.product_id
     )
     and not exists (
       select 1
         from public.order_item_modifiers oim
        where oim.org_id = new.org_id and oim.item_id = new.id
          and (exists (select 1 from public.modifier_consumption c
                        where c.org_id = oim.org_id and c.modifier_id = oim.modifier_id)
               or exists (select 1 from public.modifier_product_override o
                           where o.org_id = oim.org_id and o.product_id = new.product_id
                             and o.modifier_id = oim.modifier_id))
     ) then
    return null;
  end if;

  begin
    perform public._inventory_consume_line(
      new.org_id, v_branch, v_kind, new.id, new.product_id, new.qty, new.sent_at);
  exception when others then
    begin
      insert into public.inventory_failures (org_id, branch_id, order_item_id, message)
      values (new.org_id, v_branch, new.id, left(coalesce(nullif(sqlerrm, ''), 'error'), 500));
    exception when others then
      raise warning 'inventory_consume_on_send: línea %: %', new.id, sqlerrm;
    end;
  end;
  return null;
end;
$$;

revoke all on function public.inventory_consume_on_send() from public, anon, authenticated;

create trigger order_items_inventory_consume
  after update of sent_at on public.order_items
  for each row
  when (old.sent_at is null and new.sent_at is not null)
  execute function public.inventory_consume_on_send();

-- ---------------------------------------------------------------------------
-- Funciones públicas
-- ---------------------------------------------------------------------------

create function public.inventory_record_purchase(
  p_org        uuid,
  p_branch     uuid,
  p_supplier   text,
  p_reference  text,
  p_lines      jsonb,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member    uuid;
  v_supplier  text;
  v_reference text;
  v_e         jsonb;
  v_item      uuid;
  v_qty       bigint;
  v_cents     bigint;
  v_items     uuid[] := '{}';
  v_qtys      bigint[] := '{}';
  v_centss    bigint[] := '{}';
  v_total     bigint := 0;
  v_purchase  public.inventory_purchases%rowtype;
  v_id        uuid;
  r           record;
  v_unit      bigint;
  v_prev      bigint;
  v_avg       bigint;
  v_new_avg   bigint;
  v_on_hand   bigint;
  v_inserted  boolean;
begin
  v_member := public._inventory_member(p_org, 'inventory.manage');
  perform public._assert_branch_in_org(p_org, p_branch);

  v_supplier := nullif(btrim(p_supplier), '');
  v_reference := nullif(btrim(p_reference), '');
  if p_request_id is null
     or (v_supplier is not null and (length(v_supplier) > 120 or v_supplier ~ '[[:cntrl:]]'))
     or (v_reference is not null and (length(v_reference) > 60 or v_reference ~ '[[:cntrl:]]'))
     or p_lines is null or jsonb_typeof(p_lines) <> 'array'
     or jsonb_array_length(p_lines) not between 1 and 100 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  for v_e in select value from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(v_e) <> 'object' then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    v_item := public._inventory_json_uuid(v_e -> 'item_id');
    v_qty := public._inventory_json_int(v_e -> 'qty_milli');
    v_cents := public._inventory_json_int(v_e -> 'cost_cents');
    if v_item is null or v_item = any (v_items)
       or v_qty is null or v_qty < 1 or v_qty > 1000000000000
       or v_cents is null or v_cents < 1 or v_cents > 2147483647 then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    v_items := v_items || v_item;
    v_qtys := v_qtys || v_qty;
    v_centss := v_centss || v_cents;
    v_total := v_total + v_cents;
  end loop;
  if v_total > 2147483647 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  if (select count(*) from public.inventory_items i where i.org_id = p_org and i.id = any (v_items))
     <> cardinality(v_items) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  -- Repetición del mismo request_id: la misma respuesta, sin escribir.
  select * into v_purchase
    from public.inventory_purchases p
   where p.org_id = p_org and p.request_id = p_request_id;
  if found then
    if v_purchase.branch_id = p_branch
       and v_purchase.supplier is not distinct from v_supplier
       and v_purchase.reference is not distinct from v_reference
       and (select coalesce(jsonb_agg(jsonb_build_array(m.item_id, m.qty_delta_milli, m.cost_cc / 100)
                                      order by m.item_id), '[]'::jsonb)
              from public.inventory_movements m
             where m.org_id = p_org and m.purchase_id = v_purchase.id)
           = (select jsonb_agg(jsonb_build_array(u.item, u.qty, u.cents::numeric) order by u.item)
                from unnest(v_items, v_qtys, v_centss) as u (item, qty, cents)) then
      return public._inventory_purchase_result(p_org, v_purchase.id);
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.inventory_movements m where m.org_id = p_org and m.request_id = p_request_id) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  insert into public.inventory_purchases (org_id, branch_id, supplier, reference, total_cents, request_id, created_by)
  values (p_org, p_branch, v_supplier, v_reference, v_total, p_request_id, v_member)
  on conflict (org_id, request_id) do nothing
  returning id into v_id;
  if v_id is null then
    raise exception 'conflict' using errcode = 'P0001';  -- otra llamada concurrente
  end if;

  -- Renglones en orden de insumo: las filas de costo se bloquean siempre en el mismo orden.
  for r in
    select u.item, u.qty, u.cents
      from unnest(v_items, v_qtys, v_centss) as u (item, qty, cents)
     order by u.item
  loop
    v_unit := floor((r.cents::numeric * 100 * 1000) / r.qty + 0.5)::bigint;
    if v_unit < 1 or v_unit > 1000000000000 then
      raise exception 'invalid' using errcode = 'P0001';
    end if;

    insert into public.inventory_costs (org_id, branch_id, item_id, last_cost_cc)
    values (p_org, p_branch, r.item, v_unit)
    on conflict (branch_id, item_id) do nothing;
    v_inserted := found;
    select c.last_cost_cc, c.avg_cost_cc into v_prev, v_avg
      from public.inventory_costs c
     where c.branch_id = p_branch and c.item_id = r.item
       for update;
    if v_inserted then
      v_prev := null;
      v_avg := null;
    end if;

    v_on_hand := public._inventory_on_hand(p_org, p_branch, r.item);
    if v_on_hand <= 0 or v_avg is null then
      v_new_avg := v_unit;
    else
      v_new_avg := floor((v_on_hand::numeric * v_avg + r.cents::numeric * 100 * 1000) / (v_on_hand + r.qty) + 0.5)::bigint;
    end if;

    update public.inventory_costs c
       set last_cost_cc = v_unit,
           avg_cost_cc = greatest(v_new_avg, 1),
           updated_at = clock_timestamp()
     where c.branch_id = p_branch and c.item_id = r.item;

    insert into public.inventory_price_log
      (org_id, branch_id, item_id, cost_cc, prev_cost_cc, source, note, request_id, created_by)
    values
      (p_org, p_branch, r.item, v_unit, v_prev, 'purchase', null,
       md5(p_request_id::text || ':' || r.item::text)::uuid, v_member);

    insert into public.inventory_movements
      (org_id, branch_id, item_id, kind, qty_delta_milli, unit_cost_cc, cost_cc, purchase_id, request_id, created_by)
    values
      (p_org, p_branch, r.item, 'purchase', r.qty, v_unit, r.cents::numeric * 100, v_id, p_request_id, v_member);
  end loop;

  return public._inventory_purchase_result(p_org, v_id);
exception when unique_violation then
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

create function public.inventory_record_waste(
  p_org        uuid,
  p_branch     uuid,
  p_item       uuid,
  p_qty_milli  bigint,
  p_reason     text,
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
  v_unit   bigint;
  v_m      public.inventory_movements%rowtype;
  v_n      integer;
begin
  v_member := public._inventory_member(p_org, 'inventory.manage');
  perform public._assert_branch_in_org(p_org, p_branch);

  v_note := nullif(btrim(p_note), '');
  if p_request_id is null
     or p_qty_milli is null or p_qty_milli < 1 or p_qty_milli > 1000000000000
     or p_reason is null or p_reason not in ('se_quemo', 'se_cayo', 'caduco', 'sobro_guisado', 'error')
     or (v_note is not null and (length(v_note) > 200 or v_note ~ '[[:cntrl:]]')) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.inventory_items i where i.org_id = p_org and i.id = p_item) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  select count(*) into v_n
    from public.inventory_movements m
   where m.org_id = p_org and m.request_id = p_request_id;
  if v_n > 0 then
    select * into v_m
      from public.inventory_movements m
     where m.org_id = p_org and m.request_id = p_request_id
     limit 1;
    if v_n = 1 and v_m.kind = 'waste' and v_m.branch_id = p_branch and v_m.item_id = p_item
       and v_m.qty_delta_milli = -p_qty_milli and v_m.reason = p_reason
       and v_m.note is not distinct from v_note then
      return jsonb_build_object('movement_id', v_m.id, 'item_id', v_m.item_id, 'qty_milli', -v_m.qty_delta_milli,
                                'unit_cost_cc', v_m.unit_cost_cc, 'cost_cc', v_m.cost_cc);
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  select coalesce(c.avg_cost_cc, c.last_cost_cc) into v_unit
    from public.inventory_costs c
   where c.org_id = p_org and c.branch_id = p_branch and c.item_id = p_item;

  insert into public.inventory_movements
    (org_id, branch_id, item_id, kind, qty_delta_milli, unit_cost_cc, cost_cc, reason, note, request_id, created_by)
  values
    (p_org, p_branch, p_item, 'waste', -p_qty_milli, v_unit, (-p_qty_milli)::numeric * v_unit / 1000,
     p_reason, v_note, p_request_id, v_member)
  returning * into v_m;

  return jsonb_build_object('movement_id', v_m.id, 'item_id', v_m.item_id, 'qty_milli', -v_m.qty_delta_milli,
                            'unit_cost_cc', v_m.unit_cost_cc, 'cost_cc', v_m.cost_cc);
exception when unique_violation then
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

create function public.inventory_record_count(
  p_org        uuid,
  p_branch     uuid,
  p_lines      jsonb,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_e      jsonb;
  v_item   uuid;
  v_qty    bigint;
  v_items  uuid[] := '{}';
  v_qtys   bigint[] := '{}';
  r        record;
  v_prev   bigint;
begin
  v_member := public._inventory_member(p_org, 'inventory.manage');
  perform public._assert_branch_in_org(p_org, p_branch);

  if p_request_id is null or p_lines is null or jsonb_typeof(p_lines) <> 'array'
     or jsonb_array_length(p_lines) not between 1 and 500 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  for v_e in select value from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(v_e) <> 'object' then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    v_item := public._inventory_json_uuid(v_e -> 'item_id');
    v_qty := public._inventory_json_int(v_e -> 'counted_qty_milli');
    if v_item is null or v_item = any (v_items)
       or v_qty is null or v_qty < 0 or v_qty > 1000000000000 then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    v_items := v_items || v_item;
    v_qtys := v_qtys || v_qty;
  end loop;
  if (select count(*) from public.inventory_items i where i.org_id = p_org and i.id = any (v_items))
     <> cardinality(v_items) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.inventory_movements m where m.org_id = p_org and m.request_id = p_request_id) then
    if (select coalesce(jsonb_agg(jsonb_build_array(m.kind, m.branch_id, m.item_id, m.counted_qty_milli)
                                  order by m.item_id), '[]'::jsonb)
          from public.inventory_movements m
         where m.org_id = p_org and m.request_id = p_request_id)
       = (select jsonb_agg(jsonb_build_array('count', p_branch, u.item, u.qty) order by u.item)
            from unnest(v_items, v_qtys) as u (item, qty)) then
      return jsonb_build_object('lines', (
        select jsonb_agg(jsonb_build_object(
                 'item_id', m.item_id,
                 'counted_qty_milli', m.counted_qty_milli,
                 'prev_qty_milli', m.counted_qty_milli - m.qty_delta_milli,
                 'diff_milli', m.qty_delta_milli
               ) order by m.item_id)
          from public.inventory_movements m
         where m.org_id = p_org and m.request_id = p_request_id));
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  for r in
    select u.item, u.qty from unnest(v_items, v_qtys) as u (item, qty) order by u.item
  loop
    v_prev := public._inventory_on_hand(p_org, p_branch, r.item);
    insert into public.inventory_movements
      (org_id, branch_id, item_id, kind, qty_delta_milli, counted_qty_milli, request_id, created_by)
    values
      (p_org, p_branch, r.item, 'count', r.qty - v_prev, r.qty, p_request_id, v_member);
  end loop;

  return jsonb_build_object('lines', (
    select jsonb_agg(jsonb_build_object(
             'item_id', m.item_id,
             'counted_qty_milli', m.counted_qty_milli,
             'prev_qty_milli', m.counted_qty_milli - m.qty_delta_milli,
             'diff_milli', m.qty_delta_milli
           ) order by m.item_id)
      from public.inventory_movements m
     where m.org_id = p_org and m.request_id = p_request_id));
exception when unique_violation then
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

create function public.inventory_reverse_item(
  p_org        uuid,
  p_order_item uuid,
  p_reason     text,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_reason text;
  v_status text;
  v_result jsonb;
begin
  v_member := public._inventory_member(p_org, 'inventory.manage');

  v_reason := nullif(btrim(p_reason), '');
  if p_request_id is null or v_reason is null or length(v_reason) > 200 or v_reason ~ '[[:cntrl:]]' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select i.status into v_status
    from public.order_items i
   where i.org_id = p_org and i.id = p_order_item;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  -- Ya revertida: la misma respuesta si es la misma petición; si no, conflict (una vez por línea).
  if exists (
    select 1 from public.inventory_movements m
     where m.org_id = p_org and m.order_item_id = p_order_item and m.kind = 'reversal'
  ) then
    if not exists (
      select 1 from public.inventory_movements m
       where m.org_id = p_org and m.order_item_id = p_order_item and m.kind = 'reversal'
         and (m.request_id <> p_request_id or m.reason <> v_reason)
    ) then
      return jsonb_build_object('order_item_id', p_order_item, 'lines', (
        select jsonb_agg(jsonb_build_object(
                 'item_id', m.item_id, 'qty_milli', m.qty_delta_milli,
                 'unit_cost_cc', m.unit_cost_cc, 'cost_cc', m.cost_cc
               ) order by m.item_id)
          from public.inventory_movements m
         where m.org_id = p_org and m.order_item_id = p_order_item and m.kind = 'reversal'));
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.inventory_movements m where m.org_id = p_org and m.request_id = p_request_id) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if v_status <> 'void' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.inventory_movements m
     where m.org_id = p_org and m.order_item_id = p_order_item and m.kind = 'sale'
  ) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  insert into public.inventory_movements
    (org_id, branch_id, item_id, kind, qty_delta_milli, unit_cost_cc, cost_cc, order_item_id,
     reason, request_id, created_by)
  select m.org_id, m.branch_id, m.item_id, 'reversal', -m.qty_delta_milli, m.unit_cost_cc, -m.cost_cc,
         m.order_item_id, v_reason, p_request_id, v_member
    from public.inventory_movements m
   where m.org_id = p_org and m.order_item_id = p_order_item and m.kind = 'sale'
   order by m.item_id;

  select jsonb_build_object('order_item_id', p_order_item, 'lines', jsonb_agg(jsonb_build_object(
           'item_id', m.item_id, 'qty_milli', m.qty_delta_milli,
           'unit_cost_cc', m.unit_cost_cc, 'cost_cc', m.cost_cc
         ) order by m.item_id))
    into v_result
    from public.inventory_movements m
   where m.org_id = p_org and m.order_item_id = p_order_item and m.kind = 'reversal';
  return v_result;
exception when unique_violation then
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

create function public.inventory_set_consume(p_org uuid, p_branch uuid, p_enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_s      public.inventory_branch_settings%rowtype;
begin
  v_member := public._inventory_member(p_org, 'inventory.manage');
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_enabled is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  insert into public.inventory_branch_settings as s (org_id, branch_id, consume_enabled, started_at, updated_by)
  values (p_org, p_branch, p_enabled, case when p_enabled then clock_timestamp() end, v_member)
  on conflict (branch_id) do update
    set consume_enabled = excluded.consume_enabled,
        started_at = case when excluded.consume_enabled and not s.consume_enabled
                          then clock_timestamp() else s.started_at end,
        updated_by = excluded.updated_by,
        updated_at = clock_timestamp()
  returning * into v_s;

  return jsonb_build_object('branch_id', v_s.branch_id, 'consume_enabled', v_s.consume_enabled,
                            'started_at', v_s.started_at);
end;
$$;

create function public.inventory_set_levels(
  p_org       uuid,
  p_branch    uuid,
  p_item      uuid,
  p_min_milli bigint,
  p_par_milli bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public._inventory_member(p_org, 'inventory.manage');
  perform public._assert_branch_in_org(p_org, p_branch);
  if (p_min_milli is not null and (p_min_milli < 0 or p_min_milli > 1000000000000))
     or (p_par_milli is not null and (p_par_milli < 0 or p_par_milli > 1000000000000))
     or (p_min_milli is not null and p_par_milli is not null and p_par_milli < p_min_milli) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  update public.inventory_costs c
     set min_qty_milli = p_min_milli,
         par_qty_milli = p_par_milli
   where c.org_id = p_org and c.branch_id = p_branch and c.item_id = p_item;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  return jsonb_build_object('item_id', p_item, 'min_qty_milli', p_min_milli, 'par_qty_milli', p_par_milli);
end;
$$;

create function public.inventory_stock(p_org uuid, p_branch uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public._inventory_member(p_org, 'inventory.view');
  perform public._assert_branch_in_org(p_org, p_branch);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'item_id', s.item_id, 'name', s.name, 'base_unit', s.base_unit, 'active', s.active,
             'qty_milli', s.qty_milli, 'avg_cost_cc', s.avg_cost_cc, 'last_cost_cc', s.last_cost_cc,
             'min_qty_milli', s.min_qty_milli, 'par_qty_milli', s.par_qty_milli,
             'value_cc', s.value_cc, 'negative', s.negative, 'low', s.low
           ) order by s.name, s.item_id)
      from public._inventory_stock_rows(p_org, p_branch) s
  ), '[]'::jsonb);
end;
$$;

create function public.inventory_low_stock(p_org uuid, p_branch uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public._inventory_member(p_org, 'inventory.view');
  perform public._assert_branch_in_org(p_org, p_branch);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'item_id', s.item_id, 'name', s.name, 'base_unit', s.base_unit,
             'qty_milli', s.qty_milli, 'min_qty_milli', s.min_qty_milli, 'par_qty_milli', s.par_qty_milli,
             'buy_milli', greatest(coalesce(s.par_qty_milli, s.min_qty_milli, 0) - s.qty_milli, 0),
             'negative', s.negative
           ) order by s.name, s.item_id)
      from public._inventory_stock_rows(p_org, p_branch) s
     where s.active and (s.low or s.negative)
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.inventory_record_purchase(uuid, uuid, text, text, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.inventory_record_waste(uuid, uuid, uuid, bigint, text, text, uuid) from public, anon, authenticated;
revoke all on function public.inventory_record_count(uuid, uuid, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.inventory_reverse_item(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.inventory_set_consume(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.inventory_set_levels(uuid, uuid, uuid, bigint, bigint) from public, anon, authenticated;
revoke all on function public.inventory_stock(uuid, uuid) from public, anon, authenticated;
revoke all on function public.inventory_low_stock(uuid, uuid) from public, anon, authenticated;

grant execute on function public.inventory_record_purchase(uuid, uuid, text, text, jsonb, uuid) to authenticated, service_role;
grant execute on function public.inventory_record_waste(uuid, uuid, uuid, bigint, text, text, uuid) to authenticated, service_role;
grant execute on function public.inventory_record_count(uuid, uuid, jsonb, uuid) to authenticated, service_role;
grant execute on function public.inventory_reverse_item(uuid, uuid, text, uuid) to authenticated, service_role;
grant execute on function public.inventory_set_consume(uuid, uuid, boolean) to authenticated, service_role;
grant execute on function public.inventory_set_levels(uuid, uuid, uuid, bigint, bigint) to authenticated, service_role;
grant execute on function public.inventory_stock(uuid, uuid) to authenticated, service_role;
grant execute on function public.inventory_low_stock(uuid, uuid) to authenticated, service_role;
