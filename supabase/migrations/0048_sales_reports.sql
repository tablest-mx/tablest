-- Reportes de ventas, Tarea 1: permiso `reports.view`, índices y las funciones de lectura
-- `sales_report` (una por sección con `p_kind`) y `sales_orders_page` (cuentas cobradas
-- paginadas por clave para el CSV).
--
-- Solo LEEN: no escriben nada ni toman candados. Todo el cálculo vive aquí (único punto de
-- verdad); la aplicación no consulta las tablas para sumar.
--
-- ---------------------------------------------------------------------------------------
-- Definiciones (spec 2026-11-19-reportes-de-ventas-design.md)
-- ---------------------------------------------------------------------------------------
--   * Venta del periodo: cuenta `closed` de la sucursal con `closed_at` en [p_from, p_to)
--     (límite superior EXCLUSIVO). `pay_order` escribe los pagos con la misma hora que el
--     cierre, así que "pagos del periodo" = pagos de las ventas del periodo.
--   * Reembolso del periodo: fila de `refunds` de la sucursal con `created_at` en [p_from,
--     p_to), sin importar cuándo fue la venta (devoluciones del periodo). Resta en su día.
--   * Cuentas canceladas: no cuentan (solo `cancelled_count`, por `cancelled_at`). Líneas
--     anuladas: no cuentan (productos y categorías solo suman líneas `active`).
--   * `gross_cents` = Σ líneas activas; `discount_cents` = promociones + descuento manual (lo
--     que ya guarda `orders`); `sales_cents` = Σ `orders.total_cents` = lo cobrado SIN propina
--     (= gross − discount); `net_sales_cents` = sales − reembolsos del periodo (solo importe,
--     sin propina). IVA incluido aparte (`tax_cents`; neto: − `refunds.tax_cents`). Propinas
--     aparte (`tips_cents`; netas: − propinas reembolsadas) y nunca son venta.
--   * Ticket promedio = sales / número de cuentas, mitades hacia arriba; 0 sin cuentas.
--   * Días: fecha local de la zona de la SUCURSAL (`branches.timezone`), nunca la del servidor
--     ni la del equipo. `daily` va del día local de p_from al de (p_to − 1 µs) y rellena con
--     ceros los días sin movimiento.
--   * Productos y categorías: por líneas activas (cantidad, `line_total_cents`, su parte de
--     descuentos e IVA). El nombre del producto es la copia de su línea más reciente del
--     periodo; la categoría es la ACTUAL del producto en el catálogo (las líneas no copian la
--     categoría). Los reembolsos son por monto, no por producto: aquí no se restan.
--   * Formas de pago: Σ `payments.amount_cents` (sin propina; el cambio en efectivo no cuenta)
--     menos reembolsos de esa forma. `collected_cents` = pagos + propinas − reembolsos −
--     propinas reembolsadas = lo que se movió por esa forma; cuadra con el esperado de los
--     cortes (`_shift_totals`): terminal/transferencia igual; efectivo sin fondo ni
--     movimientos. Con turnos que cruzan la frontera del periodo (p. ej. uno que cierra a las
--     00:30) la suma de cortes y la del periodo difieren por esas ventas: por diseño (la venta
--     es del día en que se cobró). Propinas: el corte congela por turno `max(propinas −
--     propinas reembolsadas, 0)`; el reporte resta todas las reembolsadas, así que si un turno
--     reembolsa propina sin tener propinas propias, Σ `shifts.tips_cents` queda arriba de
--     `net_tips_cents` por esa diferencia (el reporte es el neto real).
--   * Cortes (`shifts`): turnos `closed` de la sucursal con `closed_at` en el periodo; ventas,
--     propinas y reembolsos por forma de `_shift_totals` (la misma función del corte) y
--     esperado/contado/diferencia los CONGELADOS en `shifts` por `close_shift`.
--
-- ---------------------------------------------------------------------------------------
-- Acceso y errores (message exacto)
-- ---------------------------------------------------------------------------------------
--   forbidden (42501): sin membresía activa en p_org, sin `reports.view`, o sucursal que no es
--     de p_org (también nula o inexistente). Se comprueba ANTES que la entrada.
--   invalid (P0001): rango nulo, infinito, vacío o invertido (p_from >= p_to), de más de 400
--     días (p_to − p_from > 400 días); `p_kind` desconocido; en la página, `p_limit` fuera de
--     1..1000 o cursor a medias (uno nulo y el otro no).
-- `security definer`, `search_path = ''`, `stable`; `execute` solo para `authenticated`.
--
-- ---------------------------------------------------------------------------------------
-- Formas JSON exactas (importes en centavos enteros; instantes como timestamptz de jsonb)
-- ---------------------------------------------------------------------------------------
-- sales_report: SIEMPRE un objeto
--   {kind, timezone, from, to, ...} donde `kind` es el pedido, `timezone` la de la sucursal y
--   `from`/`to` los recibidos. Según `p_kind`:
--   summary:    + {orders_count, gross_cents, promotions_cents, manual_discount_cents,
--                  discount_cents, sales_cents, tax_cents, tips_cents, refunds_count,
--                  refunds_cents, refunds_tax_cents, refunds_tips_cents, net_sales_cents,
--                  net_tax_cents, net_tips_cents, average_ticket_cents, cancelled_count,
--                  by_kind: {dine_in: {orders_count, sales_cents},
--                            takeout: {orders_count, sales_cents}}}
--   daily:      + {rows: [{date: 'YYYY-MM-DD', orders_count, sales_cents, tax_cents,
--                  discount_cents, tips_cents, refunds_cents, refunds_tips_cents,
--                  net_sales_cents}]}  (un renglón por día local, en orden, sin huecos)
--   methods:    + {rows: [{method: 'cash'|'card'|'transfer', payments_count, sales_cents,
--                  tips_cents, refunds_count, refunds_cents, refunds_tips_cents,
--                  net_sales_cents, collected_cents}]}  (siempre las 3, en ese orden)
--   products:   + {rows: [{product_id, name, category_id, category_name, qty, orders_count,
--                  gross_cents, discount_cents, net_cents, tax_cents}]}
--                  (orden: net_cents desc, qty desc, name, product_id)
--   categories: + {rows: [{category_id, name, qty, products_count, gross_cents,
--                  discount_cents, net_cents, tax_cents}]}  (orden: net_cents desc, name, id)
--   staff:      + {rows: [{membership_id, display_name, role, opened_count,
--                  opened_sales_cents, closed_count, closed_sales_cents, closed_tips_cents}]}
--                  (quien abrió y quien cobró; orden: closed_sales desc, opened_sales desc,
--                  display_name, membership_id)
--   shifts:     + {rows: [{shift_id, opened_at, closed_at, opened_by, opened_by_name,
--                  closed_by, closed_by_name, opening_cash_cents, cash_in_cents,
--                  cash_out_cents, sales_count, refunds_count, tips_cents, note,
--                  methods: {cash|card|transfer: {sales_cents, tips_cents, refunds_cents,
--                  expected_cents, counted_cents, difference_cents}}}]}
--                  (orden: closed_at, shift_id; `refunds_cents` incluye propina, como en el
--                  corte)
--   refunds:    + {rows: [{refund_id, created_at, created_at_local, order_id, folio,
--                  order_closed_at, method, amount_cents, tip_cents, tax_cents, reason,
--                  created_by, created_by_name, authorized_by, authorized_by_name}]}
--                  (orden: created_at, refund_id; `created_at_local` 'YYYY-MM-DDTHH24:MI:SS')
-- sales_orders_page:
--   {timezone, from, to, rows: [...], next: {closed_at, id} | null}. Filas en orden
--   (closed_at, order_id), las que van DESPUÉS del cursor (p_after_closed_at, p_after_id);
--   `next` es el cursor de la última fila si la página vino llena (puede seguir una vacía).
--   Fila: {order_id, folio, closed_at, closed_at_local, kind, table_name, takeout_number,
--   customer_name, opened_by, opened_by_name, closed_by, closed_by_name, gross_cents,
--   promotions_cents, manual_discount_cents, discount_cents, total_cents, tax_cents,
--   subtotal_cents, tip_cents, cash_cents, card_cents, transfer_cents, payments_count,
--   refunds_count, refunded_cents, refunded_tip_cents}. Los reembolsos de la fila son los de
--   esa cuenta hechos ANTES de p_to (la cifra de un periodo pasado no cambia al consultar
--   después).

