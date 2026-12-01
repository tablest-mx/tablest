-- Clientes y sellos, Etapa 2 (canje real): el cajero regala en la cuenta una pieza al cliente
-- ligado con una fila `reward` en `order_adjustments`; `_recalc_order` la calcula ANTES de las
-- promociones; el cobro descuenta los sellos (falla cerrada); el reembolso total los devuelve.
-- No reescribe `pay_order`, `refund_order`, `orders_guard`, `apply_discount`/`remove_promotion`
-- ni `set_order_customer_link`: todo entra por disparadores nuevos o por `create or replace` de
-- funciones listadas en el plan (cada copia dice de dónde sale y qué cambia).
--
-- Reglas (spec 2026-11-30-clientes-recompensas-design.md y plan 2026-12-01 de la Etapa 2):
--   * Todo sale de `loyalty_programs`: ningún número fijo en código. Canje antes de promociones;
--     pieza gratis = base + opciones de grupos obligatorios (extras se cobran); con
--     `reward_cap_cents` se cobra la diferencia (`least(unit, cap)`).
--   * Los sellos de la venta en curso NO canjean en ella: `same_sale_redeem` se ignora (su
--     interruptor queda deshabilitado en `/clientes/programa`).
--   * La fila `reward` es la reserva mientras la cuenta esté abierta; copia `stamps_cost` y
--     `cap_cents` del programa al canjear: cambiar el programa después no la afecta.
--   * `_recalc_order` no lee tablas de lealtad: solo `item_id` y `cap_cents` de las filas
--     `reward`, y nunca las borra (sin pieza válida quedan con importe 0).
--   * Producto cuya pieza vale $0 no se canjea. Quitar un canje solo pide `order.manage`.
--   * Varios canjes en una venta → una sola fila `redeem_reversal` con la suma. Una venta de
--     total $0 no se reembolsa por monto (corrección con `loyalty_adjust`); sí cuenta en reportes.
--   * Orden de candados: turno → cuenta → folio (solo cobro) → cliente. Nada que tenga el
--     candado del cliente pide después una cuenta.
--   * Falla cerrada solo para el débito del canje al cerrar; acumulación y reversas siguen en
--     falla abierta. Todo insert del libro desde disparador lleva `on conflict do nothing`.
--   * `access_log` nunca lleva teléfono.
--
-- Cada sección la escribe una tarea del plan; ninguna escribe fuera de la suya.

-- === Sección 1: esquema — columnas de canje, checks, guardia y bloqueo del cliente ===

-- Columnas del canje. Nacen nulas: las filas existentes (también las de cuentas cerradas,
-- inmutables) cumplen las ramas viejas del check sin relleno ni desactivar guardias.
--   * `item_id`: la línea regalada. Borrar la línea sin enviar (`remove_item`) borra el canje.
--   * `customer_id`: el cliente al que se le reservan los sellos.
--   * `stamps_cost`: sellos que costó, copiados del programa al canjear.
alter table public.order_adjustments
  add column item_id     uuid,
  add column customer_id uuid,
  add column stamps_cost integer check (stamps_cost between 1 and 100),
  add constraint order_adjustments_item_fk foreign key (org_id, item_id)
    references public.order_items (org_id, id) on delete cascade,
  add constraint order_adjustments_customer_fk foreign key (org_id, customer_id)
    references public.customers (org_id, id);

