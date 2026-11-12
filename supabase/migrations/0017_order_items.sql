-- Bloque 3A, Tarea 4: agregar, cambiar y quitar líneas de una cuenta, con el precio,
-- el impuesto y los totales calculados EN LA BASE.
--
-- Reglas (especificación del Bloque 3A, secciones 1 y 2):
--   * El cliente nunca manda un precio: las firmas de `add_item`, `update_item` y
--     `remove_item` no lo admiten. Todo se lee del catálogo dentro de la función.
--   * Precio de línea idéntico a `priceLine` (src/lib/catalog/pricing.ts): una opción
--     con sección cuesta lo que dice `section_prices` PARA ESE PRODUCTO (su propio
--     `price_cents` se ignora); sin sección, su `price_cents`.
--     `line_total_cents = (base + Σ precios de opciones) × qty`. Una opción con sección
--     sin precio de sección para el producto se rechaza (`invalid`): nunca vale 0.
--   * Impuesto por línea (IVA incluido): `(2·total·tasa + D) / (2·D)` con
--     `D = 10000 + tasa` (bps), división entera, en bigint. Tasa 0 o exento: 0.
--   * Totales de la cuenta: suma de las líneas ACTIVAS, recalculada desde las líneas
--     en cada función (nunca incremental); `subtotal = total − impuesto`.
--   * Las copias de la línea (nombre, precio base, tasa, tipo de impuesto y, por
--     opción, nombre, sección y precio efectivo) no cambian después. `update_item`
--     conserva las copias de la línea (los disparadores de la 0016 no las dejan
--     cambiar) y solo recalcula las opciones con el catálogo vigente.
--
-- Bloqueo: cada función bloquea la fila de la cuenta (`for update`) ANTES de leer su
-- versión; dos llamadas con la misma versión se serializan y la perdedora, tras
-- esperar, ve la versión nueva y responde `stale`. No toma el candado del turno: una
-- cuenta abierta impide `close_shift` (que exige cero cuentas abiertas) y las cuentas
-- nacen solo en turnos abiertos, así que mientras la cuenta está abierta su turno lo
-- está (se comprueba de todos modos). Orden global del bloque: turno, después cuenta.
--
-- Errores (message exacto): forbidden (42501), invalid, not_found, stale, conflict,
-- no_open_shift (P0001).

-- ---------------------------------------------------------------------------
-- Funciones internas (sin `execute` para anon ni authenticated)
-- ---------------------------------------------------------------------------

-- Impuesto de una línea con IVA incluido; bigint de punta a punta.
create function public._line_tax(p_total bigint, p_rate_bps integer, p_kind text)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case
    when p_kind = 'exempt' or p_rate_bps = 0 then 0::bigint
    else (2 * p_total * p_rate_bps + (10000 + p_rate_bps)) / (2 * (10000 + p_rate_bps))
  end;
$$;

