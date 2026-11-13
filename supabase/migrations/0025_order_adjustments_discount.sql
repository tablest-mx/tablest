-- Bloque 3B, Tarea 3: ajustes de cuenta (`order_adjustments`), descuento manual con
-- permiso o comprobante de gerente, IVA calculado sobre el NETO de cada línea, reparto
-- proporcional con mayor residuo (`_prorate`) y nombre opcional del cliente.
--
-- Dinero (especificación del Bloque 3B, sección 1.3). Todo en centavos enteros con IVA
-- incluido, aritmética en bigint (numeric donde un producto no cabría) e `invalid` si
-- algo no cabe en un entero. El cálculo vive SOLO en `_recalc_order`, siempre desde las
-- líneas (nunca incremental):
--   1. `gross_cents` = Σ `line_total_cents` de las líneas activas.
--   2. Promociones: cada fila `promotion` de la cuenta descuenta su `amount_cents`. Las
--      evalúa y las asigna a sus líneas la Tarea 4 (0026); hasta entonces nadie las
--      inserta (esta migración ya las suma y las reparte en proporción al importe de
--      cada línea, para que los invariantes valgan también con ellas).
--   3. Descuento manual sobre la base `gross − promociones`: porcentaje con mitades hacia
--      arriba, `(base × bps + 5000) / 10000`, o monto fijo topado a la base. Se reparte
--      entre las líneas activas en proporción a `line_total − su parte de promociones`.
--      Si la base queda en 0, la fila del descuento se borra.
--   4. Por línea: `discount_cents` = promociones + descuento manual, y
--      `tax_cents = _line_tax(line_total_cents − discount_cents, tasa, tipo)` (la fórmula
--      del 3A, sin cambios).
--   5. Cuenta: `discount_cents` = promociones + manual; `total = gross − discount`;
--      `tax` = Σ impuesto de las líneas activas; `subtotal = total − tax`.
-- Invariantes que quedan EN LA BASE: `total_cents = gross_cents − discount_cents` y
-- `discount_cents <= gross_cents` (check de `orders`); `discount_cents <=
-- line_total_cents` (check de `order_items`). Y por construcción de `_prorate`:
-- Σ descuento de las líneas activas = descuento de la cuenta, sin perder un centavo.
--
-- Una línea anulada conserva sus valores (también su `discount_cents`) y no cuenta.
--
-- Bloqueo (orden de todo el bloque): turno `for share` → cuenta `for update`. Las tres
-- funciones públicas lo toman con `_lock_open_order` ANTES de leer la versión o tocar
-- líneas y ajustes: dos cambios con la misma versión se serializan y el que pierde ve la
-- versión nueva (`stale`).
--
-- Errores (message exacto, ninguno nuevo): forbidden (42501); invalid, not_found, stale,
-- conflict, no_open_shift (P0001).

-- ---------------------------------------------------------------------------
-- Columnas nuevas
-- ---------------------------------------------------------------------------

alter table public.orders
  add column gross_cents    integer not null default 0 check (gross_cents >= 0),
  add column discount_cents integer not null default 0 check (discount_cents >= 0);

-- Relleno de las cuentas que ya existen: sin descuentos, lo bruto es el total. Las
-- cuentas canceladas son inmutables (`orders_guard`): el disparador se desactiva solo
-- durante este relleno, dentro de la transacción de la migración.
alter table public.orders disable trigger orders_guard;
update public.orders set gross_cents = total_cents where gross_cents <> total_cents;
alter table public.orders enable trigger orders_guard;

alter table public.orders
  add constraint orders_amounts_ck
    check (discount_cents <= gross_cents and total_cents = gross_cents - discount_cents);

-- La parte de los descuentos de la cuenta que le toca a la línea.
alter table public.order_items
  add column discount_cents integer not null default 0 check (discount_cents >= 0),
  add constraint order_items_discount_ck check (discount_cents <= line_total_cents);

-- ---------------------------------------------------------------------------
-- order_adjustments
-- ---------------------------------------------------------------------------