-- Tipos: los tres de 0025 (sin columnas de canje) más `reward`. El check en línea de `kind` de
-- 0025 (`order_adjustments_kind_check`) se borra: `order_adjustments_kind_ck` ya enumera los tipos.
alter table public.order_adjustments
  drop constraint order_adjustments_kind_check,
  drop constraint order_adjustments_kind_ck,
  add constraint order_adjustments_kind_ck check (
    (kind = 'promotion'
      and promotion_id is not null and name_snapshot is not null
      and percent_bps is null and value_cents is null and reason is null
      and created_by is null and authorized_by is null
      and item_id is null and customer_id is null and stamps_cost is null)
    or
    (kind = 'discount'
      and promotion_id is null and name_snapshot is null
      and ((percent_bps is null) <> (value_cents is null))
      and reason is not null and created_by is not null
      and item_id is null and customer_id is null and stamps_cost is null)
    or
    (kind = 'promotion_removed'
      and promotion_id is not null and name_snapshot is not null
      and amount_cents = 0
      and percent_bps is null and value_cents is null
      and reason is not null and created_by is not null
      and item_id is null and customer_id is null and stamps_cost is null)
    or
    -- Motivo opcional (lo pide el canje con PIN de gerente).
    (kind = 'reward'
      and item_id is not null and customer_id is not null and stamps_cost is not null
      and name_snapshot is not null and created_by is not null
      and promotion_id is null and percent_bps is null and value_cents is null)
  );

-- Tope: el del descuento como en 0026:90-96; el canje lleva el tope del programa copiado al
-- canjear (o nulo), con o sin autorizador; los demás tipos, sin tope.
alter table public.order_adjustments
  drop constraint order_adjustments_cap_ck,
  add constraint order_adjustments_cap_ck check (
    case when kind = 'discount' then (cap_cents is null) = (authorized_by is null)
         when kind = 'reward' then true
         else cap_cents is null
    end
  );

create index order_adjustments_reward_customer_idx
  on public.order_adjustments (org_id, customer_id) where kind = 'reward';
create index order_adjustments_reward_item_idx
  on public.order_adjustments (order_id, item_id) where kind = 'reward';

-- Copia de 0026:100-155; cambios: `item_id`, `customer_id` y `stamps_cost` entre las columnas
-- que no cambian (con la cuenta abierta lo único que cambia de una fila es `amount_cents`).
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
     or new.created_at <> old.created_at
     or new.item_id is distinct from old.item_id
     or new.customer_id is distinct from old.customer_id
     or new.stamps_cost is distinct from old.stamps_cost then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- El `redeem` del libro apunta a la fila de su canje (la columna y su índice único vienen de
-- 0058). Acción por omisión: la fila de una venta cobrada es inmutable y no se borra.
alter table public.loyalty_ledger
  add constraint loyalty_ledger_adjustment_fk foreign key (org_id, adjustment_id)
  references public.order_adjustments (org_id, id);

-- Una cuenta con canjes no cambia de cliente (ni a otro ni a ninguno): el canje se cargaría a
-- quien no reservó los sellos. Vale para `set_order_customer_link`, `service_role` y cualquier
-- otro camino; religar al mismo cliente no dispara (old = new). Para cambiar de cliente se
-- quita antes el canje.
create function public.orders_reward_customer_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.order_adjustments j
     where j.org_id = old.org_id and j.order_id = old.id and j.kind = 'reward'
  ) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.orders_reward_customer_lock() from public, anon, authenticated;

create trigger orders_reward_customer_lock
  before update of customer_id on public.orders
  for each row
  when (old.customer_id is distinct from new.customer_id)
  execute function public.orders_reward_customer_lock();

-- === Sección 2: _recalc_order con el paso 1b (canje antes de promociones) ===

