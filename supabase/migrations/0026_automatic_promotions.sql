-- Bloque 3B, Tarea 4: promociones automáticas calculadas EN LA BASE y `remove_promotion`.
-- Además incorpora los arreglos de la revisión de la Tarea 3 (0025) al descuento manual,
-- porque esta migración reescribe `_recalc_order` y `apply_discount`.
--
-- ---------------------------------------------------------------------------------------
-- Promociones (especificación del Bloque 3B, sección 2.2)
-- ---------------------------------------------------------------------------------------
-- `_recalc_order` (misma firma y mismo retorno) borra las filas `promotion` de la cuenta,
-- evalúa las promociones del catálogo y escribe una fila por promoción APLICADA (con el
-- nombre copiado y el importe descontado, siempre mayor que 0). Como todas las funciones
-- que cambian una cuenta la llaman, la promoción aparece y desaparece sola.
--
--   * Vigencia POR LÍNEA: el momento en que se agregó la línea (`order_items.created_at`,
--     inmutable) llevado a la zona horaria de la sucursal de la cuenta (`branches.timezone`)
--     debe caer en los días de la promoción (ISO, 1 = lunes), en su horario (`time_from`
--     inclusive, `time_to` exclusivo) y en sus fechas (ambas inclusivas). El resultado no
--     depende de la hora a la que se cobra ni de la zona horaria del servidor.
--   * Qué línea califica: su producto es objetivo de la promoción y, si el objetivo trae
--     sección, la línea tiene una opción cuya opción de catálogo pertenece a esa sección.
--     No participan las promociones inactivas ni las que tienen fila `promotion_removed` en
--     la cuenta.
--   * Precio promocionable de una pieza: el precio base de la línea más sus opciones de
--     grupos obligatorios (`min_select >= 1` en el catálogo vigente; el importe es el
--     copiado en la línea). Los extras opcionales (guisado extra, complementos) se cobran
--     siempre completos. Cada línea aporta `qty` piezas. Como ese precio nunca supera el
--     precio de la pieza, el descuento de una línea nunca supera su importe.
--   * Cálculo (`_promotion_eval`): las piezas se ordenan de mayor a menor precio
--     promocionable (empate por `created_at, id` de la línea) y se agrupan de corrido.
--     `x_for_y`: en cada grupo completo de `buy_qty`, las `buy_qty − pay_qty` más baratas
--     son gratis. `n_for_price`: cada grupo completo de `qty` cuesta `price_cents`; su
--     descuento es `max(0, suma − price_cents)` (nunca sube el precio), repartido entre sus
--     piezas con `_prorate`. Las piezas que no completan grupo pagan normal.
--   * Una pieza recibe como máximo UNA promoción. Las promociones se aplican por `priority`
--     descendente; a igual prioridad, primero la que por sí sola da más descuento sobre las
--     piezas todavía disponibles; empate final por `id`. Una promoción consume las piezas de
--     los grupos en los que descontó algo (un grupo que no descuenta nada, por ejemplo un
--     `n_for_price` más caro que sus piezas, las deja libres para la siguiente).
--     `combinable` no se usa. El descuento manual sí se suma siempre a las promociones.
--   * `promotion_id` es referencia histórica sin clave foránea: borrar una promoción del
--     catálogo no toca las cuentas; una cuenta abierta la pierde en su siguiente cambio.
--
-- ---------------------------------------------------------------------------------------
-- Descuento manual: arreglos de la revisión de la Tarea 3
-- ---------------------------------------------------------------------------------------
--   1. TOPE AUTORIZADO (`order_adjustments.cap_cents`). Un descuento autorizado con
--      comprobante de gerente guarda el importe que el gerente vio. `_recalc_order` usa
--      `least(calculado, tope)`: si después se agregan líneas (o se quita una promoción y
--      sube la base), un PORCENTAJE no descuenta más de lo autorizado; el excedente exige
--      otro comprobante (aplicar de nuevo). Si la base baja, manda el cálculo. Con permiso
--      propio (`discount.apply`) no hay tope y el porcentaje sigue a la cuenta. En un monto
--      fijo el tope es el propio monto (no cambia nada).
--   2. Un descuento cuyo importe efectivo es 0 (porcentaje que redondea a $0.00, o base 0)
--      es `invalid` al aplicarlo, antes de canjear el comprobante: no se gasta.
--   3. BASE 0 al recalcular (se quitaron o anularon todas las líneas, o se canceló la
--      cuenta): el descuento YA NO se borra. `_recalc_order` nunca borra la fila `discount`:
--      la deja con `amount_cents = 0` y conserva lo pedido, el motivo, el autor, el
--      autorizador y el tope. Consecuencias exactas, todas con prueba:
--        * una cuenta cancelada conserva el rastro de su descuento (fila con importe 0; las
--          líneas anuladas conservan el `discount_cents` que tenían);
--        * si la cuenta vuelve a tener líneas, el descuento sigue vigente y se recalcula
--          (porcentaje sobre la base nueva, o monto fijo, siempre hasta el tope);
--        * la fila solo desaparece con `remove_discount` o al reemplazarla `apply_discount`.
--
-- Bloqueo: `remove_promotion`, como las funciones de la 0025, toma turno `for share` y
-- después cuenta `for update` (`_lock_open_order`). Ese orden vale para las funciones del
-- 3B; las del 3A (`add_item`, `update_item`, `remove_item`, `send_to_kitchen`, `void_item`,
-- `cancel_order`) siguen tomando solo la cuenta (pendiente en docs/PRE_PRODUCCION.md). No
-- hay ciclo posible: ninguna toma la cuenta y después pide el turno.
--
-- Errores (message exacto, ninguno nuevo): forbidden (42501); invalid, not_found, stale,
-- conflict, no_open_shift (P0001).