-- Ajustes de una cuenta. Tres tipos, cada uno con exactamente sus datos:
--   * `promotion`: una fila por promoción aplicada (la escribe `_recalc_order` desde la
--     Tarea 4), con el nombre copiado y el importe descontado.
--   * `discount`: el descuento manual; como máximo uno por cuenta. Guarda lo pedido
--     (`percent_bps` o `value_cents`), el importe efectivo (`amount_cents`, que
--     `_recalc_order` mantiene al día), motivo, autor y autorizador. No lleva nombre.
--   * `promotion_removed`: promoción quitada a mano de esa cuenta (importe 0, con
--     nombre copiado, motivo, autor y autorizador); como máximo una por cuenta y promoción.
-- `promotion_id` es referencia histórica SIN clave foránea (como `subject_id` de los
-- comprobantes): borrar una promoción del catálogo no choca con las ventas.
create table public.order_adjustments (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  order_id      uuid not null,
  kind          text not null check (kind in ('promotion', 'discount', 'promotion_removed')),
  promotion_id  uuid,
  name_snapshot text
    check (name_snapshot is null
           or (name_snapshot = btrim(name_snapshot) and length(name_snapshot) between 1 and 120)),
  amount_cents  integer not null check (amount_cents >= 0),
  percent_bps   integer check (percent_bps between 1 and 10000),
  value_cents   integer check (value_cents >= 1),
  reason        text
    check (reason is null or (reason = btrim(reason) and length(reason) between 1 and 200)),
  created_by    uuid,
  authorized_by uuid,
  created_at    timestamptz not null default clock_timestamp(),
  unique (org_id, id),
  foreign key (org_id, order_id)      references public.orders (org_id, id) on delete cascade,
  foreign key (org_id, created_by)    references public.memberships (org_id, id),
  foreign key (org_id, authorized_by) references public.memberships (org_id, id),
  constraint order_adjustments_kind_ck check (
    (kind = 'promotion'
      and promotion_id is not null and name_snapshot is not null
      and percent_bps is null and value_cents is null and reason is null
      and created_by is null and authorized_by is null)
    or
    (kind = 'discount'
      and promotion_id is null and name_snapshot is null
      and ((percent_bps is null) <> (value_cents is null))
      and reason is not null and created_by is not null)
    or
    (kind = 'promotion_removed'
      and promotion_id is not null and name_snapshot is not null
      and amount_cents = 0
      and percent_bps is null and value_cents is null
      and reason is not null and created_by is not null)
  )
);

create index order_adjustments_org_order_idx on public.order_adjustments (org_id, order_id, created_at);
create unique index order_adjustments_one_discount_idx
  on public.order_adjustments (order_id) where kind = 'discount';
create unique index order_adjustments_one_promotion_idx
  on public.order_adjustments (order_id, promotion_id) where kind = 'promotion';
create unique index order_adjustments_one_removed_idx
  on public.order_adjustments (order_id, promotion_id) where kind = 'promotion_removed';

-- Solo se insertan, cambian o borran con la cuenta `open`; después son inmutables,
-- también para `service_role`. Con la cuenta abierta lo único que cambia de una fila es
-- `amount_cents` (lo mantiene `_recalc_order`); para cambiar lo demás se borra y se
-- inserta otra. Decide por columnas (viejo contra nuevo) y por el estado de la cuenta:
-- ninguna variable de sesión. Borrar solo se permite además en la cascada de `orgs`.
create function public.order_adjustments_guard()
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
     or new.reason is distinct from old.reason
     or new.created_by is distinct from old.created_by
     or new.authorized_by is distinct from old.authorized_by
     or new.created_at <> old.created_at then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger order_adjustments_guard
  before insert or update or delete on public.order_adjustments
  for each row execute function public.order_adjustments_guard();

revoke all on table public.order_adjustments from public, anon, authenticated;
grant all on table public.order_adjustments to service_role;
grant select on public.order_adjustments to authenticated;

alter table public.order_adjustments enable row level security;

create policy order_adjustments_select on public.order_adjustments
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

-- ---------------------------------------------------------------------------
-- order_items_guard: el recálculo puede mover descuento e impuesto de una línea enviada
-- ---------------------------------------------------------------------------