-- Copia de 0026:268-477; cambios:
--   * variables `v_reward_parts bigint[]`, `v_rewards bigint := 0`, `v_rw record`,
--     `v_k integer`, `v_amt bigint` (no `r`/`k`: chocarían con los alias `r` y `k` de las
--     consultas de promociones);
--   * paso 1b, entre el chequeo de `v_gross` y el paso 2 (corre también sin líneas): CANJE ANTES
--     DE LAS PROMOCIONES. Cada fila `reward`, en orden `created_at, id`, toma UNA pieza de su
--     línea (`item_id`) si la línea está activa y le quedan piezas: importe
--     `least(unit, coalesce(cap_cents, unit))`, con `unit` = base + opciones de grupos
--     obligatorios (los extras se cobran). Esa pieza sale de `v_avail`: ninguna promoción la
--     usa. Sin pieza (línea anulada o más canjes que piezas) el importe es 0. Solo se escribe
--     `amount_cents` si cambió; la fila NUNCA se borra aquí. No se lee ninguna tabla de lealtad;
--   * pesos del manual `t − p − r` y base `gross − promociones − canjes`;
--   * descuento de cada línea = promociones + canjes + manual;
--   * descuento de la cuenta = promociones + canjes + manual.
-- Sin filas `reward` el resultado es idéntico al de la 0026 (prueba diferencial en
-- `tests/db/loyalty_recalc.test.ts`). Misma firma, mismo retorno y mismos permisos.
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
  v_reward_parts bigint[];
  v_rewards      bigint := 0;
  v_rw           record;
  v_k            integer;
  v_amt          bigint;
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

  -- 1b. Canjes, ANTES de las promociones: cada uno toma una pieza de su línea (si la línea
  --     está activa y le quedan piezas) por `least(unit, tope)`; si no, importe 0. Nunca se
  --     borra una fila `reward` aquí.
  v_reward_parts := case when v_n = 0 then '{}'::bigint[] else array_fill(0::bigint, array[v_n]) end;
  for v_rw in select j.id, j.item_id, j.cap_cents, j.amount_cents
                from public.order_adjustments j
               where j.org_id = p_org and j.order_id = p_order and j.kind = 'reward'
               order by j.created_at, j.id loop
    v_k := array_position(v_ids, v_rw.item_id);  -- nulo: línea anulada o inexistente
    if v_k is not null and v_avail[v_k] >= 1 then
      v_amt := least(v_units[v_k], coalesce(v_rw.cap_cents::bigint, v_units[v_k]));
      v_avail[v_k] := v_avail[v_k] - 1;
      v_reward_parts[v_k] := v_reward_parts[v_k] + v_amt;
      v_rewards := v_rewards + v_amt;
    else
      v_amt := 0;
    end if;
    if v_amt <> v_rw.amount_cents then
      update public.order_adjustments j
         set amount_cents = v_amt::integer
       where j.org_id = p_org and j.id = v_rw.id;
    end if;
  end loop;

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
  select coalesce(array_agg(u.t - u.p - u.r order by u.ord), '{}'::bigint[]) into v_weights
    from unnest(v_totals, v_promo_parts, v_reward_parts) with ordinality as u(t, p, r, ord);
  v_base := v_gross - v_promos - v_rewards;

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
      select u.id, u.p + u.r + u.m as d
        from unnest(v_ids, v_promo_parts, v_reward_parts, v_manual_parts) as u(id, p, r, m)
    ) x
   where i.org_id = p_org and i.id = x.id
     and (i.discount_cents <> x.d
          or i.tax_cents <> public._line_tax(i.line_total_cents - x.d, i.tax_rate_bps, i.tax_kind));

  -- 5. Totales de la cuenta.
  select coalesce(sum(i.tax_cents), 0) into v_tax
    from public.order_items i
   where i.org_id = p_org and i.order_id = p_order and i.status = 'active';
  v_discount := v_promos + v_rewards + v_manual;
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