-- ---------------------------------------------------------------------------
-- order_adjustments.cap_cents: el tope que autorizó el gerente
-- ---------------------------------------------------------------------------

alter table public.order_adjustments
  add column cap_cents integer check (cap_cents >= 0);

-- Relleno de los descuentos ya autorizados con comprobante: lo mejor que se sabe de lo que
-- vio el gerente es el importe guardado. Las filas de cuentas canceladas son inmutables: el
-- disparador se desactiva solo durante este relleno, dentro de la transacción de la migración.
alter table public.order_adjustments disable trigger order_adjustments_guard;
update public.order_adjustments
   set cap_cents = amount_cents
 where kind = 'discount' and authorized_by is not null;
alter table public.order_adjustments enable trigger order_adjustments_guard;

-- Solo un descuento lleva tope, y lo lleva exactamente cuando lo autorizó un comprobante.
alter table public.order_adjustments
  add constraint order_adjustments_cap_ck check (
    case when kind = 'discount'
         then (cap_cents is null) = (authorized_by is null)
         else cap_cents is null
    end
  );

-- Igual que en la 0025, más `cap_cents` entre las columnas que no cambian: con la cuenta
-- abierta lo único que cambia de una fila es `amount_cents`.
create or replace function public.order_adjustments_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
    select o.status into v_status
      from public.orders o where o.org_id = old.org_id and o.id = old.order_id;
    if v_status is distinct from 'open' then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    select o.status into v_status
      from public.orders o where o.org_id = new.org_id and o.id = new.order_id
       for share;
    -- Cuenta inexistente: la rechaza la clave foránea.
    if found and v_status <> 'open' then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    return new;
  end if;

  -- UPDATE
  select o.status into v_status
    from public.orders o where o.org_id = old.org_id and o.id = old.order_id;
  if v_status is distinct from 'open' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if new.id <> old.id
     or new.org_id <> old.org_id
     or new.order_id <> old.order_id
     or new.kind <> old.kind
     or new.promotion_id is distinct from old.promotion_id
     or new.name_snapshot is distinct from old.name_snapshot
     or new.percent_bps is distinct from old.percent_bps
     or new.value_cents is distinct from old.value_cents
     or new.cap_cents is distinct from old.cap_cents
     or new.reason is distinct from old.reason
     or new.created_by is distinct from old.created_by
     or new.authorized_by is distinct from old.authorized_by
     or new.created_at <> old.created_at then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Funciones internas (sin `execute` para anon ni authenticated)
-- ---------------------------------------------------------------------------