-- Valida el producto y las opciones elegidas contra el catálogo del negocio y calcula
-- los precios efectivos. `not_found`: el producto no existe en `p_org`; `invalid`:
-- producto inactivo, lista de opciones mal formada, opción inexistente / ajena /
-- inactiva / de un grupo que el producto no ofrece, conteo fuera de
-- [min_select, max_select] en algún grupo del producto, o sección sin precio.
-- Devuelve una fila: producto (nombre, base, tasa, tipo), suma de opciones y la lista
-- de opciones [{modifier_id, name, section_name, price_cents}].
create function public._price_line(p_org uuid, p_product uuid, p_modifier_ids uuid[])
returns table (
  o_product_name  text,
  o_base_cents    integer,
  o_rate_bps      integer,
  o_tax_kind      text,
  o_options_cents bigint,
  o_options       jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_name   text;
  v_base   integer;
  v_active boolean;
  v_rate   integer;
  v_kind   text;
  v_found  bigint;
  v_sum    bigint;
  v_opts   jsonb;
begin
  if p_modifier_ids is null
     or cardinality(p_modifier_ids) > 50
     or exists (select 1 from unnest(p_modifier_ids) x where x is null)
     or (select count(distinct x) from unnest(p_modifier_ids) x) <> cardinality(p_modifier_ids) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select p.name, p.base_price_cents, p.active, t.rate_bps, t.kind
    into v_name, v_base, v_active, v_rate, v_kind
    from public.products p
    join public.taxes t on t.org_id = p.org_id and t.id = p.tax_id
   where p.org_id = p_org and p.id = p_product;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if not v_active then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  if v_kind = 'exempt' then
    v_rate := 0;
  end if;

  -- Cada opción: del negocio, activa y de un grupo que el producto ofrece.
  select count(*) into v_found
    from public.modifiers m
   where m.org_id = p_org
     and m.id = any (p_modifier_ids)
     and m.active
     and exists (
       select 1 from public.product_modifier_groups pg
        where pg.org_id = p_org and pg.product_id = p_product and pg.group_id = m.group_id
     );
  if v_found <> cardinality(p_modifier_ids) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Cada grupo del producto: min_select <= elegidas <= max_select (un grupo
  -- obligatorio sin elegir también falla).
  if exists (
    select 1
      from public.product_modifier_groups pg
      join public.modifier_groups g on g.org_id = pg.org_id and g.id = pg.group_id
     where pg.org_id = p_org and pg.product_id = p_product
       and (select count(*) from public.modifiers m
             where m.org_id = p_org and m.group_id = g.id and m.id = any (p_modifier_ids))
           not between g.min_select and g.max_select
  ) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Cada opción con sección necesita su precio de sección para ESTE producto.
  if exists (
    select 1 from public.modifiers m
     where m.org_id = p_org and m.id = any (p_modifier_ids) and m.section_id is not null
       and not exists (
         select 1 from public.section_prices sp
          where sp.org_id = p_org and sp.product_id = p_product and sp.section_id = m.section_id
       )
  ) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select coalesce(sum(x.price), 0),
         coalesce(jsonb_agg(
           jsonb_build_object(
             'modifier_id', x.id, 'name', x.name,
             'section_name', x.section_name, 'price_cents', x.price
           ) order by x.group_sort, x.mod_sort, x.name, x.id
         ), '[]'::jsonb)
    into v_sum, v_opts
    from (
      select m.id, m.name, s.name as section_name,
             (case when m.section_id is null then m.price_cents else sp.price_cents end)::bigint as price,
             g.sort_order as group_sort, m.sort_order as mod_sort
        from public.modifiers m
        join public.modifier_groups g on g.org_id = m.org_id and g.id = m.group_id
        left join public.modifier_sections s on s.org_id = m.org_id and s.id = m.section_id
        left join public.section_prices sp
               on sp.org_id = m.org_id and sp.product_id = p_product and sp.section_id = m.section_id
       where m.org_id = p_org and m.id = any (p_modifier_ids)
    ) x;

  return query select v_name, v_base, v_rate, v_kind, v_sum, v_opts;
end;
$$;

-- Recalcula los totales de la cuenta desde sus líneas activas y sube la versión a
-- `p_version` (el llamador ya bloqueó la cuenta). Devuelve {subtotal_cents, tax_cents,
-- total_cents}. `invalid` si un total no cabe en un entero.
create function public._recalc_order(p_org uuid, p_order uuid, p_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total bigint;
  v_tax   bigint;
begin
  select coalesce(sum(i.line_total_cents), 0), coalesce(sum(i.tax_cents), 0)
    into v_total, v_tax
    from public.order_items i
   where i.org_id = p_org and i.order_id = p_order and i.status = 'active';
  if v_total > 2147483647 or v_tax > 2147483647 or v_tax > v_total then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  update public.orders
     set total_cents = v_total::integer,
         tax_cents = v_tax::integer,
         subtotal_cents = (v_total - v_tax)::integer,
         version = p_version
   where org_id = p_org and id = p_order;
  return jsonb_build_object(
    'subtotal_cents', v_total - v_tax, 'tax_cents', v_tax, 'total_cents', v_total
  );
end;
$$;

revoke all on function public._line_tax(bigint, integer, text) from public, anon, authenticated;
revoke all on function public._price_line(uuid, uuid, uuid[]) from public, anon, authenticated;
revoke all on function public._recalc_order(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public._line_tax(bigint, integer, text) to service_role;
grant execute on function public._price_line(uuid, uuid, uuid[]) to service_role;
grant execute on function public._recalc_order(uuid, uuid, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Funciones públicas
-- ---------------------------------------------------------------------------

-- Agrega una línea a una cuenta abierta. Devuelve
-- {item_id, version, subtotal_cents, tax_cents, total_cents}.
create function public.add_item(
  p_org uuid,
  p_order uuid,
  p_expected_version integer,
  p_product uuid,
  p_qty integer,
  p_note text,
  p_modifier_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_note text := nullif(btrim(p_note), '');
  v_status text;
  v_version integer;
  v_shift uuid;
  v_shift_status text;
  v_lines bigint;
  v_p record;
  v_total bigint;
  v_tax bigint;
  v_item uuid;
  v_totals jsonb;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_expected_version is null or p_product is null
     or p_qty is null or p_qty not between 1 and 99
     or length(v_note) > 200
     or p_modifier_ids is null
     or cardinality(p_modifier_ids) > 50
     or exists (select 1 from unnest(p_modifier_ids) x where x is null)
     or (select count(distinct x) from unnest(p_modifier_ids) x) <> cardinality(p_modifier_ids) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select o.status, o.version, o.shift_id into v_status, v_version, v_shift
    from public.orders o
   where o.org_id = p_org and o.id = p_order
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status <> 'open' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  select s.status into v_shift_status
    from public.shifts s where s.org_id = p_org and s.id = v_shift;
  if v_shift_status is distinct from 'open' then
    raise exception 'no_open_shift' using errcode = 'P0001';
  end if;
  if v_version <> p_expected_version then
    raise exception 'stale' using errcode = 'P0001';
  end if;

  select count(*) into v_lines
    from public.order_items i where i.org_id = p_org and i.order_id = p_order;
  if v_lines >= 100 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select * into v_p from public._price_line(p_org, p_product, p_modifier_ids);
  v_total := (v_p.o_base_cents + v_p.o_options_cents) * p_qty;
  if v_total > 2147483647 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  v_tax := public._line_tax(v_total, v_p.o_rate_bps, v_p.o_tax_kind);

  insert into public.order_items (
    org_id, order_id, product_id, name_snapshot, base_price_cents, tax_rate_bps, tax_kind,
    qty, note, added_by, line_total_cents, tax_cents
  )
  values (
    p_org, p_order, p_product, v_p.o_product_name, v_p.o_base_cents, v_p.o_rate_bps,
    v_p.o_tax_kind, p_qty, v_note, v_member, v_total::integer, v_tax::integer
  )
  returning id into v_item;

  insert into public.order_item_modifiers (
    org_id, item_id, modifier_id, name_snapshot, section_name_snapshot, price_cents
  )
  select p_org, v_item, (e ->> 'modifier_id')::uuid, e ->> 'name', e ->> 'section_name',
         (e ->> 'price_cents')::integer
    from jsonb_array_elements(v_p.o_options) e;

  v_totals := public._recalc_order(p_org, p_order, v_version + 1);
  return jsonb_build_object('item_id', v_item, 'version', v_version + 1) || v_totals;
end;
$$;

-- Cambia cantidad, nota y opciones de una línea ACTIVA y SIN ENVIAR; recalcula la
-- línea (las opciones con el catálogo vigente; precio base e impuesto: las copias de
-- la línea) y la cuenta. Misma validación que `add_item`. Otra línea: `conflict`.
create function public.update_item(
  p_org uuid,
  p_order uuid,
  p_item uuid,
  p_expected_version integer,
  p_qty integer,
  p_note text,
  p_modifier_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note text := nullif(btrim(p_note), '');
  v_status text;
  v_version integer;
  v_shift uuid;
  v_shift_status text;
  v_i record;
  v_p record;
  v_total bigint;
  v_tax bigint;
  v_totals jsonb;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_expected_version is null or p_item is null
     or p_qty is null or p_qty not between 1 and 99
     or length(v_note) > 200
     or p_modifier_ids is null
     or cardinality(p_modifier_ids) > 50
     or exists (select 1 from unnest(p_modifier_ids) x where x is null)
     or (select count(distinct x) from unnest(p_modifier_ids) x) <> cardinality(p_modifier_ids) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select o.status, o.version, o.shift_id into v_status, v_version, v_shift
    from public.orders o
   where o.org_id = p_org and o.id = p_order
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status <> 'open' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  select s.status into v_shift_status
    from public.shifts s where s.org_id = p_org and s.id = v_shift;
  if v_shift_status is distinct from 'open' then
    raise exception 'no_open_shift' using errcode = 'P0001';
  end if;
  if v_version <> p_expected_version then
    raise exception 'stale' using errcode = 'P0001';
  end if;

  select i.product_id, i.base_price_cents, i.tax_rate_bps, i.tax_kind, i.status, i.sent_at
    into v_i
    from public.order_items i
   where i.org_id = p_org and i.order_id = p_order and i.id = p_item
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_i.status <> 'active' or v_i.sent_at is not null then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  select * into v_p from public._price_line(p_org, v_i.product_id, p_modifier_ids);
  v_total := (v_i.base_price_cents + v_p.o_options_cents) * p_qty;
  if v_total > 2147483647 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  v_tax := public._line_tax(v_total, v_i.tax_rate_bps, v_i.tax_kind);

  delete from public.order_item_modifiers m where m.org_id = p_org and m.item_id = p_item;
  insert into public.order_item_modifiers (
    org_id, item_id, modifier_id, name_snapshot, section_name_snapshot, price_cents
  )
  select p_org, p_item, (e ->> 'modifier_id')::uuid, e ->> 'name', e ->> 'section_name',
         (e ->> 'price_cents')::integer
    from jsonb_array_elements(v_p.o_options) e;
  update public.order_items
     set qty = p_qty, note = v_note, line_total_cents = v_total::integer, tax_cents = v_tax::integer
   where org_id = p_org and id = p_item;

  v_totals := public._recalc_order(p_org, p_order, v_version + 1);
  return jsonb_build_object('item_id', p_item, 'version', v_version + 1) || v_totals;
end;
$$;

-- Borra una línea ACTIVA y SIN ENVIAR (sus opciones se van con ella) y recalcula la
-- cuenta. Otra línea: `conflict`.
create function public.remove_item(
  p_org uuid,
  p_order uuid,
  p_item uuid,
  p_expected_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_version integer;
  v_shift uuid;
  v_shift_status text;
  v_i_status text;
  v_i_sent timestamptz;
  v_totals jsonb;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_expected_version is null or p_item is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select o.status, o.version, o.shift_id into v_status, v_version, v_shift
    from public.orders o
   where o.org_id = p_org and o.id = p_order
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status <> 'open' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  select s.status into v_shift_status
    from public.shifts s where s.org_id = p_org and s.id = v_shift;
  if v_shift_status is distinct from 'open' then
    raise exception 'no_open_shift' using errcode = 'P0001';
  end if;
  if v_version <> p_expected_version then
    raise exception 'stale' using errcode = 'P0001';
  end if;

  select i.status, i.sent_at into v_i_status, v_i_sent
    from public.order_items i
   where i.org_id = p_org and i.order_id = p_order and i.id = p_item
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_i_status <> 'active' or v_i_sent is not null then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  delete from public.order_item_modifiers m where m.org_id = p_org and m.item_id = p_item;
  delete from public.order_items i where i.org_id = p_org and i.id = p_item;

  v_totals := public._recalc_order(p_org, p_order, v_version + 1);
  return jsonb_build_object('item_id', p_item, 'version', v_version + 1) || v_totals;
end;
$$;

revoke all on function public.add_item(uuid, uuid, integer, uuid, integer, text, uuid[]) from public, anon, authenticated;
revoke all on function public.update_item(uuid, uuid, uuid, integer, integer, text, uuid[]) from public, anon, authenticated;
revoke all on function public.remove_item(uuid, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.add_item(uuid, uuid, integer, uuid, integer, text, uuid[]) to authenticated;
grant execute on function public.update_item(uuid, uuid, uuid, integer, integer, text, uuid[]) to authenticated;
grant execute on function public.remove_item(uuid, uuid, uuid, integer) to authenticated;