revoke all on function public._recalc_order(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public._recalc_order(uuid, uuid, integer) to service_role;

-- `update_item` (0020) escribe el importe nuevo de la línea ANTES de llamar a `_recalc_order`,
-- con el descuento viejo todavía puesto: si la línea queda por debajo de él, el check
-- `order_items_discount_ck` (0025) rechaza la edición. Pasaba desde la 0026 (6 pambazos en 3x2
-- → qty 1) y con canjes pasa al cambiar la pieza regalada por una más barata. Este disparador
-- solo acota el descuento al importe nuevo; el recálculo de la misma transacción lo reemplaza
-- en seguida. Una línea enviada no cambia de importe (lo rechaza `order_items_guard`).
create or replace function public.order_items_discount_clamp()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.discount_cents := least(new.discount_cents, new.line_total_cents);
  return new;
end;
$$;

revoke all on function public.order_items_discount_clamp() from public, anon, authenticated;

drop trigger if exists order_items_discount_clamp on public.order_items;
create trigger order_items_discount_clamp
  before update of line_total_cents on public.order_items
  for each row
  when (new.line_total_cents <> old.line_total_cents and new.discount_cents > new.line_total_cents)
  execute function public.order_items_discount_clamp();

-- === Sección 3: redeem_reward, remove_reward y estado de canje de la cuenta ===

-- === Sección 4: débito al cobrar, devolución en reembolso total, reconciliación y recibo ===

-- === Sección 5: canjes en reportes y CSV ===

-- Los canjes son una categoría de descuento propia, separada de promociones y descuento manual:
-- en el resumen, por empleado (quién canjeó) y por cuenta (CSV). Solo se AGREGAN llaves; las de
-- siempre no cambian. En una venta cobrada, promociones + descuento manual + canjes = descuento
-- total (`_recalc_order`, sección 2). Sin tablas nuevas, así que no hay llaves foráneas que agregar.

-- Copia de 0051:10-364; cambios: en `summary`, el CTE `adj` añade `rewards` (Σ `amount_cents` de
-- las filas `reward`) y `rewards_n` (filas `reward` con importe > 0), y el objeto añade
-- 'rewards_cents' y 'rewards_count'; en `staff`, CTE nuevo `rw` (por `created_by` de las filas
-- `reward` con importe > 0 de las ventas cobradas del periodo: `n`, `amount`), `ids` une `rw.m`,
-- `left join rw` y cada fila añade 'rewards_count' y 'rewards_cents'. Mismos grants.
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
             coalesce(sum(x.amount_cents) filter (where x.kind = 'discount'), 0)::bigint  as manual,
             coalesce(sum(x.amount_cents) filter (where x.kind = 'reward'), 0)::bigint    as rewards,
             count(*) filter (where x.kind = 'reward' and x.amount_cents > 0)::bigint      as rewards_n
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
             'rewards_cents', adj.rewards,
             'rewards_count', adj.rewards_n,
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
    rw as (
      select x.created_by as m, count(*)::bigint as n, sum(x.amount_cents)::bigint as amount
        from public.order_adjustments x
        join public.orders o on o.org_id = x.org_id and o.id = x.order_id
       where x.org_id = p_org and x.kind = 'reward' and x.amount_cents > 0
         and o.branch_id = p_branch and o.status = 'closed'
         and o.closed_at >= p_from and o.closed_at < p_to
       group by x.created_by
    ),
    ids as (
      select op.m from op union select cl.m from cl union select rw.m from rw
    )
    select jsonb_build_object('rows', coalesce(jsonb_agg(jsonb_build_object(
             'membership_id', ids.m,
             'display_name', mb.display_name,
             'role', mb.role,
             'opened_count', coalesce(op.n, 0),
             'opened_sales_cents', coalesce(op.sales, 0),
             'closed_count', coalesce(cl.n, 0),
             'closed_sales_cents', coalesce(cl.sales, 0),
             'closed_tips_cents', coalesce(cl.tips, 0),
             'rewards_count', coalesce(rw.n, 0),
             'rewards_cents', coalesce(rw.amount, 0)
           ) order by coalesce(cl.sales, 0) desc, coalesce(op.sales, 0) desc, mb.display_name, ids.m), '[]'::jsonb))
      into v_body
      from ids
      left join op on op.m = ids.m
      left join cl on cl.m = ids.m
      left join rw on rw.m = ids.m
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

-- Copia de 0048:533-647; cambios: `create or replace` (en 0048 era `create`), el lateral `adj`
-- añade `rewards` (Σ `amount_cents` de las filas `reward` de la cuenta) y cada fila añade
-- 'rewards_cents' después de 'manual_discount_cents'. Mismos grants.
create or replace function public.sales_orders_page(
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
             'rewards_cents', adj.rewards,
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
               coalesce(sum(x.amount_cents) filter (where x.kind = 'discount'), 0)::bigint  as manual,
               coalesce(sum(x.amount_cents) filter (where x.kind = 'reward'), 0)::bigint    as rewards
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