-- Evalúa UNA promoción sobre las piezas disponibles. Las líneas llegan en su orden
-- (`created_at, id`): `p_units[i]` es el precio promocionable de una pieza de la línea i y
-- `p_avail[i]` cuántas piezas suyas puede usar esta promoción (0 si la línea no califica,
-- no está vigente o ya se le consumieron). Devuelve, por línea, `o_parts` (centavos que
-- descuenta) y `o_used` (piezas que consume: las de los grupos que descontaron algo).
--   * Piezas ordenadas de mayor a menor precio, empate por posición de la línea; grupos de
--     corrido de `buy_qty` (x_for_y) o `qty` (n_for_price); solo grupos completos.
--   * x_for_y: gratis las posiciones `pay_qty .. buy_qty − 1` de cada grupo (las más baratas).
--   * n_for_price: `max(0, suma del grupo − p_price)` repartido con `_prorate` según el
--     precio de cada pieza (ninguna pieza recibe más descuento que su precio).
-- Pura (no lee tablas): los mismos argumentos dan siempre lo mismo.
create function public._promotion_eval(
  p_kind  text,
  p_buy   integer,
  p_pay   integer,
  p_qty   integer,
  p_price integer,
  p_units bigint[],
  p_avail integer[],
  out o_parts bigint[],
  out o_used  integer[]
)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_n integer;
begin
  v_n := case p_kind when 'x_for_y' then p_buy when 'n_for_price' then p_qty end;
  if v_n is null or v_n < 1
     or (p_kind = 'x_for_y' and (p_pay is null or p_pay < 0 or p_pay > v_n))
     or (p_kind = 'n_for_price' and (p_price is null or p_price < 0))
     or p_units is null or p_avail is null
     or cardinality(p_units) <> cardinality(p_avail)
     or exists (select 1 from unnest(p_units) u where u is null or u < 0)
     or exists (select 1 from unnest(p_avail) v where v is null or v < 0) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  with pieces as (
    select u.ord, u.unit,
           row_number() over (order by u.unit desc, u.ord) as rn,
           count(*) over () as total
      from unnest(p_units, p_avail) with ordinality as u(unit, avail, ord)
     cross join lateral generate_series(1, u.avail) as g
  ),
  grouped as (
    select x.ord, x.unit, x.rn,
           (x.rn - 1) / v_n as grp,
           (x.rn - 1) % v_n as pos
      from pieces x
     where (x.rn - 1) / v_n < x.total / v_n
  ),
  piece_disc as (
    select f.ord, f.grp,
           case when f.pos >= p_pay then f.unit else 0::bigint end as d
      from grouped f
     where p_kind = 'x_for_y'
    union all
    select s.ord, g.grp, s.d
      from (
        select f.grp,
               array_agg(f.ord order by f.rn) as ords,
               public._prorate(
                 greatest(sum(f.unit) - p_price, 0)::bigint,
                 array_agg(f.unit order by f.rn)
               ) as parts
          from grouped f
         where p_kind = 'n_for_price'
         group by f.grp
      ) g
     cross join lateral unnest(g.ords, g.parts) as s(ord, d)
  ),
  marked as (
    select d.ord, d.d, sum(d.d) over (partition by d.grp) as group_disc
      from piece_disc d
  ),
  per_line as (
    select m.ord,
           sum(m.d) filter (where m.group_disc > 0) as d,
           count(*) filter (where m.group_disc > 0) as used
      from marked m
     group by m.ord
  )
  select coalesce(array_agg(coalesce(t.d, 0)::bigint order by u.ord), '{}'::bigint[]),
         coalesce(array_agg(coalesce(t.used, 0)::integer order by u.ord), '{}'::integer[])
    into o_parts, o_used
    from unnest(p_units) with ordinality as u(unit, ord)
    left join per_line t on t.ord = u.ord;
end;
$$;