-- Igual que en la 0016, con tres cambios:
--   * una línea nace sin descuento (`discount_cents = 0`);
--   * enviar o anular una línea no toca su dinero (ni `tax_cents` ni `discount_cents`):
--     una línea anulada conserva los valores que tenía;
--   * en una línea ya enviada (activa, de cuenta abierta) `discount_cents` y `tax_cents`
--     SÍ pueden cambiar (lo hace `_recalc_order` cuando cambia el descuento de la
--     cuenta), pero solo si el impuesto queda siendo el del neto:
--     `tax_cents = _line_tax(line_total_cents − discount_cents, tasa, tipo)`. `qty`,
--     `note`, `line_total_cents` y las copias siguen congeladas.
create or replace function public.order_items_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order_status text;
  v_sending boolean;
  v_voiding boolean;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
    select o.status into v_order_status
      from public.orders o where o.org_id = old.org_id and o.id = old.order_id;
    -- Solo una línea activa y sin enviar de una cuenta abierta se borra.
    if v_order_status is distinct from 'open' or old.status <> 'active' or old.sent_at is not null then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    select o.status into v_order_status
      from public.orders o where o.org_id = new.org_id and o.id = new.order_id
       for share;
    -- Cuenta inexistente: la rechaza la clave foránea.
    if found then
      if v_order_status <> 'open'
         or new.status <> 'active' or new.sent_at is not null or new.round is not null
         or new.discount_cents <> 0 then
        raise exception 'conflict' using errcode = 'P0001';
      end if;
    end if;
    return new;
  end if;

  -- UPDATE
  select o.status into v_order_status
    from public.orders o where o.org_id = old.org_id and o.id = old.order_id;
  if v_order_status is distinct from 'open' or old.status = 'void' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  -- Identidad y copias: nunca cambian.
  if new.id <> old.id
     or new.org_id <> old.org_id
     or new.order_id <> old.order_id
     or new.product_id <> old.product_id
     or new.name_snapshot <> old.name_snapshot
     or new.base_price_cents <> old.base_price_cents
     or new.tax_rate_bps <> old.tax_rate_bps
     or new.tax_kind <> old.tax_kind
     or new.added_by <> old.added_by
     or new.created_at <> old.created_at then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  v_sending := old.sent_at is null and new.sent_at is not null;
  v_voiding := new.status = 'void';
  -- Ronda y hora: una sola vez, nunca cambian después.
  if (old.sent_at is not null or not v_sending)
     and (new.sent_at is distinct from old.sent_at or new.round is distinct from old.round) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  -- Enviar o anular no toca el contenido; una línea ya enviada tampoco se edita.
  if (v_sending or v_voiding or old.sent_at is not null)
     and (new.qty <> old.qty
          or new.note is distinct from old.note
          or new.line_total_cents <> old.line_total_cents) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  -- Enviar o anular tampoco toca el dinero.
  if (v_sending or v_voiding)
     and (new.tax_cents <> old.tax_cents or new.discount_cents <> old.discount_cents) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  -- Línea ya enviada: descuento e impuesto solo se mueven juntos y coherentes.
  if old.sent_at is not null
     and (new.tax_cents <> old.tax_cents or new.discount_cents <> old.discount_cents)
     and new.tax_cents
         <> public._line_tax((new.line_total_cents - new.discount_cents)::bigint, new.tax_rate_bps, new.tax_kind) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if v_sending and v_voiding then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  -- Sin anular, los datos de anulación no cambian (los exige o prohíbe el check).
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Funciones internas (sin `execute` para anon ni authenticated)
-- ---------------------------------------------------------------------------