-- ---------------------------------------------------------------------------
-- Permiso
-- ---------------------------------------------------------------------------

insert into public.permissions (key) values ('reports.view');

-- `seed_role_permissions` (0042) da a dueño y gerente TODO permiso del catálogo (menos
-- `settings.manage` al gerente): los negocios nuevos reciben `reports.view` para ambos sin
-- cambiarla. Cajero, mesero y cocina no lo reciben (su siembra es una lista fija).
-- Relleno de los negocios que ya existen (dueño y gerente): una sola vez, aquí.
-- `tests/db/sales_reports.test.ts` ejecuta este bloque tal cual.
-- relleno:inicio
insert into public.role_permissions (org_id, role, permission_key)
select o.id, g.role, 'reports.view'
  from public.orgs o
 cross join (values ('owner'::public.member_role), ('manager'::public.member_role)) as g (role)
on conflict do nothing;
-- relleno:fin

-- ---------------------------------------------------------------------------
-- Índices
-- ---------------------------------------------------------------------------

-- Ventas por sucursal y hora de cobro; `id` al final sirve a la paginación por clave.
create index orders_org_branch_closed_idx
  on public.orders (org_id, branch_id, closed_at, id) where status = 'closed';
create index refunds_org_branch_created_idx
  on public.refunds (org_id, branch_id, created_at);