-- Recalcula TODO el dinero de la cuenta desde sus líneas activas y sube la versión a
-- `p_version`. El llamador ya bloqueó la cuenta. Misma firma y mismo retorno que en la
-- 0025: {subtotal_cents, tax_cents, total_cents, gross_cents, discount_cents}. `invalid` si
-- algo no cabe en un entero. Las líneas van ordenadas por `created_at, id` (los empates de
-- los repartos y de las piezas se deciden por esa posición). Pasos (spec 1.3):
--   1. `gross_cents` = Σ `line_total_cents` de las líneas activas.
--   2. Promociones (cabecera): se borran las filas `promotion`, se evalúa y se inserta una
--      por promoción aplicada; cada una asigna su importe a las líneas que lo generaron.
--   3. Descuento manual sobre `gross − promociones`: porcentaje con mitades hacia arriba o
--      monto fijo topado a la base; después `least(calculado, tope)` si lo autorizó un
--      comprobante. Se reparte en proporción a `line_total − promociones` de cada línea. La
--      fila `discount` NUNCA se borra aquí: con base 0 queda con importe 0.
--   4. Por línea: `discount_cents` = promociones + manual; `tax_cents` sobre el neto.
--   5. Totales de la cuenta.
create or replace function public._recalc_order(p_org uuid, p_order uuid, p_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz           text;
  v_ids          uuid[];
  v_products     uuid[];
  v_local        timestamp[];
  v_totals       bigint[];
  v_units        bigint[];
  v_avail        integer[];
  v_n            integer;
  v_gross        bigint;
  v_elig         jsonb;
  v_done         uuid[] := '{}'::uuid[];
  v_pick         record;
  v_promos       bigint := 0;
  v_promo_parts  bigint[];
  v_weights      bigint[];
  v_base         bigint;
  v_d            record;
  v_manual       bigint := 0;
  v_manual_parts bigint[];
  v_discount     bigint;
  v_total        bigint;
  v_tax          bigint;
begin
  -- Zona horaria de la sucursal de la cuenta: con ella se decide la vigencia de cada línea.
  select b.timezone into v_tz
    from public.orders o
    join public.branches b on b.org_id = o.org_id and b.id = o.branch_id
   where o.org_id = p_org and o.id = p_order;

  -- 1. Líneas activas, en orden: importe, piezas, precio promocionable de la pieza (base
  --    más opciones de grupos obligatorios) y hora local en que se agregó.
  select coalesce(array_agg(l.id order by l.created_at, l.id), '{}'::uuid[]),
         coalesce(array_agg(l.product_id order by l.created_at, l.id), '{}'::uuid[]),
         coalesce(array_agg((l.created_at at time zone v_tz) order by l.created_at, l.id), '{}'::timestamp[]),
         coalesce(array_agg(l.line_total_cents::bigint order by l.created_at, l.id), '{}'::bigint[]),
         coalesce(array_agg(l.unit order by l.created_at, l.id), '{}'::bigint[]),
         coalesce(array_agg(l.qty order by l.created_at, l.id), '{}'::integer[]),
         count(*)::integer,
         coalesce(sum(l.line_total_cents), 0)
    into v_ids, v_products, v_local, v_totals, v_units, v_avail, v_n, v_gross
    from (
      select i.id, i.product_id, i.created_at, i.line_total_cents, i.qty,
             i.base_price_cents::bigint + coalesce((
               select sum(om.price_cents)
                 from public.order_item_modifiers om
                 join public.modifiers m on m.org_id = om.org_id and m.id = om.modifier_id
                 join public.modifier_groups g on g.org_id = m.org_id and g.id = m.group_id
                where om.org_id = p_org and om.item_id = i.id and g.min_select >= 1
             ), 0)::bigint as unit
        from public.order_items i
       where i.org_id = p_org and i.order_id = p_order and i.status = 'active'
    ) l;
  if v_gross > 2147483647 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- 2. Promociones. Se parte de cero en cada recálculo.
  delete from public.order_adjustments j
   where j.org_id = p_org and j.order_id = p_order and j.kind = 'promotion';
  if v_n = 0 then
    v_promo_parts := '{}'::bigint[];
  else
    v_promo_parts := array_fill(0::bigint, array[v_n]);

    -- Qué líneas puede usar cada promoción candidata (activa, no quitada de esta cuenta):
    -- {id de la promoción: [true|false por línea]}. Solo las que tienen alguna línea.
    select coalesce(jsonb_object_agg(q.id::text, q.elig), '{}'::jsonb) into v_elig
      from (
        select p.id, to_jsonb(array_agg(e.ok order by l.ord)) as elig
          from public.promotions p
         cross join unnest(v_ids, v_products, v_local) with ordinality as l(id, product, loc, ord)
         cross join lateral (
           select (
             p.days_of_week @> array[extract(isodow from l.loc)::smallint]
             and (p.time_from is null or (l.loc::time >= p.time_from and l.loc::time < p.time_to))
             and (p.valid_from is null or l.loc::date >= p.valid_from)
             and (p.valid_to is null or l.loc::date <= p.valid_to)
             and exists (
               select 1
                 from public.promotion_targets t
                where t.org_id = p_org and t.promotion_id = p.id and t.product_id = l.product
                  and (t.section_id is null
                       or exists (
                         select 1
                           from public.order_item_modifiers om
                           join public.modifiers m on m.org_id = om.org_id and m.id = om.modifier_id
                          where om.org_id = p_org and om.item_id = l.id
                            and m.section_id = t.section_id
                       ))
             )
           ) as ok
         ) e
         where p.org_id = p_org and p.active
           and not exists (
             select 1 from public.order_adjustments r
              where r.org_id = p_org and r.order_id = p_order
                and r.kind = 'promotion_removed' and r.promotion_id = p.id
           )
         group by p.id
        having bool_or(e.ok)
      ) q;

    -- Una a una: de las que faltan, la de mayor prioridad; a igual prioridad, la que más
    -- descuenta sobre las piezas todavía disponibles; al final, por id.
    loop
      select p.id, p.name, e.o_parts, e.o_used,
             (select coalesce(sum(x), 0)::bigint from unnest(e.o_parts) x) as tot
        into v_pick
        from jsonb_each(v_elig) k
        join public.promotions p on p.org_id = p_org and p.id = k.key::uuid
       cross join lateral (
         select coalesce(
                  array_agg(case when el.val = 'true'::jsonb then av.n else 0 end order by av.ord),
                  '{}'::integer[]
                ) as avail
           from unnest(v_avail) with ordinality as av(n, ord)
           join jsonb_array_elements(k.value) with ordinality as el(val, ord) on el.ord = av.ord
       ) z
       cross join lateral public._promotion_eval(
         p.kind, p.buy_qty, p.pay_qty, p.qty, p.price_cents, v_units, z.avail
       ) e
       where not (p.id = any (v_done))
       order by p.priority desc, tot desc, p.id
       limit 1;
      exit when not found;
      v_done := v_done || v_pick.id;
      if v_pick.tot > 0 then
        select array_agg(a.p + b.d order by a.ord) into v_promo_parts
          from unnest(v_promo_parts) with ordinality as a(p, ord)
          join unnest(v_pick.o_parts::bigint[]) with ordinality as b(d, ord) on b.ord = a.ord;
        select array_agg(a.n - b.used order by a.ord) into v_avail
          from unnest(v_avail) with ordinality as a(n, ord)
          join unnest(v_pick.o_used::integer[]) with ordinality as b(used, ord) on b.ord = a.ord;
        v_promos := v_promos + v_pick.tot;
        insert into public.order_adjustments (org_id, order_id, kind, promotion_id, name_snapshot, amount_cents)
        values (p_org, p_order, 'promotion', v_pick.id, v_pick.name, v_pick.tot::integer);
      end if;
    end loop;
  end if;

  -- Neto de promociones de cada línea: los pesos del descuento manual.
  select coalesce(array_agg(u.t - u.p order by u.ord), '{}'::bigint[]) into v_weights
    from unnest(v_totals, v_promo_parts) with ordinality as u(t, p, ord);
  v_base := v_gross - v_promos;

  -- 3. Descuento manual sobre la base `gross − promociones`. La fila no se borra nunca
  --    aquí: con base 0 (o un porcentaje que ahora redondea a 0) queda con importe 0.
  select j.id, j.percent_bps, j.value_cents, j.amount_cents, j.cap_cents into v_d
    from public.order_adjustments j
   where j.org_id = p_org and j.order_id = p_order and j.kind = 'discount';
  if found then
    if v_d.percent_bps is not null then
      v_manual := (v_base * v_d.percent_bps + 5000) / 10000;
    else
      v_manual := least(v_d.value_cents::bigint, v_base);
    end if;
    -- Tope autorizado: nunca más de lo que el gerente vio en el comprobante.
    if v_d.cap_cents is not null then
      v_manual := least(v_manual, v_d.cap_cents::bigint);
    end if;
    if v_manual <> v_d.amount_cents then
      update public.order_adjustments j
         set amount_cents = v_manual::integer
       where j.org_id = p_org and j.id = v_d.id;
    end if;
  end if;
  v_manual_parts := public._prorate(v_manual, v_weights);

  -- 4. Cada línea activa: su parte de los descuentos y el impuesto sobre su neto.
  update public.order_items i
     set discount_cents = x.d::integer,
         tax_cents = public._line_tax(i.line_total_cents - x.d, i.tax_rate_bps, i.tax_kind)::integer
    from (
      select u.id, u.p + u.m as d
        from unnest(v_ids, v_promo_parts, v_manual_parts) as u(id, p, m)
    ) x
   where i.org_id = p_org and i.id = x.id
     and (i.discount_cents <> x.d
          or i.tax_cents <> public._line_tax(i.line_total_cents - x.d, i.tax_rate_bps, i.tax_kind));

  -- 5. Totales de la cuenta.
  select coalesce(sum(i.tax_cents), 0) into v_tax
    from public.order_items i
   where i.org_id = p_org and i.order_id = p_order and i.status = 'active';
  v_discount := v_promos + v_manual;
  v_total := v_gross - v_discount;
  if v_tax > v_total then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  update public.orders
     set gross_cents = v_gross::integer,
         discount_cents = v_discount::integer,
         total_cents = v_total::integer,
         tax_cents = v_tax::integer,
         subtotal_cents = (v_total - v_tax)::integer,
         version = p_version
   where org_id = p_org and id = p_order;
  return jsonb_build_object(
    'subtotal_cents', v_total - v_tax, 'tax_cents', v_tax, 'total_cents', v_total,
    'gross_cents', v_gross, 'discount_cents', v_discount
  );
end;
$$;

revoke all on function public._promotion_eval(text, integer, integer, integer, integer, bigint[], integer[]) from public, anon, authenticated;
revoke all on function public._recalc_order(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public._promotion_eval(text, integer, integer, integer, integer, bigint[], integer[]) to service_role;
grant execute on function public._recalc_order(uuid, uuid, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Funciones públicas
-- ---------------------------------------------------------------------------

-- Aplica el descuento manual de una cuenta abierta (uno a la vez: reemplaza al anterior).
-- Misma firma y mismo retorno que en la 0025; cambia:
--   * `invalid` si el importe efectivo es 0 (base `gross − promociones` en 0, o un
--     porcentaje que redondea a $0.00), además de cuando el monto fijo supera la base. Se
--     decide ANTES de canjear el comprobante: no se gasta (y el descuento que hubiera sigue).
--   * Con comprobante, la fila guarda como tope (`cap_cents`) el importe que el gerente vio
--     (el efectivo de este momento, que es el que se compara con el comprobante). Desde
--     entonces `_recalc_order` no deja que el descuento lo supere.
-- El importe efectivo lo calcula `_recalc_order` con la cuenta ya bloqueada, después de
-- reevaluar las promociones. El canje del comprobante es lo último: cualquier rechazo
-- (también `forbidden`) deshace la transacción entera.
-- Devuelve {version, subtotal_cents, tax_cents, total_cents, discount_cents}.
create or replace function public.apply_discount(
  p_org uuid,
  p_branch uuid,
  p_order uuid,
  p_expected_version integer,
  p_kind text,
  p_value integer,
  p_reason text,
  p_authorization uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member     uuid;
  v_reason     text := btrim(p_reason);
  v_can        boolean;
  v_authorizer uuid;
  v_amount     integer;
  v_totals     jsonb;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_can := public.has_permission(p_org, 'discount.apply');
  if not v_can and p_authorization is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_expected_version is null
     or p_kind is null or p_kind not in ('percent', 'amount')
     or p_value is null
     or (p_kind = 'percent' and p_value not between 1 and 10000)
     or (p_kind = 'amount' and p_value < 1)
     or v_reason is null or length(v_reason) not between 1 and 200 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  perform public._lock_open_order(p_org, p_branch, p_order, p_expected_version);

  delete from public.order_adjustments j
   where j.org_id = p_org and j.order_id = p_order and j.kind = 'discount';
  insert into public.order_adjustments (org_id, order_id, kind, amount_cents, percent_bps, value_cents, reason, created_by)
  values (
    p_org, p_order, 'discount', 0,
    case when p_kind = 'percent' then p_value end,
    case when p_kind = 'amount' then p_value end,
    v_reason, v_member
  );
  v_totals := public._recalc_order(p_org, p_order, p_expected_version + 1);

  -- Importe 0: base 0 o porcentaje que redondea a 0. Monto fijo topado: superaba la base.
  select j.amount_cents into v_amount
    from public.order_adjustments j
   where j.org_id = p_org and j.order_id = p_order and j.kind = 'discount';
  if not found or v_amount = 0 or (p_kind = 'amount' and v_amount <> p_value) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  if not v_can then
    v_authorizer := public._consume_subject_authorization(
      p_org, v_member, p_authorization, 'discount.apply', p_order, p_expected_version, true, v_reason, v_amount
    );
    if v_authorizer is null then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    -- La fila solo deja cambiar su importe: para anotar quién autorizó y hasta cuánto se
    -- reemplaza por otra idéntica (mismo importe, ya calculado) con autorizador y tope.
    delete from public.order_adjustments j
     where j.org_id = p_org and j.order_id = p_order and j.kind = 'discount';
    insert into public.order_adjustments (org_id, order_id, kind, amount_cents, percent_bps, value_cents, cap_cents, reason, created_by, authorized_by)
    values (
      p_org, p_order, 'discount', v_amount,
      case when p_kind = 'percent' then p_value end,
      case when p_kind = 'amount' then p_value end,
      v_amount, v_reason, v_member, v_authorizer
    );
  end if;

  return jsonb_build_object(
    'version', p_expected_version + 1,
    'subtotal_cents', v_totals -> 'subtotal_cents',
    'tax_cents', v_totals -> 'tax_cents',
    'total_cents', v_totals -> 'total_cents',
    'discount_cents', v_totals -> 'discount_cents'
  );
end;
$$;

-- Quita a mano una promoción automática de una cuenta abierta: deja una fila
-- `promotion_removed` (nombre copiado, motivo, autor y autorizador) y recalcula; desde
-- entonces esa promoción no vuelve a aplicarse en esta cuenta, y sus piezas quedan libres
-- para las demás. Requiere `order.manage` y, además, `promotion.remove` o un comprobante de
-- gerente de `promotion.remove` cuyo sujeto sea ESTA cuenta, de la versión
-- `p_expected_version`, con el MISMO motivo y con el IMPORTE de esa promoción en la cuenta
-- (el de su fila `promotion`, que es lo que la pantalla le mostró al gerente).
-- `conflict` si esa promoción no está aplicada en la cuenta (también si ya se quitó o no
-- existe). El canje del comprobante es lo último antes de escribir: un rechazo no lo gasta.
-- Devuelve {version, subtotal_cents, tax_cents, total_cents, discount_cents}.
create function public.remove_promotion(
  p_org uuid,
  p_branch uuid,
  p_order uuid,
  p_expected_version integer,
  p_promotion uuid,
  p_reason text,
  p_authorization uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member     uuid;
  v_reason     text := btrim(p_reason);
  v_can        boolean;
  v_authorizer uuid;
  v_amount     integer;
  v_name       text;
  v_totals     jsonb;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_can := public.has_permission(p_org, 'promotion.remove');
  if not v_can and p_authorization is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_expected_version is null or p_promotion is null
     or v_reason is null or length(v_reason) not between 1 and 200 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  perform public._lock_open_order(p_org, p_branch, p_order, p_expected_version);

  select j.amount_cents, j.name_snapshot into v_amount, v_name
    from public.order_adjustments j
   where j.org_id = p_org and j.order_id = p_order
     and j.kind = 'promotion' and j.promotion_id = p_promotion;
  if not found then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  if not v_can then
    v_authorizer := public._consume_subject_authorization(
      p_org, v_member, p_authorization, 'promotion.remove', p_order, p_expected_version, true, v_reason, v_amount
    );
    if v_authorizer is null then
      raise exception 'forbidden' using errcode = '42501';
    end if;
  end if;

  insert into public.order_adjustments (org_id, order_id, kind, promotion_id, name_snapshot, amount_cents, reason, created_by, authorized_by)
  values (p_org, p_order, 'promotion_removed', p_promotion, v_name, 0, v_reason, v_member, v_authorizer);
  v_totals := public._recalc_order(p_org, p_order, p_expected_version + 1);

  return jsonb_build_object(
    'version', p_expected_version + 1,
    'subtotal_cents', v_totals -> 'subtotal_cents',
    'tax_cents', v_totals -> 'tax_cents',
    'total_cents', v_totals -> 'total_cents',
    'discount_cents', v_totals -> 'discount_cents'
  );
end;
$$;

revoke all on function public.remove_promotion(uuid, uuid, uuid, integer, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.remove_promotion(uuid, uuid, uuid, integer, uuid, text, uuid) to authenticated;
