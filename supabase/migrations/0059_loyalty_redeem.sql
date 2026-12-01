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

-- Simulación SIN ESCRITURAS del total de una cuenta abierta (bruto − promociones − canjes −
-- manual) si sus canjes fueran exactamente `p_items` (línea de cada canje, en orden) con los topes
-- `p_caps` (nulo = sin tope). Repite, sin escribir, los pasos 1, 1b, 2 y 3 de `_recalc_order`:
-- misma lista de líneas y piezas, misma asignación de una pieza por canje `least(unit, tope)`,
-- mismas promociones elegibles (respeta `promotion_removed`) en el mismo orden de elección y el
-- mismo descuento manual (%, monto y tope). La usan `_recalc_order` (paso 1b), `redeem_reward` y
-- `loyalty_order_state` para decidir si un canje AHORRA: un canje se acepta solo si el total con
-- él es estrictamente menor que sin él. Si cambia la lógica de `_recalc_order`, cambia esta
-- también (prueba de propiedad P9 en `tests/db/loyalty_recalc_property.test.ts`).
create function public._recalc_order_sim_total(p_org uuid, p_order uuid, p_items uuid[], p_caps bigint[])
returns bigint
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz           text;
  v_ids          uuid[];
  v_products     uuid[];
  v_local        timestamp[];
  v_units        bigint[];
  v_avail        integer[];
  v_n            integer;
  v_gross        bigint;
  v_elig         jsonb;
  v_done         uuid[] := '{}'::uuid[];
  v_pick         record;
  v_promos       bigint := 0;
  v_rewards      bigint := 0;
  v_base         bigint;
  v_d            record;
  v_manual       bigint := 0;
  v_i            integer;
  v_k            integer;
begin
  select b.timezone into v_tz
    from public.orders o
    join public.branches b on b.org_id = o.org_id and b.id = o.branch_id
   where o.org_id = p_org and o.id = p_order;

  -- 1. Igual que `_recalc_order`.
  select coalesce(array_agg(l.id order by l.created_at, l.id), '{}'::uuid[]),
         coalesce(array_agg(l.product_id order by l.created_at, l.id), '{}'::uuid[]),
         coalesce(array_agg((l.created_at at time zone v_tz) order by l.created_at, l.id), '{}'::timestamp[]),
         coalesce(array_agg(l.unit order by l.created_at, l.id), '{}'::bigint[]),
         coalesce(array_agg(l.qty order by l.created_at, l.id), '{}'::integer[]),
         count(*)::integer,
         coalesce(sum(l.line_total_cents), 0)
    into v_ids, v_products, v_local, v_units, v_avail, v_n, v_gross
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

  -- 1b. Los canjes dados, en orden: una pieza de su línea si le queda.
  for v_i in 1 .. coalesce(array_length(p_items, 1), 0) loop
    v_k := array_position(v_ids, p_items[v_i]);
    if v_k is not null and v_avail[v_k] >= 1 then
      v_rewards := v_rewards + least(v_units[v_k], coalesce(p_caps[v_i], v_units[v_k]));
      v_avail[v_k] := v_avail[v_k] - 1;
    end if;
  end loop;

  -- 2. Promociones: la misma elección que `_recalc_order`, sin insertar filas.
  if v_n > 0 then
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

    loop
      select p.id, e.o_used,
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
        select array_agg(a.n - b.used order by a.ord) into v_avail
          from unnest(v_avail) with ordinality as a(n, ord)
          join unnest(v_pick.o_used::integer[]) with ordinality as b(used, ord) on b.ord = a.ord;
        v_promos := v_promos + v_pick.tot;
      end if;
    end loop;
  end if;

  -- 3. Descuento manual sobre `gross − promociones − canjes`, como `_recalc_order`.
  v_base := v_gross - v_promos - v_rewards;
  select j.percent_bps, j.value_cents, j.cap_cents into v_d
    from public.order_adjustments j
   where j.org_id = p_org and j.order_id = p_order and j.kind = 'discount';
  if found then
    if v_d.percent_bps is not null then
      v_manual := (v_base * v_d.percent_bps + 5000) / 10000;
    else
      v_manual := least(v_d.value_cents::bigint, v_base);
    end if;
    if v_d.cap_cents is not null then
      v_manual := least(v_manual, v_d.cap_cents::bigint);
    end if;
  end if;

  return v_gross - v_promos - v_rewards - v_manual;
end;
$$;

revoke all on function public._recalc_order_sim_total(uuid, uuid, uuid[], bigint[]) from public, anon, authenticated;