create index shifts_org_branch_closed_idx
  on public.shifts (org_id, branch_id, closed_at) where status = 'closed';

-- ---------------------------------------------------------------------------
-- _sales_report_check (interna)
-- ---------------------------------------------------------------------------

-- Acceso y rango comunes; devuelve la zona horaria de la sucursal. Orden: membresía activa
-- (forbidden), `reports.view` (forbidden), sucursal del negocio (forbidden), rango (invalid).
create function public._sales_report_check(p_org uuid, p_branch uuid, p_from timestamptz, p_to timestamptz)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'reports.view') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_from is null or p_to is null
     or not isfinite(p_from) or not isfinite(p_to)
     or p_from >= p_to
     or (p_to - p_from) > interval '400 days' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  select b.timezone into v_tz
    from public.branches b
   where b.org_id = p_org and b.id = p_branch;
  return v_tz;
end;
$$;

revoke all on function public._sales_report_check(uuid, uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public._sales_report_check(uuid, uuid, timestamptz, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- sales_report
-- ---------------------------------------------------------------------------

create function public.sales_report(
  p_org uuid,
  p_branch uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_kind text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz   text;
  v_body jsonb;
begin
  v_tz := public._sales_report_check(p_org, p_branch, p_from, p_to);
  if p_kind is null
     or p_kind not in ('summary', 'daily', 'methods', 'products', 'categories', 'staff', 'shifts', 'refunds') then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  if p_kind = 'summary' then
    with s as (
      select o.id, o.kind, o.gross_cents, o.discount_cents, o.total_cents, o.tax_cents, o.tip_cents
        from public.orders o
       where o.org_id = p_org and o.branch_id = p_branch and o.status = 'closed'
         and o.closed_at >= p_from and o.closed_at < p_to
    ),
    t as (
      select count(*)::bigint                                                 as n,
             coalesce(sum(s.gross_cents), 0)::bigint                          as gross,
             coalesce(sum(s.discount_cents), 0)::bigint                       as discount,
             coalesce(sum(s.total_cents), 0)::bigint                          as sales,
             coalesce(sum(s.tax_cents), 0)::bigint                            as tax,
             coalesce(sum(s.tip_cents), 0)::bigint                            as tips,
             count(*) filter (where s.kind = 'dine_in')::bigint               as dine_n,
             coalesce(sum(s.total_cents) filter (where s.kind = 'dine_in'), 0)::bigint as dine_sales,
             count(*) filter (where s.kind = 'takeout')::bigint               as take_n,
             coalesce(sum(s.total_cents) filter (where s.kind = 'takeout'), 0)::bigint as take_sales
        from s
    ),
    adj as (
      select coalesce(sum(x.amount_cents) filter (where x.kind = 'promotion'), 0)::bigint as promos,
             coalesce(sum(x.amount_cents) filter (where x.kind = 'discount'), 0)::bigint  as manual
        from public.order_adjustments x
        join s on s.id = x.order_id
       where x.org_id = p_org
    ),
    r as (
      select count(*)::bigint                         as n,
             coalesce(sum(x.amount_cents), 0)::bigint as amount,
             coalesce(sum(x.tax_cents), 0)::bigint    as tax,
             coalesce(sum(x.tip_cents), 0)::bigint    as tips
        from public.refunds x
       where x.org_id = p_org and x.branch_id = p_branch
         and x.created_at >= p_from and x.created_at < p_to
    ),
    c as (
      select count(*)::bigint as n
        from public.orders o
       where o.org_id = p_org and o.branch_id = p_branch and o.status = 'cancelled'
         and o.cancelled_at >= p_from and o.cancelled_at < p_to
    )
    select jsonb_build_object(
             'orders_count', t.n,
             'gross_cents', t.gross,
             'promotions_cents', adj.promos,
             'manual_discount_cents', adj.manual,
             'discount_cents', t.discount,
             'sales_cents', t.sales,
             'tax_cents', t.tax,
             'tips_cents', t.tips,
             'refunds_count', r.n,
             'refunds_cents', r.amount,
             'refunds_tax_cents', r.tax,
             'refunds_tips_cents', r.tips,
             'net_sales_cents', t.sales - r.amount,
             'net_tax_cents', t.tax - r.tax,
             'net_tips_cents', t.tips - r.tips,
             'average_ticket_cents', case when t.n = 0 then 0 else (t.sales + t.n / 2) / t.n end,
             'cancelled_count', c.n,
             'by_kind', jsonb_build_object(
               'dine_in', jsonb_build_object('orders_count', t.dine_n, 'sales_cents', t.dine_sales),
               'takeout', jsonb_build_object('orders_count', t.take_n, 'sales_cents', t.take_sales)
             )
           )
      into v_body
      from t cross join adj cross join r cross join c;

  elsif p_kind = 'daily' then
    with days as (
      select g::date as day
        from generate_series((p_from at time zone v_tz)::date::timestamp,
                             ((p_to - interval '1 microsecond') at time zone v_tz)::date::timestamp,
                             interval '1 day') as g
    ),
    s as (
      select (o.closed_at at time zone v_tz)::date      as day,
             count(*)::bigint                            as n,
             sum(o.total_cents)::bigint                  as sales,
             sum(o.tax_cents)::bigint                    as tax,
             sum(o.discount_cents)::bigint               as discount,
             sum(o.tip_cents)::bigint                    as tips
        from public.orders o
       where o.org_id = p_org and o.branch_id = p_branch and o.status = 'closed'
         and o.closed_at >= p_from and o.closed_at < p_to
       group by 1
    ),
    r as (
      select (x.created_at at time zone v_tz)::date as day,
             sum(x.amount_cents)::bigint             as amount,
             sum(x.tip_cents)::bigint                as tips
        from public.refunds x
       where x.org_id = p_org and x.branch_id = p_branch
         and x.created_at >= p_from and x.created_at < p_to
       group by 1
    )
    select jsonb_build_object('rows', coalesce(jsonb_agg(jsonb_build_object(
             'date', to_char(days.day, 'YYYY-MM-DD'),
             'orders_count', coalesce(s.n, 0),
             'sales_cents', coalesce(s.sales, 0),
             'tax_cents', coalesce(s.tax, 0),
             'discount_cents', coalesce(s.discount, 0),
             'tips_cents', coalesce(s.tips, 0),
             'refunds_cents', coalesce(r.amount, 0),
             'refunds_tips_cents', coalesce(r.tips, 0),
             'net_sales_cents', coalesce(s.sales, 0) - coalesce(r.amount, 0)
           ) order by days.day), '[]'::jsonb))
      into v_body
      from days
      left join s on s.day = days.day
      left join r on r.day = days.day;

  elsif p_kind = 'methods' then
    with s as (
      select o.id
        from public.orders o
       where o.org_id = p_org and o.branch_id = p_branch and o.status = 'closed'
         and o.closed_at >= p_from and o.closed_at < p_to
    ),
    p as (
      select x.method,
             count(*)::bigint              as n,
             sum(x.amount_cents)::bigint   as sales,
             sum(x.tip_cents)::bigint      as tips
        from public.payments x
        join s on s.id = x.order_id
       where x.org_id = p_org
       group by x.method
    ),
    r as (
      select x.method,
             count(*)::bigint             as n,
             sum(x.amount_cents)::bigint  as amount,
             sum(x.tip_cents)::bigint     as tips
        from public.refunds x
       where x.org_id = p_org and x.branch_id = p_branch
         and x.created_at >= p_from and x.created_at < p_to
       group by x.method
    )
    select jsonb_build_object('rows', jsonb_agg(jsonb_build_object(
             'method', k.method,
             'payments_count', coalesce(p.n, 0),
             'sales_cents', coalesce(p.sales, 0),
             'tips_cents', coalesce(p.tips, 0),
             'refunds_count', coalesce(r.n, 0),
             'refunds_cents', coalesce(r.amount, 0),
             'refunds_tips_cents', coalesce(r.tips, 0),
             'net_sales_cents', coalesce(p.sales, 0) - coalesce(r.amount, 0),
             'collected_cents', coalesce(p.sales, 0) + coalesce(p.tips, 0)
                                - coalesce(r.amount, 0) - coalesce(r.tips, 0)
           ) order by k.ord))
      into v_body
      from (values ('cash', 1), ('card', 2), ('transfer', 3)) as k (method, ord)
      left join p on p.method = k.method
      left join r on r.method = k.method;

  elsif p_kind in ('products', 'categories') then
    with s as (
      select o.id
        from public.orders o
       where o.org_id = p_org and o.branch_id = p_branch and o.status = 'closed'
         and o.closed_at >= p_from and o.closed_at < p_to
    ),
    g as (
      select i.product_id,
             (array_agg(i.name_snapshot order by i.created_at desc, i.id desc))[1] as name,
             sum(i.qty)::bigint                as qty,
             count(distinct i.order_id)::bigint as orders_n,
             sum(i.line_total_cents)::bigint   as gross,
             sum(i.discount_cents)::bigint     as discount,
             sum(i.tax_cents)::bigint          as tax
        from public.order_items i
        join s on s.id = i.order_id
       where i.org_id = p_org and i.status = 'active'
       group by i.product_id
    ),
    gp as (
      select g.*, pr.category_id, c.name as category_name
        from g
        left join public.products pr on pr.org_id = p_org and pr.id = g.product_id
        left join public.categories c on c.org_id = p_org and c.id = pr.category_id
    )
    select case when p_kind = 'products' then
             (select jsonb_build_object('rows', coalesce(jsonb_agg(jsonb_build_object(
                        'product_id', gp.product_id,
                        'name', gp.name,
                        'category_id', gp.category_id,
                        'category_name', gp.category_name,
                        'qty', gp.qty,
                        'orders_count', gp.orders_n,
                        'gross_cents', gp.gross,
                        'discount_cents', gp.discount,
                        'net_cents', gp.gross - gp.discount,
                        'tax_cents', gp.tax
                      ) order by gp.gross - gp.discount desc, gp.qty desc, gp.name, gp.product_id), '[]'::jsonb))
                from gp)
           else
             (select jsonb_build_object('rows', coalesce(jsonb_agg(jsonb_build_object(
                        'category_id', x.category_id,
                        'name', x.name,
                        'qty', x.qty,
                        'products_count', x.products_n,
                        'gross_cents', x.gross,
                        'discount_cents', x.discount,
                        'net_cents', x.gross - x.discount,
                        'tax_cents', x.tax
                      ) order by x.gross - x.discount desc, x.name, x.category_id), '[]'::jsonb))
                from (
                  select gp.category_id,
                         min(gp.category_name)      as name,
                         sum(gp.qty)::bigint        as qty,
                         count(*)::bigint           as products_n,
                         sum(gp.gross)::bigint      as gross,
                         sum(gp.discount)::bigint   as discount,
                         sum(gp.tax)::bigint        as tax
                    from gp
                   group by gp.category_id
                ) x)
           end
      into v_body;

  elsif p_kind = 'staff' then
    with s as (
      select o.opened_by, o.closed_by, o.total_cents, o.tip_cents
        from public.orders o
       where o.org_id = p_org and o.branch_id = p_branch and o.status = 'closed'
         and o.closed_at >= p_from and o.closed_at < p_to
    ),
    op as (
      select s.opened_by as m, count(*)::bigint as n, sum(s.total_cents)::bigint as sales
        from s group by s.opened_by
    ),
    cl as (
      select s.closed_by as m, count(*)::bigint as n, sum(s.total_cents)::bigint as sales,
             sum(s.tip_cents)::bigint as tips
        from s group by s.closed_by
    ),
    ids as (
      select op.m from op union select cl.m from cl
    )
    select jsonb_build_object('rows', coalesce(jsonb_agg(jsonb_build_object(
             'membership_id', ids.m,
             'display_name', mb.display_name,
             'role', mb.role,
             'opened_count', coalesce(op.n, 0),
             'opened_sales_cents', coalesce(op.sales, 0),
             'closed_count', coalesce(cl.n, 0),
             'closed_sales_cents', coalesce(cl.sales, 0),
             'closed_tips_cents', coalesce(cl.tips, 0)
           ) order by coalesce(cl.sales, 0) desc, coalesce(op.sales, 0) desc, mb.display_name, ids.m), '[]'::jsonb))
      into v_body
      from ids
      left join op on op.m = ids.m
      left join cl on cl.m = ids.m
      left join public.memberships mb on mb.org_id = p_org and mb.id = ids.m;

  elsif p_kind = 'shifts' then
    select jsonb_build_object('rows', coalesce(jsonb_agg(jsonb_build_object(
             'shift_id', sh.id,
             'opened_at', sh.opened_at,
             'closed_at', sh.closed_at,
             'opened_by', sh.opened_by,
             'opened_by_name', mo.display_name,
             'closed_by', sh.closed_by,
             'closed_by_name', mc.display_name,
             'opening_cash_cents', sh.opening_cash_cents,
             'cash_in_cents', tt.t -> 'cash_in_cents',
             'cash_out_cents', tt.t -> 'cash_out_cents',
             'sales_count', tt.t -> 'sales_count',
             'refunds_count', tt.t -> 'refunds_count',
             'tips_cents', sh.tips_cents,
             'note', sh.note,
             'methods', jsonb_build_object(
               'cash', ((tt.t #> '{methods,cash}') - 'expected_cents') || jsonb_build_object(
                 'expected_cents', sh.expected_cash_cents,
                 'counted_cents', sh.counted_cash_cents,
                 'difference_cents', sh.difference_cents),
               'card', ((tt.t #> '{methods,card}') - 'expected_cents') || jsonb_build_object(
                 'expected_cents', sh.expected_card_cents,
                 'counted_cents', sh.counted_card_cents,
                 'difference_cents', sh.difference_card_cents),
               'transfer', ((tt.t #> '{methods,transfer}') - 'expected_cents') || jsonb_build_object(
                 'expected_cents', sh.expected_transfer_cents,
                 'counted_cents', sh.counted_transfer_cents,
                 'difference_cents', sh.difference_transfer_cents)
             )
           ) order by sh.closed_at, sh.id), '[]'::jsonb))
      into v_body
      from public.shifts sh
      cross join lateral (select public._shift_totals(p_org, sh.id) as t) tt
      left join public.memberships mo on mo.org_id = p_org and mo.id = sh.opened_by
      left join public.memberships mc on mc.org_id = p_org and mc.id = sh.closed_by
     where sh.org_id = p_org and sh.branch_id = p_branch and sh.status = 'closed'
       and sh.closed_at >= p_from and sh.closed_at < p_to;

  else -- refunds
    select jsonb_build_object('rows', coalesce(jsonb_agg(jsonb_build_object(
             'refund_id', x.id,
             'created_at', x.created_at,
             'created_at_local', to_char(x.created_at at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI:SS'),
             'order_id', x.order_id,
             'folio', o.folio,
             'order_closed_at', o.closed_at,
             'method', x.method,
             'amount_cents', x.amount_cents,
             'tip_cents', x.tip_cents,
             'tax_cents', x.tax_cents,
             'reason', x.reason,
             'created_by', x.created_by,
             'created_by_name', mcr.display_name,
             'authorized_by', x.authorized_by,
             'authorized_by_name', mau.display_name
           ) order by x.created_at, x.id), '[]'::jsonb))
      into v_body
      from public.refunds x
      join public.orders o on o.org_id = x.org_id and o.id = x.order_id
      left join public.memberships mcr on mcr.org_id = p_org and mcr.id = x.created_by
      left join public.memberships mau on mau.org_id = p_org and mau.id = x.authorized_by
     where x.org_id = p_org and x.branch_id = p_branch
       and x.created_at >= p_from and x.created_at < p_to;
  end if;

  return jsonb_build_object('kind', p_kind, 'timezone', v_tz, 'from', p_from, 'to', p_to) || v_body;
end;
$$;

revoke all on function public.sales_report(uuid, uuid, timestamptz, timestamptz, text) from public, anon, authenticated;
grant execute on function public.sales_report(uuid, uuid, timestamptz, timestamptz, text) to authenticated;

-- ---------------------------------------------------------------------------
-- sales_orders_page
-- ---------------------------------------------------------------------------

create function public.sales_orders_page(
  p_org uuid,
  p_branch uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_after_closed_at timestamptz,
  p_after_id uuid,
  p_limit integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz   text;
  v_rows jsonb;
  v_n    integer;
  v_last_at timestamptz;
  v_last_id uuid;
begin
  v_tz := public._sales_report_check(p_org, p_branch, p_from, p_to);
  if p_limit is null or p_limit not between 1 and 1000
     or (p_after_closed_at is null) <> (p_after_id is null)
     or (p_after_closed_at is not null and not isfinite(p_after_closed_at)) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  with pg as (
    select o.*
      from public.orders o
     where o.org_id = p_org and o.branch_id = p_branch and o.status = 'closed'
       and o.closed_at >= p_from and o.closed_at < p_to
       and (p_after_closed_at is null or (o.closed_at, o.id) > (p_after_closed_at, p_after_id))
     order by o.closed_at, o.id
     limit p_limit
  ),
  rows as (
    select pg.closed_at, pg.id, jsonb_build_object(
             'order_id', pg.id,
             'folio', pg.folio,
             'closed_at', pg.closed_at,
             'closed_at_local', to_char(pg.closed_at at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI:SS'),
             'kind', pg.kind,
             'table_name', t.name,
             'takeout_number', pg.takeout_number,
             'customer_name', pg.customer_name,
             'opened_by', pg.opened_by,
             'opened_by_name', mo.display_name,
             'closed_by', pg.closed_by,
             'closed_by_name', mc.display_name,
             'gross_cents', pg.gross_cents,
             'promotions_cents', adj.promos,
             'manual_discount_cents', adj.manual,
             'discount_cents', pg.discount_cents,
             'total_cents', pg.total_cents,
             'tax_cents', pg.tax_cents,
             'subtotal_cents', pg.subtotal_cents,
             'tip_cents', pg.tip_cents,
             'cash_cents', pay.cash,
             'card_cents', pay.card,
             'transfer_cents', pay.transfer,
             'payments_count', pay.n,
             'refunds_count', ref.n,
             'refunded_cents', ref.amount,
             'refunded_tip_cents', ref.tips
           ) as j
      from pg
      left join public.dining_tables t on t.org_id = p_org and t.id = pg.table_id
      left join public.memberships mo on mo.org_id = p_org and mo.id = pg.opened_by
      left join public.memberships mc on mc.org_id = p_org and mc.id = pg.closed_by
      cross join lateral (
        select coalesce(sum(x.amount_cents) filter (where x.kind = 'promotion'), 0)::bigint as promos,
               coalesce(sum(x.amount_cents) filter (where x.kind = 'discount'), 0)::bigint  as manual
          from public.order_adjustments x
         where x.org_id = p_org and x.order_id = pg.id
      ) adj
      cross join lateral (
        select count(*)::bigint as n,
               coalesce(sum(x.amount_cents) filter (where x.method = 'cash'), 0)::bigint     as cash,
               coalesce(sum(x.amount_cents) filter (where x.method = 'card'), 0)::bigint     as card,
               coalesce(sum(x.amount_cents) filter (where x.method = 'transfer'), 0)::bigint as transfer
          from public.payments x
         where x.org_id = p_org and x.order_id = pg.id
      ) pay
      cross join lateral (
        select count(*)::bigint as n,
               coalesce(sum(x.amount_cents), 0)::bigint as amount,
               coalesce(sum(x.tip_cents), 0)::bigint    as tips
          from public.refunds x
         where x.org_id = p_org and x.order_id = pg.id and x.created_at < p_to
      ) ref
  )
  select coalesce(jsonb_agg(rows.j order by rows.closed_at, rows.id), '[]'::jsonb),
         count(*)::integer,
         (array_agg(rows.closed_at order by rows.closed_at desc, rows.id desc))[1],
         (array_agg(rows.id order by rows.closed_at desc, rows.id desc))[1]
    into v_rows, v_n, v_last_at, v_last_id
    from rows;

  return jsonb_build_object(
    'timezone', v_tz,
    'from', p_from,
    'to', p_to,
    'rows', v_rows,
    'next', case when v_n = p_limit then jsonb_build_object('closed_at', v_last_at, 'id', v_last_id) end
  );
end;
$$;

revoke all on function public.sales_orders_page(uuid, uuid, timestamptz, timestamptz, timestamptz, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.sales_orders_page(uuid, uuid, timestamptz, timestamptz, timestamptz, uuid, integer)
  to authenticated;
