-- Reportes (ajustes de navegación): la serie de IVA de la gráfica usaba el IVA bruto del día y la
-- tarjeta el IVA neto (descontando reembolsos), así que no coincidían en un periodo con reembolsos.
-- `sales_report` con `p_kind = 'daily'` agrega a cada día `refunds_tax_cents` (IVA reembolsado ese
-- día local) y `net_tax_cents` (IVA del día menos el reembolsado), con la misma regla que el resumen
-- (`net_tax_cents = tax_cents - refunds_tax_cents`, reembolsos en el día en que se hicieron). Solo se
-- AGREGAN llaves: las de siempre no cambian (compatibilidad con el CSV y con quien ya las lee). El
-- resto de la función es la de 0050 tal cual: security definer, search_path vacío, la comprobación
-- de permiso y sucursal de `_sales_report_check` (0049) y los mismos grants mínimos. Sin tablas
-- nuevas, así que no hay llaves foráneas que agregar.
create or replace function public.sales_report(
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
             sum(x.tax_cents)::bigint                as tax,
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
             'refunds_tax_cents', coalesce(r.tax, 0),
             'refunds_tips_cents', coalesce(r.tips, 0),
             'net_sales_cents', coalesce(s.sales, 0) - coalesce(r.amount, 0),
             'net_tax_cents', coalesce(s.tax, 0) - coalesce(r.tax, 0)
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
             'order_closed_at_local', to_char(o.closed_at at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI:SS'),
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