-- Copia de 0026:268-477; cambios:
--   * variables `v_reward_parts bigint[]`, `v_rewards bigint := 0`, `v_rw record`,
--     `v_k integer`, `v_amt bigint`, `v_acc_items uuid[]`, `v_acc_caps bigint[]`, `v_best` y
--     `v_try bigint` (no `r`/`k`: chocarían con los alias `r` y `k` de las consultas de
--     promociones);
--   * paso 1b, entre el chequeo de `v_gross` y el paso 2 (corre también sin líneas): CANJE ANTES
--     DE LAS PROMOCIONES. Cada fila `reward`, en orden `created_at, id`, toma UNA pieza de su
--     línea (`item_id`) si la línea está activa y le quedan piezas: importe
--     `least(unit, coalesce(cap_cents, unit))`, con `unit` = base + opciones de grupos
--     obligatorios (los extras se cobran). Esa pieza sale de `v_avail`: ninguna promoción la
--     usa. Sin pieza (línea anulada o más canjes que piezas) el importe es 0. CANJEAR NUNCA HACE
--     PAGAR MÁS: un canje solo se acepta si, con él y los aceptados antes, el total simulado
--     (`_recalc_order_sim_total`) baja ESTRICTAMENTE; si no (tope bajo que saca la pieza de una
--     promoción, 3x2 que ya la regalaba, manual que ya deja la cuenta en 0…), importe 0 y la
--     pieza sigue disponible para promociones. Se revisa en CADA recálculo (agregar o quitar
--     líneas, cambiar qty, promociones), no solo al canjear. Solo se escribe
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
  v_acc_items    uuid[] := '{}'::uuid[];
  v_acc_caps     bigint[] := '{}'::bigint[];
  v_best         bigint;
  v_try          bigint;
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
  --     borra una fila `reward` aquí. Un canje solo se acepta si AHORRA: con él (y los ya
  --     aceptados antes, en orden) el total simulado de la cuenta es estrictamente menor que sin
  --     él; si no, importe 0 y la pieza sigue en promociones. Así, en CUALQUIER recálculo, el
  --     total con canjes es ≤ al de la cuenta sin canjes (y < si alguno vale > 0) y un canje en
  --     0 no se debita al cobrar. La simulación solo corre si la cuenta tiene canjes.
  v_reward_parts := case when v_n = 0 then '{}'::bigint[] else array_fill(0::bigint, array[v_n]) end;
  for v_rw in select j.id, j.item_id, j.cap_cents, j.amount_cents
                from public.order_adjustments j
               where j.org_id = p_org and j.order_id = p_order and j.kind = 'reward'
               order by j.created_at, j.id loop
    v_k := array_position(v_ids, v_rw.item_id);  -- nulo: línea anulada o inexistente
    v_amt := 0;
    if v_k is not null and v_avail[v_k] >= 1 then
      if v_best is null then
        v_best := public._recalc_order_sim_total(p_org, p_order, v_acc_items, v_acc_caps);
      end if;
      v_try := public._recalc_order_sim_total(p_org, p_order, v_acc_items || v_rw.item_id,
                                              v_acc_caps || v_rw.cap_cents::bigint);
      if v_try < v_best then
        v_amt := least(v_units[v_k], coalesce(v_rw.cap_cents::bigint, v_units[v_k]));
        v_avail[v_k] := v_avail[v_k] - 1;
        v_reward_parts[v_k] := v_reward_parts[v_k] + v_amt;
        v_rewards := v_rewards + v_amt;
        v_acc_items := v_acc_items || v_rw.item_id;
        v_acc_caps := v_acc_caps || v_rw.cap_cents::bigint;
        v_best := v_try;
      end if;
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

-- Reglas de esta sección:
--   * Canjear pide `order.manage` y además `reward.redeem` o un comprobante de gerente de
--     `reward.redeem` atado a la cuenta, su versión, el motivo (obligatorio con comprobante) y el
--     importe del canje. Quitar un canje solo pide `order.manage` (siempre beneficia al negocio).
--   * La fila `reward` de una cuenta ABIERTA es la reserva de sus `stamps_cost` sellos.
--     Disponible = saldo del libro − reservas, leído en sentencias posteriores al `for update`
--     del cliente: dos cajas no reservan los mismos sellos. Los sellos de la venta en curso no
--     están en el libro, así que no sirven (`same_sale_redeem` se ignora).
--   * `stamps_cost` y `cap_cents` se copian del programa al canjear.
--   * Todo rechazo de negocio → `conflict`; la pieza de $0 → `invalid`. Un canje que no baja
--     ESTRICTAMENTE el total (no ahorra nada o lo subiría) → `conflict`: canjear nunca hace
--     pagar más ni gasta sellos sin ahorro. La regla vive en `_recalc_order` (paso 1b, en cada
--     recálculo: el canje que deja de ahorrar queda en 0 y no se debita); aquí se rechaza el alta.
--     `loyalty_order_state` solo ofrece líneas cuyo canje ahorraría (misma simulación).
--   * Candados: turno → cuenta (`_lock_open_order`) → cliente. Quitar o cancelar solo liberan.
--   * Idempotente por `p_request_id`: repetir la petición devuelve el mismo canje sin escribir;
--     el mismo id para otra cuenta, otra línea u otra persona → `conflict`.

