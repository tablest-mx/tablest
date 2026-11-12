-- Bloque 3A, Tarea 6 (correcciones arrastradas de las revisiones de las Tareas 3 y 4).
--
--   * `close_shift`: lo esperado y la diferencia se calculan en bigint y, si no caben
--     en un entero (o lo contado es negativo), responde `invalid` en lugar de un
--     error numérico (22003). Un turno cerrado es inmutable, así que un valor mal
--     tecleado ya no se puede corregir: lo contado también tiene un tope de
--     100,000,000 centavos (1,000,000.00 pesos); por encima, `invalid` y el turno
--     sigue abierto.
--   * `update_item`: editar una línea ya NO vuelve a cotizar las opciones que ya tenía.
--     Las opciones que estaban en la línea conservan el nombre, la sección y el precio
--     guardados; solo las opciones NUEVAS se cotizan con el catálogo vigente. Así
--     cambiar la cantidad o la nota después de que el catálogo cambió de precio no
--     cambia el precio unitario. Si el producto se desactivó después de agregar la
--     línea, cambiar solo cantidad y/o nota se permite; cambiar las opciones exige
--     producto activo. El precio base, la tasa, el tipo de impuesto y el nombre siguen
--     congelados como siempre.

-- ---------------------------------------------------------------------------
-- close_shift
-- ---------------------------------------------------------------------------