-- Reparto proporcional de `p_amount` entre `p_weights`: a cada uno
-- `floor(amount × peso / suma)` y los centavos sobrantes, de uno en uno, a los de mayor
-- residuo; empates por posición. La suma de las partes es SIEMPRE exactamente el importe.
-- Si `p_amount <= suma de pesos`, ninguna parte supera su peso (un peso 0 recibe 0).
--   * Arreglo vacío: devuelve vacío (con importe 0; con importe mayor que 0 no hay a quién
--     dárselo y es `invalid`, igual que cualquier suma de pesos 0 con importe).
--   * Suma de pesos 0 con importe 0: todo ceros.
--   * Importe o pesos nulos o negativos: `invalid`.
-- El producto `amount × peso` se hace en numeric (exacto): no desborda con ningún bigint.
create function public._prorate(p_amount bigint, p_weights bigint[])
returns bigint[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_n     integer;
  v_sum   numeric;
  v_parts bigint[];
begin
  if p_amount is null or p_weights is null or p_amount < 0
     or exists (select 1 from unnest(p_weights) w where w is null or w < 0) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  v_n := cardinality(p_weights);
  select coalesce(sum(w), 0) into v_sum from unnest(p_weights) w;
  if v_sum = 0 then
    if p_amount > 0 then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    if v_n = 0 then
      return '{}'::bigint[];
    end if;
    return array_fill(0::bigint, array[v_n]);
  end if;

  select array_agg((f.q + case when f.rk <= p_amount - f.floors then 1 else 0 end)::bigint order by f.ord)
    into v_parts
    from (
      select x.ord, x.q,
             sum(x.q) over () as floors,
             row_number() over (order by x.r desc, x.ord) as rk
        from (
          select u.ord,
                 div(p_amount::numeric * u.w, v_sum) as q,
                 mod(p_amount::numeric * u.w, v_sum) as r
            from unnest(p_weights) with ordinality as u(w, ord)
        ) x
    ) f;
  return v_parts;
end;
$$;

-- Localiza y bloquea una cuenta ABIERTA para cambiarla, en el orden del bloque: turno
-- `for share` (un `close_shift` concurrente, que lo toma `for update`, espera o gana
-- completo) y después la cuenta `for update`. La cuenta debe ser del negocio Y de la
-- sucursal indicados (`not_found` si no: una cuenta de otra sucursal del mismo negocio no
-- existe para esta caja). Después: `conflict` si no está abierta, `no_open_shift` si su
-- turno no lo está, `stale` si la versión no es la esperada. `shift_id` es inmutable, así
-- que leerlo antes de bloquear la cuenta es seguro.
create function public._lock_open_order(p_org uuid, p_branch uuid, p_order uuid, p_expected_version integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shift        uuid;
  v_shift_status text;
  v_status       text;
  v_version      integer;
begin
  select o.shift_id into v_shift
    from public.orders o
   where o.org_id = p_org and o.branch_id = p_branch and o.id = p_order;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  select s.status into v_shift_status
    from public.shifts s
   where s.org_id = p_org and s.id = v_shift
     for share;
  select o.status, o.version into v_status, v_version
    from public.orders o
   where o.org_id = p_org and o.branch_id = p_branch and o.id = p_order
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status <> 'open' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if v_shift_status is distinct from 'open' then
    raise exception 'no_open_shift' using errcode = 'P0001';
  end if;
  if p_expected_version is null or v_version <> p_expected_version then
    raise exception 'stale' using errcode = 'P0001';
  end if;
end;
$$;

-- Recalcula TODO el dinero de la cuenta desde sus líneas activas (pasos 1 a 5 de la
-- cabecera) y sube la versión a `p_version`. El llamador ya bloqueó la cuenta. Misma
-- firma que en la 0017; devuelve las llaves de siempre {subtotal_cents, tax_cents,
-- total_cents} más {gross_cents, discount_cents}. `invalid` si algo no cabe en un entero.
-- Las líneas van ordenadas por `created_at, id` (los empates del reparto se deciden por
-- esa posición).
create or replace function public._recalc_order(p_org uuid, p_order uuid, p_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids          uuid[];
  v_totals       bigint[];
  v_gross        bigint;
  v_promos       bigint;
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
  -- 1. Líneas activas, en orden.
  select coalesce(array_agg(i.id order by i.created_at, i.id), '{}'::uuid[]),
         coalesce(array_agg(i.line_total_cents::bigint order by i.created_at, i.id), '{}'::bigint[]),
         coalesce(sum(i.line_total_cents), 0)
    into v_ids, v_totals, v_gross
    from public.order_items i
   where i.org_id = p_org and i.order_id = p_order and i.status = 'active';
  if v_gross > 2147483647 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- 2. Promociones: las filas `promotion` que ya existan (la Tarea 4 las evalúa aquí y
  --    asigna cada una a las líneas que la generaron). Nunca descuentan más que lo bruto.
  select coalesce(sum(j.amount_cents), 0) into v_promos
    from public.order_adjustments j
   where j.org_id = p_org and j.order_id = p_order and j.kind = 'promotion';
  if v_promos > v_gross then
    v_promos := v_gross;
  end if;
  v_promo_parts := public._prorate(v_promos, v_totals);
  select coalesce(array_agg(u.t - u.p order by u.ord), '{}'::bigint[]) into v_weights
    from unnest(v_totals, v_promo_parts) with ordinality as u(t, p, ord);
  v_base := v_gross - v_promos;

  -- 3. Descuento manual sobre la base `gross − promociones`.
  select j.id, j.percent_bps, j.value_cents, j.amount_cents into v_d
    from public.order_adjustments j
   where j.org_id = p_org and j.order_id = p_order and j.kind = 'discount';
  if found then
    if v_base = 0 then
      delete from public.order_adjustments j where j.org_id = p_org and j.id = v_d.id;
    else
      if v_d.percent_bps is not null then
        v_manual := (v_base * v_d.percent_bps + 5000) / 10000;
      else
        v_manual := least(v_d.value_cents::bigint, v_base);
      end if;
      if v_manual <> v_d.amount_cents then
        update public.order_adjustments j
           set amount_cents = v_manual::integer
         where j.org_id = p_org and j.id = v_d.id;
      end if;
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

revoke all on function public._prorate(bigint, bigint[]) from public, anon, authenticated;
revoke all on function public._lock_open_order(uuid, uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public._recalc_order(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public._prorate(bigint, bigint[]) to service_role;
grant execute on function public._lock_open_order(uuid, uuid, uuid, integer) to service_role;
grant execute on function public._recalc_order(uuid, uuid, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Funciones públicas
-- ---------------------------------------------------------------------------

-- Aplica el descuento manual de una cuenta abierta (uno a la vez: reemplaza al anterior).
-- `p_kind` 'percent' (`p_value` en puntos base, 1 a 10000) o 'amount' (`p_value` en
-- centavos, mayor que 0). Requiere `order.manage` y, además, `discount.apply` o un
-- comprobante de gerente de `discount.apply` cuyo sujeto sea ESTA cuenta, de la versión
-- `p_expected_version`, con el MISMO motivo y con el IMPORTE EFECTIVO del descuento.
--
-- El importe efectivo lo calcula `_recalc_order` con la cuenta ya bloqueada (la fila del
-- descuento se inserta y el recálculo fija su importe): es exactamente el que queda
-- guardado, y es el que se compara con el comprobante. `invalid` si la base
-- (`gross − promociones`) es 0 o el monto fijo supera la base. El canje del comprobante
-- es lo último: cualquier rechazo (también `forbidden`) deshace la transacción entera, así
-- que ni la cuenta cambia ni el comprobante se gasta.
-- Devuelve {version, subtotal_cents, tax_cents, total_cents, discount_cents}.
create function public.apply_discount(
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

  -- Sin fila: la base era 0 y el recálculo la borró. Monto fijo topado: superaba la base.
  select j.amount_cents into v_amount
    from public.order_adjustments j
   where j.org_id = p_org and j.order_id = p_order and j.kind = 'discount';
  if not found or (p_kind = 'amount' and v_amount <> p_value) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  if not v_can then
    v_authorizer := public._consume_subject_authorization(
      p_org, v_member, p_authorization, 'discount.apply', p_order, p_expected_version, true, v_reason, v_amount
    );
    if v_authorizer is null then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    -- La fila solo deja cambiar su importe: para anotar quién autorizó se reemplaza por
    -- otra idéntica (mismo importe, ya calculado) con el autorizador.
    delete from public.order_adjustments j
     where j.org_id = p_org and j.order_id = p_order and j.kind = 'discount';
    insert into public.order_adjustments (org_id, order_id, kind, amount_cents, percent_bps, value_cents, reason, created_by, authorized_by)
    values (
      p_org, p_order, 'discount', v_amount,
      case when p_kind = 'percent' then p_value end,
      case when p_kind = 'amount' then p_value end,
      v_reason, v_member, v_authorizer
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

-- Quita el descuento manual de una cuenta abierta. Quitar no requiere autorización
-- (`order.manage`). `conflict` si la cuenta no tiene descuento. Mismo retorno que
-- `apply_discount`.
create function public.remove_discount(
  p_org uuid,
  p_branch uuid,
  p_order uuid,
  p_expected_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_totals jsonb;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_expected_version is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  perform public._lock_open_order(p_org, p_branch, p_order, p_expected_version);

  delete from public.order_adjustments j
   where j.org_id = p_org and j.order_id = p_order and j.kind = 'discount';
  if not found then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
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

-- Fija o borra (nulo o vacío) el nombre del cliente de una cuenta abierta, de mesa o
-- para llevar. Mismos límites que `open_order`: recortado, hasta 120 caracteres. No toca
-- el dinero. Devuelve {version, customer_name}.
create function public.set_order_customer(
  p_org uuid,
  p_branch uuid,
  p_order uuid,
  p_expected_version integer,
  p_customer_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := nullif(btrim(p_customer_name), '');
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_expected_version is null or length(v_name) > 120 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  perform public._lock_open_order(p_org, p_branch, p_order, p_expected_version);

  update public.orders
     set customer_name = v_name,
         version = p_expected_version + 1
   where org_id = p_org and id = p_order;

  return jsonb_build_object('version', p_expected_version + 1, 'customer_name', v_name);
end;
$$;

revoke all on function public.apply_discount(uuid, uuid, uuid, integer, text, integer, text, uuid) from public, anon, authenticated;
revoke all on function public.remove_discount(uuid, uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.set_order_customer(uuid, uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.apply_discount(uuid, uuid, uuid, integer, text, integer, text, uuid) to authenticated;
grant execute on function public.remove_discount(uuid, uuid, uuid, integer) to authenticated;
grant execute on function public.set_order_customer(uuid, uuid, uuid, integer, text) to authenticated;