-- Idempotencia del canje: el id de la petición que lo creó (solo filas `reward`), único por
-- negocio y sin cambio posible. Nace nula para todas las filas existentes.
alter table public.order_adjustments
  add column request_id uuid,
  add constraint order_adjustments_request_ck check (request_id is null or kind = 'reward');
create unique index order_adjustments_request_uq
  on public.order_adjustments (org_id, request_id) where request_id is not null;

create function public.order_adjustments_request_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

revoke all on function public.order_adjustments_request_guard() from public, anon, authenticated;

create trigger order_adjustments_request_guard
  before update of request_id on public.order_adjustments
  for each row
  when (old.request_id is distinct from new.request_id)
  execute function public.order_adjustments_request_guard();

-- Precio de UNA pieza de la línea para el canje: base + opciones de grupos obligatorios (la
-- misma expresión que `_recalc_order`, 0026:317-323). Los extras se cobran.
create function public._loyalty_reward_unit(p_org uuid, p_item uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select i.base_price_cents::bigint + coalesce((
           select sum(om.price_cents)
             from public.order_item_modifiers om
             join public.modifiers m on m.org_id = om.org_id and m.id = om.modifier_id
             join public.modifier_groups g on g.org_id = m.org_id and g.id = m.group_id
            where om.org_id = p_org and om.item_id = i.id and g.min_select >= 1
         ), 0)::bigint
    from public.order_items i
   where i.org_id = p_org and i.id = p_item
$$;

-- ¿El producto se regala en el programa? Objetivo `reward` por producto o por su categoría vigente.
create function public._loyalty_is_reward_target(p_org uuid, p_program uuid, p_product uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.loyalty_targets t
      join public.products pr on pr.org_id = p_org and pr.id = p_product
     where t.org_id = p_org and t.program_id = p_program and t.role = 'reward'
       and (t.product_id = pr.id or t.category_id = pr.category_id)
  )
$$;

-- Sellos reservados del cliente: Σ `stamps_cost` de sus canjes en cuentas ABIERTAS.
create function public._loyalty_reserved(p_org uuid, p_customer uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(j.stamps_cost), 0)::integer
    from public.order_adjustments j
    join public.orders o on o.org_id = j.org_id and o.id = j.order_id
   where j.org_id = p_org and j.customer_id = p_customer and j.kind = 'reward'
     and o.status = 'open'
$$;

-- Regala una pieza de la línea `p_item` de una cuenta abierta al cliente ligado.
-- Devuelve {version, subtotal_cents, tax_cents, total_cents, discount_cents, reward_id, amount_cents}.
create function public.redeem_reward(
  p_org              uuid,
  p_branch           uuid,
  p_order            uuid,
  p_expected_version integer,
  p_item             uuid,
  p_request_id       uuid,
  p_reason           text default null,
  p_authorization    uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member     uuid;
  v_reason     text := nullif(btrim(p_reason), '');
  v_can        boolean;
  v_prev       public.order_adjustments%rowtype;
  v_customer   uuid;
  v_anon       timestamptz;
  v_program    public.loyalty_programs%rowtype;
  v_line       public.order_items%rowtype;
  v_before     integer;
  v_id         uuid;
  v_created    timestamptz;
  v_amount     integer;
  v_totals     jsonb;
  v_authorizer uuid;
  v_o          public.orders%rowtype;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_can := public.has_permission(p_org, 'reward.redeem');
  if not v_can and p_authorization is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_order is null or p_expected_version is null or p_item is null or p_request_id is null
     or (v_reason is not null and (length(v_reason) > 200 or v_reason ~ '[[:cntrl:]]'))
     or (p_authorization is not null and v_reason is null) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Petición repetida: el mismo canje, sin escribir nada.
  select * into v_prev
    from public.order_adjustments j
   where j.org_id = p_org and j.request_id = p_request_id;
  if found then
    if v_prev.order_id <> p_order or v_prev.item_id <> p_item or v_prev.created_by <> v_member then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    select * into v_o from public.orders o
     where o.org_id = p_org and o.branch_id = p_branch and o.id = p_order;
    if not found then
      raise exception 'not_found' using errcode = 'P0001';
    end if;
    return jsonb_build_object(
      'version', v_o.version, 'subtotal_cents', v_o.subtotal_cents, 'tax_cents', v_o.tax_cents,
      'total_cents', v_o.total_cents, 'discount_cents', v_o.discount_cents,
      'reward_id', v_prev.id, 'amount_cents', v_prev.amount_cents
    );
  end if;

  -- Candados 1-2: turno y cuenta.
  perform public._lock_open_order(p_org, p_branch, p_order, p_expected_version);
  select o.customer_id, o.total_cents into v_customer, v_before
    from public.orders o where o.org_id = p_org and o.id = p_order;
  if v_customer is null then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  -- Candado 3: cliente. Todo lo que sigue lee lo ya confirmado por otras cajas.
  select c.anonymized_at into v_anon
    from public.customers c
   where c.org_id = p_org and c.id = v_customer
     for update;
  if not found or v_anon is not null then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  select * into v_program from public.loyalty_programs p where p.org_id = p_org and p.active;
  if not found then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  select * into v_line from public.order_items i
   where i.org_id = p_org and i.order_id = p_order and i.id = p_item;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_line.status <> 'active'
     or not public._loyalty_is_reward_target(p_org, v_program.id, v_line.product_id)
     or (select count(*) from public.order_adjustments j
          where j.org_id = p_org and j.order_id = p_order and j.kind = 'reward'
            and j.item_id = p_item) >= v_line.qty
     or (select count(*) from public.order_adjustments j
          where j.org_id = p_org and j.order_id = p_order and j.kind = 'reward')
        >= v_program.max_rewards_per_order then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if public._loyalty_balance(p_org, v_customer) - public._loyalty_reserved(p_org, v_customer)
     < v_program.stamps_required then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  -- Pieza de $0 (o tope 0): nada que regalar.
  if least(public._loyalty_reward_unit(p_org, p_item),
           coalesce(v_program.reward_cap_cents::bigint, public._loyalty_reward_unit(p_org, p_item))) <= 0 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  insert into public.order_adjustments (org_id, order_id, kind, amount_cents, item_id, customer_id,
                                        stamps_cost, cap_cents, name_snapshot, reason, created_by,
                                        request_id)
  values (p_org, p_order, 'reward', 0, p_item, v_customer, v_program.stamps_required,
          v_program.reward_cap_cents, left(v_line.name_snapshot, 120), v_reason, v_member,
          p_request_id)
  returning id, created_at into v_id, v_created;
  v_totals := public._recalc_order(p_org, p_order, p_expected_version + 1);

  select j.amount_cents into v_amount from public.order_adjustments j
   where j.org_id = p_org and j.id = v_id;
  -- Un canje que no ahorra nada queda en 0 en el recálculo (3x2 que ya regalaba la pieza, tope
  -- bajo que la sacaría de una promoción, manual que ya deja la cuenta en 0): no se acepta. La
  -- segunda condición es defensa: el total tiene que bajar ESTRICTAMENTE.
  if v_amount = 0 or (v_totals ->> 'total_cents')::bigint >= v_before then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  if not v_can then
    v_authorizer := public._consume_subject_authorization(
      p_org, v_member, p_authorization, 'reward.redeem', p_order, p_expected_version, true, v_reason, v_amount
    );
    if v_authorizer is null then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    -- La fila no deja cambiar su autorizador: se reemplaza por otra idéntica (mismo id, misma
    -- hora y mismo importe ya calculado) con el autorizador.
    delete from public.order_adjustments j where j.org_id = p_org and j.id = v_id;
    insert into public.order_adjustments (id, org_id, order_id, kind, amount_cents, item_id, customer_id,
                                          stamps_cost, cap_cents, name_snapshot, reason, created_by,
                                          authorized_by, created_at, request_id)
    values (v_id, p_org, p_order, 'reward', v_amount, p_item, v_customer, v_program.stamps_required,
            v_program.reward_cap_cents, left(v_line.name_snapshot, 120), v_reason, v_member,
            v_authorizer, v_created, p_request_id);
  end if;

  insert into public.access_log (org_id, membership_id, event, detail)
  values (p_org, v_member, 'reward_redeemed', v_id::text);

  return jsonb_build_object(
    'version', p_expected_version + 1,
    'subtotal_cents', v_totals -> 'subtotal_cents',
    'tax_cents', v_totals -> 'tax_cents',
    'total_cents', v_totals -> 'total_cents',
    'discount_cents', v_totals -> 'discount_cents',
    'reward_id', v_id,
    'amount_cents', v_amount
  );
end;
$$;

-- Quita un canje de una cuenta abierta y recalcula (libera la reserva).
-- Devuelve {version, subtotal_cents, tax_cents, total_cents, discount_cents}.
create function public.remove_reward(
  p_org              uuid,
  p_branch           uuid,
  p_order            uuid,
  p_expected_version integer,
  p_reward           uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_totals jsonb;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_order is null or p_expected_version is null or p_reward is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  perform public._lock_open_order(p_org, p_branch, p_order, p_expected_version);
  delete from public.order_adjustments j
   where j.org_id = p_org and j.order_id = p_order and j.id = p_reward and j.kind = 'reward';
  if not found then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  v_totals := public._recalc_order(p_org, p_order, p_expected_version + 1);

  insert into public.access_log (org_id, membership_id, event, detail)
  values (p_org, v_member, 'reward_removed', p_reward::text);

  return jsonb_build_object(
    'version', p_expected_version + 1,
    'subtotal_cents', v_totals -> 'subtotal_cents',
    'tax_cents', v_totals -> 'tax_cents',
    'total_cents', v_totals -> 'total_cents',
    'discount_cents', v_totals -> 'discount_cents'
  );
end;
$$;

-- Copia de 0058:573-612; cambios: llave `redeem` (solo si hay cliente vigente y el programa está
-- activo; si no, la llave NO va, para que la respuesta de la Etapa 1 no cambie):
-- {available, reserved, rewards_in_order, max_rewards_per_order, can_redeem, options}.
-- available = saldo − reservado (puede ser negativo); can_redeem = cuenta abierta, available ≥
-- stamps_required y rewards_in_order < max_rewards_per_order; options = líneas activas
-- canjeables con piezas sin canje, importe least(unidad, tope) > 0 y cuyo canje AHORRARÍA (total
-- simulado con `_recalc_order_sim_total` estrictamente menor), en orden de alta (vacío si la
-- cuenta no está abierta). `redeem_reward` sigue siendo la autoridad.
create or replace function public.loyalty_order_state(p_org uuid, p_branch uuid, p_order uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_customer uuid;
  v_status   text;
  v_program  public.loyalty_programs%rowtype;
  v_reserved integer;
  v_avail    integer;
  v_in_order integer;
  v_options  jsonb := '[]'::jsonb;
  v_redeem   jsonb := '{}'::jsonb;
  v_acc_items uuid[];
  v_acc_caps  bigint[];
begin
  perform public._caller_membership(p_org);
  if not (public.has_permission(p_org, 'order.manage') or public.has_permission(p_org, 'payment.take')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  select o.customer_id, o.status into v_customer, v_status
    from public.orders o
   where o.org_id = p_org and o.branch_id = p_branch and o.id = p_order;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_customer is not null and not exists (
    select 1 from public.customers c
     where c.org_id = p_org and c.id = v_customer and c.anonymized_at is null
  ) then
    v_customer := null;
  end if;

  select * into v_program from public.loyalty_programs p where p.org_id = p_org and p.active;
  if v_customer is not null and found then
    v_reserved := public._loyalty_reserved(p_org, v_customer);
    v_avail := public._loyalty_balance(p_org, v_customer) - v_reserved;
    select count(*)::integer into v_in_order
      from public.order_adjustments j
     where j.org_id = p_org and j.order_id = p_order and j.kind = 'reward';
    if v_status = 'open' then
      -- Canjes que hoy ahorran (importe > 0), en orden: con ellos se simula el total actual y el
      -- total con un canje más de cada línea; solo se ofrece la línea si el total baja.
      select coalesce(array_agg(j.item_id order by j.created_at, j.id), '{}'::uuid[]),
             coalesce(array_agg(j.cap_cents::bigint order by j.created_at, j.id), '{}'::bigint[])
        into v_acc_items, v_acc_caps
        from public.order_adjustments j
       where j.org_id = p_org and j.order_id = p_order and j.kind = 'reward' and j.amount_cents > 0;
      select coalesce(jsonb_agg(jsonb_build_object('item_id', x.id, 'amount_cents', x.amt)
                                order by x.created_at, x.id), '[]'::jsonb)
        into v_options
        from (
          select i.id, i.created_at,
                 least(u.unit, coalesce(v_program.reward_cap_cents::bigint, u.unit)) as amt
            from public.order_items i
           cross join lateral (select public._loyalty_reward_unit(p_org, i.id) as unit) u
           where i.org_id = p_org and i.order_id = p_order and i.status = 'active'
             and public._loyalty_is_reward_target(p_org, v_program.id, i.product_id)
             and (select count(*) from public.order_adjustments j
                   where j.org_id = p_org and j.order_id = p_order and j.kind = 'reward'
                     and j.item_id = i.id) < i.qty
        ) x
       where x.amt > 0
         and public._recalc_order_sim_total(p_org, p_order, v_acc_items || x.id,
                                            v_acc_caps || v_program.reward_cap_cents::bigint)
             < public._recalc_order_sim_total(p_org, p_order, v_acc_items, v_acc_caps);
    end if;
    v_redeem := jsonb_build_object('redeem', jsonb_build_object(
      'available', v_avail,
      'reserved', v_reserved,
      'rewards_in_order', v_in_order,
      'max_rewards_per_order', v_program.max_rewards_per_order,
      'can_redeem', v_status = 'open' and v_avail >= v_program.stamps_required
                    and v_in_order < v_program.max_rewards_per_order,
      'options', v_options
    ));
  end if;

  return (
    select jsonb_build_object(
             'program_active', coalesce(p.active, false),
             'stamps_required', coalesce(p.stamps_required, 10),
             'customer', case when v_customer is null then null
                              else public._loyalty_customer_json(p_org, v_customer) end
           ) || v_redeem
      from (select 1) x
      left join public.loyalty_programs p on p.org_id = p_org
  );
end;
$$;

revoke all on function public._loyalty_reward_unit(uuid, uuid) from public, anon, authenticated;
revoke all on function public._loyalty_is_reward_target(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public._loyalty_reserved(uuid, uuid) from public, anon, authenticated;
revoke all on function public.redeem_reward(uuid, uuid, uuid, integer, uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.remove_reward(uuid, uuid, uuid, integer, uuid) from public, anon, authenticated;
revoke all on function public.loyalty_order_state(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.redeem_reward(uuid, uuid, uuid, integer, uuid, uuid, text, uuid) to authenticated, service_role;
grant execute on function public.remove_reward(uuid, uuid, uuid, integer, uuid) to authenticated, service_role;
grant execute on function public.loyalty_order_state(uuid, uuid, uuid) to authenticated, service_role;

-- === Sección 4: débito al cobrar, devolución en reembolso total, reconciliación y recibo ===

-- Reglas de esta sección:
--   * Al cobrar, cada fila `reward` con importe > 0 descuenta del cliente sus `stamps_cost`
--     (copiados al canjear: cambiar o apagar el programa después no cambia el débito). Es FALLA
--     CERRADA: el débito va fuera de todo `exception when others`, así que si no entra el cobro
--     no procede (preferible a regalar sin descontar). Un canje con importe 0 (línea anulada o
--     sin pieza) no descuenta nada.
--   * La acumulación (`earn`, última visita) y las reversas siguen en falla abierta
--     (`loyalty_failures`, `loyalty_reconcile`): nunca bloquean `pay_order` ni `refund_order`.
--   * La pieza regalada no suma sello salvo `reward_items_earn`.
--   * Reembolso TOTAL: además del `earn_reversal`, UNA fila `redeem_reversal` con la suma de
--     los canjes de la venta (índice único por venta y tipo, 0058). Parcial: nada.
--   * Una venta de total 0 (solo la pieza gratis) no se reembolsa por monto (`refund_order`
--     pide importe > 0): se corrige con `loyalty_adjust`.
--   * Candados: el cobro llega con turno → cuenta → folio; aquí se toma el cliente (último).
--   * Todo insert del libro lleva `on conflict do nothing` (corre dentro de los sub-bloques
--     `exception when unique_violation` de `pay_order`, 0031, y `refund_order`, 0032).

-- Copia de 0058:643-676; cambios: la pieza regalada no suma sello. Cada línea suma
-- `qty − nº de canjes con importe > 0 de esa línea` (nunca menos de 0), salvo con
-- `reward_items_earn`, en que suma `qty` como antes.
create or replace function public._loyalty_earned_stamps(p_org uuid, p_order uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_program public.loyalty_programs%rowtype;
  v_qty     bigint;
begin
  select * into v_program from public.loyalty_programs p where p.org_id = p_org and p.active;
  if not found then
    return 0;
  end if;
  select coalesce(sum(
           case when v_program.reward_items_earn then i.qty
                else greatest(0, i.qty - (
                       select count(*)
                         from public.order_adjustments j
                        where j.org_id = p_org and j.order_id = p_order and j.kind = 'reward'
                          and j.item_id = i.id and j.amount_cents > 0
                     ))
           end), 0) into v_qty
    from public.order_items i
    join public.products pr on pr.org_id = i.org_id and pr.id = i.product_id
   where i.org_id = p_org and i.order_id = p_order and i.status = 'active'
     and exists (
       select 1 from public.loyalty_targets t
        where t.org_id = p_org and t.program_id = v_program.id and t.role = 'earn'
          and (t.product_id = i.product_id or t.category_id = pr.category_id)
     )
     and (v_program.promo_items_earn or not exists (
       select 1
         from public.order_adjustments a
         join public.promotion_targets pt on pt.org_id = a.org_id and pt.promotion_id = a.promotion_id
        where a.org_id = p_org and a.order_id = p_order and a.kind = 'promotion' and a.amount_cents > 0
          and pt.product_id = i.product_id
     ));
  return least(v_qty, v_program.max_stamps_per_order)::integer;
end;
$$;

-- Inserta el `redeem_reversal` de una venta con reembolso TOTAL (misma condición que
-- `_loyalty_insert_reversal`, 0058:716-721) que descontó sellos por canjes: UNA fila con la suma
-- de sus `redeem` (aunque la venta no haya ganado sellos). Devuelve 1 si insertó. El llamador ya
-- bloqueó al cliente.
create function public._loyalty_insert_redeem_reversal(p_org uuid, p_order uuid, p_refund uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total    integer;
  v_customer uuid;
  v_sum      bigint;
  v_by       uuid;
  v_auth     uuid;
  v_n        integer;
begin
  select o.total_cents into v_total from public.orders o where o.org_id = p_org and o.id = p_order;
  if v_total is null or v_total <= 0
     or (select coalesce(sum(r.amount_cents), 0) from public.refunds r
          where r.org_id = p_org and r.order_id = p_order) < v_total then
    return 0;
  end if;
  select (array_agg(l.customer_id order by l.created_at, l.id))[1], coalesce(sum(l.delta), 0)
    into v_customer, v_sum
    from public.loyalty_ledger l
   where l.org_id = p_org and l.order_id = p_order and l.kind = 'redeem';
  if v_sum >= 0 then
    return 0;
  end if;
  select r.created_by, r.authorized_by into v_by, v_auth
    from public.refunds r where r.org_id = p_org and r.id = p_refund;
  insert into public.loyalty_ledger (org_id, customer_id, kind, delta, order_id, refund_id, created_by, authorized_by)
  values (p_org, v_customer, 'redeem_reversal', (-v_sum)::integer, p_order, p_refund, v_by, v_auth)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Copia de 0058:738-765; cambios: corre también sin cliente (el disparador se recrea sin
-- `new.customer_id is not null`): sin cliente y con canjes → `conflict`; sin cliente ni canjes
-- → nada. El candado del cliente pasa FUERA del sub-bloque y lo sigue el DÉBITO de los canjes
-- (falla cerrada): canjes de otro cliente → `conflict`; cada canje con importe > 0 inserta su
-- `redeem` (−stamps_cost, la fila, su autor y su autorizador). Después, el sub-bloque de falla
-- abierta de siempre (earn y última visita, solo si el cliente no está anonimizado).
create or replace function public.loyalty_on_close()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_anon timestamptz;
begin
  if new.customer_id is null then
    if exists (
      select 1 from public.order_adjustments j
       where j.org_id = new.org_id and j.order_id = new.id and j.kind = 'reward'
    ) then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    return null;
  end if;

  -- Candado 4: el cliente (después del folio que ya tomó `pay_order`).
  select c.anonymized_at into v_anon
    from public.customers c
   where c.org_id = new.org_id and c.id = new.customer_id
     for update;

  -- Débito de los canjes: FALLA CERRADA (sin `exception when others`).
  if exists (
    select 1 from public.order_adjustments j
     where j.org_id = new.org_id and j.order_id = new.id and j.kind = 'reward'
       and j.customer_id is distinct from new.customer_id
  ) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  insert into public.loyalty_ledger (org_id, customer_id, kind, delta, order_id, adjustment_id,
                                     created_by, authorized_by)
  select new.org_id, new.customer_id, 'redeem', -j.stamps_cost, new.id, j.id, j.created_by, j.authorized_by
    from public.order_adjustments j
   where j.org_id = new.org_id and j.order_id = new.id and j.kind = 'reward' and j.amount_cents > 0
   order by j.created_at, j.id
  on conflict do nothing;

  -- Acumulación: falla abierta.
  begin
    if v_anon is null then
      perform public._loyalty_insert_earn(new.org_id, new.id, new.customer_id, new.closed_by);
      update public.customers c
         set last_visit_at = new.closed_at
       where c.org_id = new.org_id and c.id = new.customer_id;
    end if;
  exception when others then
    begin
      insert into public.loyalty_failures (org_id, stage, order_id, message)
      values (new.org_id, 'earn', new.id, left(coalesce(nullif(sqlerrm, ''), 'error'), 500));
    exception when others then
      raise warning 'loyalty_on_close: cuenta %: %', new.id, sqlerrm;
    end;
  end;
  return null;
end;
$$;

drop trigger orders_loyalty_on_close on public.orders;
create trigger orders_loyalty_on_close
  after update of status on public.orders
  for each row
  when (old.status = 'open' and new.status = 'closed')
  execute function public.loyalty_on_close();

-- Copia de 0058:774-802; cambios: dentro del mismo sub-bloque de falla abierta, también la
-- devolución de los canjes (`_loyalty_insert_redeem_reversal`).
create or replace function public.loyalty_on_refund()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer uuid;
begin
  begin
    select o.customer_id into v_customer
      from public.orders o where o.org_id = new.org_id and o.id = new.order_id;
    if v_customer is not null then
      perform 1 from public.customers c
       where c.org_id = new.org_id and c.id = v_customer
         for update;
      perform public._loyalty_insert_reversal(new.org_id, new.order_id, new.id);
      perform public._loyalty_insert_redeem_reversal(new.org_id, new.order_id, new.id);
    end if;
  exception when others then
    begin
      insert into public.loyalty_failures (org_id, stage, order_id, refund_id, message)
      values (new.org_id, 'reversal', new.order_id, new.id, left(coalesce(nullif(sqlerrm, ''), 'error'), 500));
    exception when others then
      raise warning 'loyalty_on_refund: reembolso %: %', new.id, sqlerrm;
    end;
  end;
  return null;
end;
$$;

-- Copia de 0058:903-945; cambios: el corte es el ÚLTIMO movimiento `earn` o `redeem` de esa
-- venta (o su cierre si no tiene). `closed_at` se toma antes de cerrar (0031:225), así que con
-- el corte viejo una venta sin `earn` (solo la pieza gratis) dejaba fuera su `redeem` y el
-- recibo mostraba los sellos sin descontar.
create or replace function public.loyalty_sale_stamps(p_org uuid, p_branch uuid, p_order uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_customer uuid;
  v_closed   timestamptz;
  v_cutoff   timestamptz;
  v_balance  integer;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'payment.take') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  select o.customer_id, o.closed_at into v_customer, v_closed
    from public.orders o
   where o.org_id = p_org and o.branch_id = p_branch and o.id = p_order and o.status = 'closed';
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_customer is null then
    return jsonb_build_object('customer', false);
  end if;

  select max(l.created_at) into v_cutoff
    from public.loyalty_ledger l
   where l.org_id = p_org and l.order_id = p_order and l.kind in ('earn', 'redeem');
  v_cutoff := coalesce(v_cutoff, v_closed);
  select coalesce(sum(l.delta), 0)::integer into v_balance
    from public.loyalty_ledger l
   where l.org_id = p_org and l.customer_id = v_customer and l.created_at <= v_cutoff;

  return jsonb_build_object(
    'customer', true,
    'stamps', greatest(0, v_balance),
    'required', coalesce((select p.stamps_required from public.loyalty_programs p where p.org_id = p_org), 10)
  );
end;
$$;

-- Copia de 0058:951-1011; cambios: tras la reversa de lo ganado, también la devolución de los
-- canjes (`_loyalty_insert_redeem_reversal`), que suma a `reversed`. El débito del canje no se
-- reconstruye: es falla cerrada (si faltara, la venta no se habría cobrado).
create or replace function public.loyalty_reconcile(p_org uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member   uuid;
  r          record;
  v_order    public.orders%rowtype;
  v_refund   uuid;
  v_earned   integer := 0;
  v_reversed integer := 0;
begin
  v_member := public._caller_membership(p_org);
  if not public.customer_access(p_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  for r in
    select f.order_id, bool_or(f.stage = 'earn') as earn, bool_or(f.stage = 'reversal') as reversal
      from public.loyalty_failures f
     where f.org_id = p_org and f.order_id is not null
     group by f.order_id
     order by f.order_id
  loop
    select * into v_order from public.orders o where o.org_id = p_org and o.id = r.order_id;
    if v_order.status = 'closed' and v_order.customer_id is not null then
      perform 1 from public.customers c
       where c.org_id = p_org and c.id = v_order.customer_id
         for update;
      if r.earn and not exists (
        select 1 from public.customers c
         where c.org_id = p_org and c.id = v_order.customer_id and c.anonymized_at is not null
      ) then
        v_earned := v_earned
          + public._loyalty_insert_earn(p_org, v_order.id, v_order.customer_id, v_order.closed_by);
        update public.customers c
           set last_visit_at = greatest(c.last_visit_at, v_order.closed_at)
         where c.org_id = p_org and c.id = v_order.customer_id and c.anonymized_at is null;
      end if;
      -- La reversa también se revisa tras recuperar un earn (el reembolso total pudo llegar antes).
      select rf.id into v_refund
        from public.refunds rf
       where rf.org_id = p_org and rf.order_id = v_order.id
       order by rf.position desc
       limit 1;
      if v_refund is not null then
        v_reversed := v_reversed + public._loyalty_insert_reversal(p_org, v_order.id, v_refund);
        v_reversed := v_reversed + public._loyalty_insert_redeem_reversal(p_org, v_order.id, v_refund);
      end if;
    end if;
    delete from public.loyalty_failures f where f.org_id = p_org and f.order_id = r.order_id;
  end loop;

  if v_earned + v_reversed > 0 then
    insert into public.access_log (org_id, membership_id, event, detail)
    values (p_org, v_member, 'loyalty_reconciled', format('earned=%s reversed=%s', v_earned, v_reversed));
  end if;
  return jsonb_build_object('earned', v_earned, 'reversed', v_reversed);
end;
$$;

revoke all on function public._loyalty_earned_stamps(uuid, uuid) from public, anon, authenticated;
revoke all on function public._loyalty_insert_redeem_reversal(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.loyalty_on_close() from public, anon, authenticated;
revoke all on function public.loyalty_on_refund() from public, anon, authenticated;
revoke all on function public.loyalty_sale_stamps(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.loyalty_reconcile(uuid) from public, anon, authenticated;
grant execute on function public.loyalty_sale_stamps(uuid, uuid, uuid) to authenticated, service_role;
grant execute on function public.loyalty_reconcile(uuid) to authenticated, service_role;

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