create or replace function public.close_shift(
  p_org uuid,
  p_shift uuid,
  p_counted_cash_cents integer,
  p_note text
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
  v_opening integer;
  v_movements bigint;
  v_expected bigint;
  v_difference bigint;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'shift.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_counted_cash_cents is null or p_counted_cash_cents < 0
     or p_counted_cash_cents > 100000000 or length(v_note) > 500 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Candado exclusivo del turno: `open_order`, `add_cash_movement` y los disparadores
  -- de inserción lo toman antes de escribir, así que nada nuevo se cuela mientras se
  -- cierra y, tras esperar, ven el turno ya cerrado.
  select s.status, s.opening_cash_cents into v_status, v_opening
    from public.shifts s
   where s.org_id = p_org and s.id = p_shift
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status <> 'open' then
    raise exception 'no_open_shift' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.orders o
     where o.org_id = p_org and o.shift_id = p_shift and o.status = 'open'
  ) then
    raise exception 'open_orders' using errcode = 'P0001';
  end if;

  select coalesce(sum(case m.kind when 'in' then m.amount_cents else -m.amount_cents end), 0)
    into v_movements
    from public.cash_movements m
   where m.org_id = p_org and m.shift_id = p_shift;
  v_expected := v_opening::bigint + v_movements;
  v_difference := p_counted_cash_cents::bigint - v_expected;
  if v_expected not between -2147483648 and 2147483647
     or v_difference not between -2147483648 and 2147483647 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  update public.shifts
     set status = 'closed',
         closed_by = v_member,
         closed_at = clock_timestamp(),
         expected_cash_cents = v_expected::integer,
         counted_cash_cents = p_counted_cash_cents,
         difference_cents = v_difference::integer,
         note = v_note
   where org_id = p_org and id = p_shift;

  return jsonb_build_object(
    'shift_id', p_shift,
    'expected_cash_cents', v_expected,
    'counted_cash_cents', p_counted_cash_cents,
    'difference_cents', v_difference
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- _reprice_item: opciones de una línea que se edita
-- ---------------------------------------------------------------------------

-- Valida y cotiza la selección FINAL `p_modifier_ids` de una línea existente.
--   * Opciones que ya estaban en la línea: conservan nombre, sección y precio
--     guardados; no se revisa si siguen activas ni si el producto aún las ofrece.
--   * Opciones nuevas: del negocio, activas, de un grupo que el producto ofrece, con
--     precio de sección si tienen sección; se cotizan con el catálogo vigente.
--   * Si el conjunto de opciones cambia (se agrega o quita alguna): el producto debe
--     estar activo y cada grupo que el producto ofrece debe quedar entre min_select y
--     max_select sobre la selección final. Si no cambia (solo cantidad/nota), nada de
--     eso se vuelve a exigir: el catálogo pudo cambiar después de agregar la línea.
-- `invalid` en cualquier fallo. Devuelve la suma de opciones y la lista de opciones
-- [{modifier_id, name, section_name, price_cents}], como `_price_line`.
create function public._reprice_item(
  p_org           uuid,
  p_item          uuid,
  p_product       uuid,
  p_modifier_ids  uuid[]
)
returns table (o_options_cents bigint, o_options jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_existing uuid[];
  v_added    uuid[];
  v_kept     integer;
  v_changed  boolean;
  v_active   boolean;
  v_sum      bigint;
  v_opts     jsonb;
begin
  select coalesce(array_agg(m.modifier_id), '{}'::uuid[]) into v_existing
    from public.order_item_modifiers m
   where m.org_id = p_org and m.item_id = p_item;
  select coalesce(array_agg(x), '{}'::uuid[]) into v_added
    from unnest(p_modifier_ids) x
   where x <> all (v_existing);
  v_kept := cardinality(p_modifier_ids) - cardinality(v_added);
  v_changed := cardinality(v_added) > 0 or cardinality(v_existing) <> v_kept;

  if v_changed then
    select p.active into v_active
      from public.products p where p.org_id = p_org and p.id = p_product;
    if v_active is distinct from true then
      raise exception 'invalid' using errcode = 'P0001';
    end if;

    -- Cada opción nueva: del negocio, activa y de un grupo que el producto ofrece.
    if (select count(*)
          from public.modifiers m
         where m.org_id = p_org
           and m.id = any (v_added)
           and m.active
           and exists (
             select 1 from public.product_modifier_groups pg
              where pg.org_id = p_org and pg.product_id = p_product and pg.group_id = m.group_id
           )) <> cardinality(v_added) then
      raise exception 'invalid' using errcode = 'P0001';
    end if;

    -- Cada grupo del producto: min_select <= elegidas <= max_select, sobre la
    -- selección final (las que se conservan cuentan por su grupo en el catálogo).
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

    -- Cada opción nueva con sección necesita su precio de sección para ESTE producto.
    if exists (
      select 1 from public.modifiers m
       where m.org_id = p_org and m.id = any (v_added) and m.section_id is not null
         and not exists (
           select 1 from public.section_prices sp
            where sp.org_id = p_org and sp.product_id = p_product and sp.section_id = m.section_id
         )
    ) then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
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
      -- Conservadas: lo guardado en la línea.
      select om.modifier_id as id, om.name_snapshot as name,
             om.section_name_snapshot as section_name, om.price_cents::bigint as price,
             g.sort_order as group_sort, m.sort_order as mod_sort
        from public.order_item_modifiers om
        join public.modifiers m on m.org_id = om.org_id and m.id = om.modifier_id
        join public.modifier_groups g on g.org_id = m.org_id and g.id = m.group_id
       where om.org_id = p_org and om.item_id = p_item and om.modifier_id = any (p_modifier_ids)
      union all
      -- Nuevas: el catálogo vigente.
      select m.id, m.name, s.name,
             (case when m.section_id is null then m.price_cents else sp.price_cents end)::bigint,
             g.sort_order, m.sort_order
        from public.modifiers m
        join public.modifier_groups g on g.org_id = m.org_id and g.id = m.group_id
        left join public.modifier_sections s on s.org_id = m.org_id and s.id = m.section_id
        left join public.section_prices sp
               on sp.org_id = m.org_id and sp.product_id = p_product and sp.section_id = m.section_id
       where m.org_id = p_org and m.id = any (v_added)
    ) x;

  return query select v_sum, v_opts;
end;
$$;

revoke all on function public._reprice_item(uuid, uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public._reprice_item(uuid, uuid, uuid, uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- update_item (misma firma que en 0017; solo cambia cómo se cotizan las opciones)
-- ---------------------------------------------------------------------------

-- Cambia cantidad, nota y opciones de una línea ACTIVA y SIN ENVIAR. El precio base,
-- la tasa y el tipo de impuesto son los guardados en la línea; las opciones que ya
-- tenía conservan su precio y solo las nuevas se cotizan con el catálogo vigente
-- (`_reprice_item`). Otra línea: `conflict`.
create or replace function public.update_item(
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

  select * into v_p from public._reprice_item(p_org, p_item, v_i.product_id, p_modifier_ids);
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
